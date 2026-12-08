import { createScopedPluginAPI } from '../plugins/pluginAPI';
import { getPlugins, registerPlugin } from '../plugins/pluginRegistry';
import { verifyIntegrity } from '../plugins/pluginIntegrity';
import { buildSandboxedAPI } from '../plugins/pluginSandbox';
import type { PluginManifestV2, PluginEntry, TrustLevel, Permission } from '../plugins/pluginManifest';
import { DEFAULT_COMMUNITY_PERMISSIONS } from '../plugins/pluginManifest';
import { appPath } from '../utils/basePath';
import { markPluginRequired, reportRequiredPluginFailure, type RequiredPluginFailure } from '../plugins/requiredPlugins';

// ─── React shim Blob URLs ───────────────────────────────────
// Plugins loaded via Blob URL can't resolve bare specifiers like
// `import { useState } from 'react'`. We create Blob URL shims
// that re-export from the globals ZN sets in pluginAPI.ts, then
// rewrite the plugin source to use these URLs instead.

function createShimUrl(code: string): string {
  return URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
}

const reactShimUrl = createShimUrl(
  'const R=globalThis.React;export default R;export const{useState,useEffect,useCallback,useMemo,useRef,useReducer,useContext,createElement,Fragment,createContext,forwardRef,memo,Suspense,lazy,Children,cloneElement,isValidElement,useId,useSyncExternalStore,useTransition,useDeferredValue,startTransition,use}=R;'
);
const reactDomShimUrl = createShimUrl(
  'const RD=globalThis.ReactDOM;export default RD;export const{createPortal,flushSync,createRoot,hydrateRoot}=RD;'
);
const jsxRuntimeShimUrl = createShimUrl(
  'const JR=globalThis.__ZN_JSX_RUNTIME;export const{jsx,jsxs,Fragment}=JR;'
);
const dexieShimUrl = createShimUrl(
  'const D=globalThis.__ZN_DEXIE;export default D;export const{liveQuery}=D;'
);

/**
 * Rewrite bare specifiers in plugin source so they resolve to our
 * shim Blob URLs. Order matters: longer paths first.
 * Covers React, ReactDOM, JSX runtime, and Dexie.
 */
