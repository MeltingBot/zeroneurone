import type { PluginSlots } from '../types/plugins';
import { isPluginRequired } from './requiredPlugins';

/**
 * Plugin registry — Generic extension system for zeroneurone.
 *
 * Plugins register extensions into named slots.
 * ZN components consume slots via getPlugins().
 * Empty slots = nothing rendered, zero overhead.
 *
 * Plugins can be disabled by ID — disabled extensions are
 * filtered out of getPlugins() results (except with includeDisabled).
 */

// ─── Internal registry ──────────────────────────────────────

const slots: PluginSlots = {
  'header:right': [],
  'home:actions': [],
  'home:banner': [],
  'app:global': [],
  'home:card': [],
  'panel:right': [],
  'contextMenu:element': [],
  'contextMenu:link': [],
  'contextMenu:canvas': [],
  'report:toolbar': [],
  'report:sectionActions': [],
  'keyboard:shortcuts': [],
  'export:hooks': [],
  'import:hooks': [],
  'source:scheme': [],
  'datalake:rowActions': [],
  'synthesis:parts': [],
};

// ─── Plugin ID tracking ─────────────────────────────────────

// Maps each extension (object or function) to its pluginId
const extensionPluginId = new Map<unknown, string>();

function resolvePluginId(ext: unknown): string | undefined {
  // 1. Explicit tracking via registerPlugin(slot, ext, pluginId)
  const tracked = extensionPluginId.get(ext);
  if (tracked) return tracked;
  if (ext && typeof ext === 'object') {
    const fields = ext as { pluginId?: string; id?: string };
    // 2. pluginId field on the extension object
    if (fields.pluginId) return fields.pluginId;
    // 3. home:card entries: id IS the pluginId
    if ('name' in ext && 'description' in ext && 'icon' in ext && fields.id) return fields.id;
  }
  return undefined;
}

/** The plugin an extension belongs to: given at registration or carried by the extension */
export function pluginIdOf(ext: unknown): string | undefined {
  return resolvePluginId(ext);
}

// ─── Enabled plugins (opt-in: disabled by default) ─────────

const ENABLED_KEY = 'zeroneurone:enabled-plugins';

// Storage may be missing (tests, workers) or blocked: start with no plugin
// enabled rather than failing every module that imports the registry.
function readEnabledIds(): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem(ENABLED_KEY) || '[]');
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];
  }
}

const enabledIds = new Set<string>(readEnabledIds());

function persistEnabled() {
  try {
    localStorage.setItem(ENABLED_KEY, JSON.stringify([...enabledIds]));
  } catch (err) {
    console.warn('[pluginRegistry] Cannot save enabled plugins', err);
  }
}

export function disablePlugin(id: string): void {
  if (isPluginRequired(id)) return; // required by the host: the user cannot switch it off
  enabledIds.delete(id);
  persistEnabled();
  notifyListeners();
}

export function enablePlugin(id: string): void {
  enabledIds.add(id);
  persistEnabled();
  notifyListeners();
}

export function isPluginDisabled(id: string): boolean {
  return !enabledIds.has(id) && !isPluginRequired(id);
}

// ─── Listeners for reactivity ───────────────────────────────

type SlotListener = () => void;
const listeners = new Set<SlotListener>();

// Cache for filtered results — useSyncExternalStore requires stable references
let cacheVersion = 0;
const filteredCache = new Map<string, { version: number; result: unknown[] }>();

function notifyListeners() {
  cacheVersion++;
  listeners.forEach((fn) => fn());
}

// ─── Public API ─────────────────────────────────────────────

export function registerPlugin<K extends keyof PluginSlots>(
  slot: K,
  extension: PluginSlots[K][number],
  pluginId?: string
): void {
  if (pluginId) {
    extensionPluginId.set(extension, pluginId);
  }
  slots[slot] = [...slots[slot], extension] as PluginSlots[K];
  notifyListeners();
}

export function registerPlugins<K extends keyof PluginSlots>(
  slot: K,
  extensions: PluginSlots[K][number][],
  pluginId?: string
): void {
  if (pluginId) {
    for (const ext of extensions) {
      extensionPluginId.set(ext, pluginId);
    }
  }
  slots[slot] = [...slots[slot], ...extensions] as PluginSlots[K];
  notifyListeners();
}

export function unregisterPlugin<K extends keyof PluginSlots>(
  slot: K,
  predicate: (ext: PluginSlots[K][number]) => boolean
): void {
  const arr = slots[slot] as PluginSlots[K][number][];
  const filtered = arr.filter((ext) => !predicate(ext));
  if (filtered.length !== arr.length) {
    slots[slot] = filtered as PluginSlots[K];
    notifyListeners();
  }
}

export function getPlugins<K extends keyof PluginSlots>(
  slot: K,
  options?: { includeDisabled?: boolean }
): Readonly<PluginSlots[K]> {
  const all = slots[slot];
  if (options?.includeDisabled) return all;
  // Return cached filtered result if still valid (same version)
  const cached = filteredCache.get(slot);
  if (cached && cached.version === cacheVersion) {
    return cached.result as PluginSlots[K];
  }
  const result = (all as readonly unknown[]).filter((ext) => {
    const pid = resolvePluginId(ext);
    // Extensions without a pluginId are always shown (core ZN)
    return !pid || enabledIds.has(pid);
  });
  filteredCache.set(slot, { version: cacheVersion, result });
  return result as PluginSlots[K];
}

/** pluginId of a registered extension (object field or 3rd arg of registerPlugin). */
export function getExtensionPluginId(ext: unknown): string | undefined {
  return resolvePluginId(ext);
}

/** Display name and icon of a plugin, from its home:card registration. */
export function getPluginInfo(pluginId: string): { name: string; icon?: string } | undefined {
  const card = slots['home:card'].find((c) => resolvePluginId(c) === pluginId);
  return card ? { name: card.name, icon: card.icon } : undefined;
}

export function clearAllPlugins(): void {
  for (const key of Object.keys(slots) as (keyof PluginSlots)[]) {
    slots[key] = [];
  }
  extensionPluginId.clear();
  notifyListeners();
}

export function subscribeToPlugins(listener: SlotListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
