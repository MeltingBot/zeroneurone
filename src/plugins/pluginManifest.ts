/**
 * Plugin manifest v2 types — trust levels and permission system.
 */

// ─── Permission catalogue ────────────────────────────────────

export type Permission =
  // Stores (read)
  | 'stores:dossier:read'
  | 'stores:selection:read'
  | 'stores:view:read'
  | 'stores:report:read'
  | 'stores:insights:read'
  | 'stores:query:read'
  | 'stores:tagSet:read'
  | 'stores:tab:read'
  | 'stores:ui:read'
  // Stores (write)
  | 'stores:dossier:write'
  | 'stores:report:write'
  | 'stores:tagSet:write'
  | 'stores:tab:write'
  | 'stores:ui:write'
  // Repositories
  | 'repositories:read'
  | 'repositories:write'
  // Plugin data
  | 'pluginData:readwrite'
  // Services offered to and used from other plugins
  | 'pluginServices'
  // Who is in the shared dossier (names, colors, selections), read-only
  | 'collab:read'
  // DataLake of a dossier (api.datalake): read rows, write and remove them
  | 'datalake:read'
  | 'datalake:write'
  // Events & notifications
  | 'events:subscribe'
  | 'toast'
  | 'ui'
  // Services
  | 'services:export'
  | 'services:import'
  | 'services:navigate'
  // Advanced access
  | 'db:direct'
  | 'fileService'
  | 'encryption'
  | 'network:fetch'
  | 'writeLock'
  // Slots
  | 'slots:ui'
  | 'slots:contextMenu'
  | 'slots:keyboard'
  | 'slots:exportImport';

export type TrustLevel = 'trusted' | 'community';

// ─── Manifest types ──────────────────────────────────────────

export interface PluginManifestV2 {
  /** Manifest format version. Absent = v1 (implicit). */
  manifestVersion?: '2';
  plugins: PluginEntry[];
}

export interface PluginEntry {
  /** Unique plugin identifier. */
  id: string;
  /** Relative path to the JS file. */
  file: string;
  /** Display name (for auto-generated home:card). */
  name?: string;
  /** Description (for auto-generated home:card). */
  description?: string;
  /** SHA-256 hex hash for integrity verification. Optional for backward compat. */
  integrity?: string;
  /**
   * Trust level.
   * - "trusted": YPSI-signed plugin, full API access.
   * - "community": third-party plugin, API filtered by permissions.
   * Absent = "community" (secure by default).
   */
  trust?: TrustLevel;
  /**
   * Requested permissions. Only relevant for trust=community.
   * Trusted plugins implicitly have all permissions.
   */
  permissions?: Permission[];
  /**
   * Required by whoever hosts the app: always enabled (no switch for the
   * user), and the app does not start if this plugin cannot be loaded.
   */
  required?: boolean;
}

// ─── Default permissions for community plugins ───────────────

export const DEFAULT_COMMUNITY_PERMISSIONS: Permission[] = [
  'stores:dossier:read',
  'stores:selection:read',
  'stores:view:read',
  'stores:ui:write',
  'pluginData:readwrite',
  'events:subscribe',
  'toast',
  'ui',
  'slots:ui',
  'slots:contextMenu',
];

// ─── Slot → permission mapping ───────────────────────────────

export const SLOT_PERMISSION_MAP: Record<string, Permission> = {
  'home:card': 'slots:ui',
  'home:actions': 'slots:ui',
  'home:banner': 'slots:ui',
  'header:right': 'slots:ui',
  'app:global': 'slots:ui',
  'panel:right': 'slots:ui',
  'report:toolbar': 'slots:ui',
  'report:sectionActions': 'slots:ui',
  'contextMenu:element': 'slots:contextMenu',
  'contextMenu:link': 'slots:contextMenu',
  'contextMenu:canvas': 'slots:contextMenu',
  'keyboard:shortcuts': 'slots:keyboard',
  'export:hooks': 'slots:exportImport',
  'import:hooks': 'slots:exportImport',
  // Writes out of the plugin's own data, as an export does
  'synthesis:parts': 'slots:exportImport',
  // Receives the row only: reading the DataLake is enough (datalake:write implies it)
  'datalake:rowActions': 'datalake:read',
};