function rewriteBareImports(source: string): string {
  return source
    .replace(/from\s*["']react\/jsx-dev-runtime["']/g, `from "${jsxRuntimeShimUrl}"`)
    .replace(/from\s*["']react\/jsx-runtime["']/g, `from "${jsxRuntimeShimUrl}"`)
    .replace(/from\s*["']react-dom\/client["']/g, `from "${reactDomShimUrl}"`)
    .replace(/from\s*["']react-dom["']/g, `from "${reactDomShimUrl}"`)
    .replace(/from\s*["']react["']/g, `from "${reactShimUrl}"`)
    .replace(/from\s*["']dexie["']/g, `from "${dexieShimUrl}"`);
}

/** Plugin loading progress, reported to the boot splash */
export interface PluginLoadProgress {
  done: number;
  total: number;
  name: string | null;
}

/**
 * Load external plugins from /plugins/manifest.json.
 *
 * Each plugin is an ES module exporting a `register(api)` function.
 * If no manifest exists (404), the app boots normally — zero overhead.
 * Plugin errors are caught individually and never crash the app.
 *
 * Bare imports (React, Dexie…) are automatically rewritten to Blob URL
 * shims, so plugins work without any special bundler config.
 *
 * Plugins that don't register a home:card get an auto-generated one
 * so they always appear in the Extensions section for enable/disable.
 *
 * Manifest v2 adds trust levels and permissions for community plugins.
 * Manifest v1 (no manifestVersion field) is fully backward-compatible:
 * all plugins are treated as community with all permissions granted.
 *
 * `skipIds`: plugin ids to ignore — used by plugin dev modes where the
 * workspace version already registered itself and the compiled copy in
 * /plugins/ would otherwise load twice.
 *
 * `onProgress`: called before each plugin registers (`name` = that plugin)
 * and once at the end (`done === total`, `name` = null). Not called when
 * there is no plugin to load.
 */
export async function loadExternalPlugins(
  skipIds: string[] = [],
  onProgress?: (progress: PluginLoadProgress) => void,
): Promise<void> {
  let manifest: PluginManifestV2;

  try {
    const res = await fetch(appPath('/plugins/manifest.json'));
    if (!res.ok) return; // No manifest = no external plugins
    manifest = await res.json();
  } catch {
    return; // Network error or invalid JSON — skip silently
  }

  if (!Array.isArray(manifest?.plugins) || manifest.plugins.length === 0) {
    return;
  }

  // Detect manifest version
  const isV2 = manifest.manifestVersion === '2';
  if (!isV2) {
    console.warn(
      '[ZN] Plugin manifest has no manifestVersion field — treating as v1. ' +
      'Consider migrating to manifest v2 for trust levels and permissions. ' +
      'See: plugin-development-fr.md'
    );
  }

  const entries = manifest.plugins.filter((entry) => {
    if (!entry.id || !entry.file) {
      console.warn(`[ZN] Plugin entry missing id or file, skipping:`, entry);
      return false;
    }
    if (skipIds.includes(entry.id)) {
      console.info(`[ZN] Plugin "${entry.id}" skipped (workspace version active)`);
      return false;
    }
    return true;
  });

  // Files are downloaded in parallel; registration stays sequential, in
  // manifest order (a plugin may rely on one registered before it).
  const downloads = entries.map((entry) => downloadPlugin(entry.file));

  let loaded = 0;

  for (const [index, entry] of entries.entries()) {
    onProgress?.({ done: index, total: entries.length, name: entry.name || entry.id });

    const required = entry.required === true;
    if (required) markPluginRequired(entry.id);
    const failRequired = (reason: RequiredPluginFailure['reason']) => {
      if (required) reportRequiredPluginFailure({ id: entry.id, name: entry.name || entry.id, reason });
    };

    try {
      const download = await downloads[index];
      if ('error' in download) throw download.error;
      if ('status' in download) {
        console.warn(`[ZN] Plugin "${entry.id}": ${entry.file} returned ${download.status}`);
        failRequired('missing');
        continue;
      }
      const { source } = download;

      // Verify integrity
      if (!await verifyIntegrity(source, entry.integrity, entry.id)) {
        failRequired('integrity');
        continue;
      }

      // Rewrite bare React imports → Blob URL shims
      const rewritten = rewriteBareImports(source);

      const blob = new Blob([rewritten], { type: 'application/javascript' });
      const blobUrl = URL.createObjectURL(blob);

      // Snapshot cards before register() to detect if plugin adds its own
      const cardsBefore = getPlugins('home:card', { includeDisabled: true }).length;

      const mod = await import(/* @vite-ignore */ blobUrl);
      URL.revokeObjectURL(blobUrl);

      if (typeof mod.register === 'function') {
        // Build API with trust level and permissions
        const scopedAPI = createScopedPluginAPI(entry.id);
        const { trust, permissions } = resolvePermissions(entry, isV2);
        const api = buildSandboxedAPI(scopedAPI, trust, permissions);

        await mod.register(api);
        loaded++;

        const trustLabel = trust === 'trusted' ? '(trusted)' : '(community)';
        console.info(`[ZN] Plugin "${entry.id}" registered ${trustLabel}`);

        // Auto-register a basic home:card if the plugin didn't create one.
        // This ensures every external plugin is visible in the Extensions
        // section for the user to enable/disable.
        const cardsAfter = getPlugins('home:card', { includeDisabled: true }).length;
        if (cardsAfter === cardsBefore) {
          registerPlugin('home:card', {
            id: entry.id,
            name: entry.name || entry.id,
            description: entry.description || `Plugin: ${entry.id}`,
            icon: 'Puzzle',
            trust,
          }, entry.id);
        } else {
          // Inject trust level into plugin-registered cards
          const allCards = getPlugins('home:card', { includeDisabled: true });
          for (const card of allCards) {
            if (card.id === entry.id && !card.trust) {
              card.trust = trust;
            }
          }
        }
      } else {
        console.warn(`[ZN] Plugin "${entry.id}" has no register() export, skipping`);
        failRequired('invalid');
      }
    } catch (err) {
      console.warn(`[ZN] Failed to load plugin "${entry.id}":`, err);
      failRequired('error');
    }
  }

  onProgress?.({ done: entries.length, total: entries.length, name: null });

  if (loaded > 0) {
    console.info(`[ZN] Loaded ${loaded} external plugin(s)`);
  }
}

type PluginDownload = { source: string } | { status: number } | { error: unknown };

/** Fetches a plugin file; never rejects, so pending downloads raise no unhandled rejection */
async function downloadPlugin(file: string): Promise<PluginDownload> {
  try {
    const res = await fetch(appPath(`/plugins/${file}`));
    if (!res.ok) return { status: res.status };
    return { source: await res.text() };
  } catch (error) {
    return { error };
  }
}

// ─── Permission resolution ──────────────────────────────────

/**
 * Determine the effective trust level and permissions for a plugin entry.
 *
 * - Manifest v1: all plugins get community trust with ALL permissions (backward compat).
 * - Manifest v2, trusted: all permissions.
 * - Manifest v2, community: declared permissions or DEFAULT_COMMUNITY_PERMISSIONS.
 */
export function resolvePermissions(entry: PluginEntry, isV2: boolean): {
  trust: TrustLevel;
  permissions: Permission[];
} {
  if (!isV2) {
    // v1 backward compat: community trust but all permissions granted
    // This ensures existing plugins keep working exactly as before.
    return { trust: 'community', permissions: [...ALL_PERMISSIONS] };
  }

  const trust: TrustLevel = entry.trust === 'trusted' ? 'trusted' : 'community';

  if (trust === 'trusted') {
    return { trust, permissions: [...ALL_PERMISSIONS] };
  }

  return {
    trust,
    permissions: entry.permissions ?? DEFAULT_COMMUNITY_PERMISSIONS,
  };
}

/** All possible permissions — used for trusted plugins and v1 backward compat. */
const ALL_PERMISSIONS = [
  'stores:dossier:read', 'stores:dossier:write',
  'stores:selection:read',
  'stores:view:read',
  'stores:report:read', 'stores:report:write',
  'stores:insights:read',
  'stores:query:read',
  'stores:tagSet:read', 'stores:tagSet:write',
  'stores:tab:read', 'stores:tab:write',
  'stores:ui:read', 'stores:ui:write',
  'repositories:read', 'repositories:write',
  'pluginData:readwrite',
  'pluginServices',
  'collab:read',
  'datalake:read', 'datalake:write',
  'events:subscribe',
  'toast',
  'ui',
  'services:export', 'services:import', 'services:navigate',
  'writeLock',
  'db:direct',
  'fileService',
  'encryption',
  'network:fetch',
  'slots:ui', 'slots:contextMenu', 'slots:keyboard', 'slots:exportImport',
] as const satisfies readonly Permission[];
// Every permission of the catalogue: one added to Permission and forgotten here fails the build
// (a v1 plugin would silently miss the API member it opens)
const allPermissionsListed: Exclude<Permission, (typeof ALL_PERMISSIONS)[number]> extends never ? true : never = true;
void allPermissionsListed;
