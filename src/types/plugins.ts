import type { ComponentType } from 'react';
import type JSZip from 'jszip';
import type { LakeElementRow, LakeLinkRow } from '../services/dataLakeWrite';

// ─── Context passed to menu extensions ──────────────────────

export interface MenuContext {
  elementIds: string[];
  linkIds: string[];
  canvasPosition?: { x: number; y: number };
  hasTextAssets: boolean;
  dossierId: string;
}

// ─── Context menu extensions ────────────────────────────────

export interface ContextMenuChild {
  id: string;
  label: string;
  icon?: string;
  action: () => void | Promise<void>;
}

export interface ContextMenuExtension {
  id: string;
  label: string;
  icon: string;
  separator?: boolean;
  action: (context: MenuContext) => void | Promise<void>;
  visible?: (context: MenuContext) => boolean | Promise<boolean>;
  children?: (context: MenuContext) => Promise<ContextMenuChild[]>;
  pluginId?: string;
}

// ─── Keyboard shortcuts ─────────────────────────────────────

export interface KeyboardShortcut {
  keys: string;
  action: () => void;
  description: string;
  scope: 'global' | 'panel';
  pluginId?: string;
}

// ─── Export/Import hooks ────────────────────────────────────

export interface ExportHook {
  name: string;
  onExport: (zip: JSZip, dossierId: string) => Promise<void>;
  /**
   * A box of the export window's ZIP options: from there, the hook runs only
   * when it is ticked (`checked`: its state when the window opens, unticked by
   * default). Other exports (a backup, the copy before a deletion) run it always.
   */
  option?: { label: () => string; checked?: boolean };
  pluginId?: string;
}

/**
 * The archive's ids and those the import gave (old → new): elements, links
 * and files get new ids, so a plugin's data naming them is rewired with these.
 * An id absent from a map was not imported.
 */
export interface ImportIdMaps {
  elements: ReadonlyMap<string, string>;
  links: ReadonlyMap<string, string>;
  assets: ReadonlyMap<string, string>;
}

export interface ImportHook {
  name: string;
  onImport: (zip: JSZip, dossierId: string, ids: ImportIdMaps) => Promise<void>;
  pluginId?: string;
}

// ─── Panel plugin props ─────────────────────────────────────

export interface PanelPluginProps {
  dossierId: string;
}

// ─── Report plugin props ────────────────────────────────────

export interface ReportToolbarPluginProps {
  dossierId: string;
}

export interface ReportSectionPluginProps {
  sectionId: string;
  dossierId: string;
}

// ─── Plugin panel registration ──────────────────────────────

export interface PanelPluginRegistration {
  id: string;
  label: string;
  icon: string;
  component: ComponentType<PanelPluginProps>;
  pluginId?: string;
}

// ─── Home actions props ────────────────────────────────────

export interface HomeActionsProps {
  context: 'landing' | 'dossiers';
}

// ─── Home card registration ────────────────────────────────

export interface CardAction {
  label: string;
  icon: string;
  onClick: () => void;
}

export interface HomeCardRegistration {
  id: string;
  name: string;
  description: string;
  icon: string;
  version?: string;
  license?: string;
  docUrl?: string;
  features?: string[];
  onConfigure?: () => void;
  actions?: CardAction[];
  /** Trust level from manifest v2. Used to display a verified badge. */
  trust?: 'trusted' | 'community';
}

// ─── The complete slot registry ─────────────────────────────

// ─── Source link schemes ────────────────────────────────────

/** Context passed to a source scheme resolver */
export interface SourceSchemeContext {
  dossierId: string;
}

/**
 * Lets a plugin make `[label](scheme:value)` links clickable in Source fields.
 * `value` is the text after `scheme:`. Without a registration for the scheme,
 * the link stays plain text.
 */
export interface SourceSchemeExtension {
  /** Lowercase scheme name, e.g. 'mn' for `[PV p.3](mn:1a2b3c4d)` */
  scheme: string;
  /** false → target not found: the label is shown greyed out, not clickable */
  resolve: (value: string, ctx: SourceSchemeContext) => boolean;
  /** Called when the user clicks the link */
  open: (value: string, ctx: SourceSchemeContext) => void | Promise<void>;
  /**
   * Optional: the dossier file the link points to, and its page for a PDF,
   * so that exports carrying the files (Obsidian) link to it. Synchronous;
   * null when unknown.
   */
  locate?: (value: string, ctx: SourceSchemeContext) => SourceSchemeLocation | null;
  /**
   * Optional: the label of a bare key (`scheme:value` written without
   * `[label](…)`), shown instead of the key. Synchronous; null keeps the key.
   */
  label?: (value: string, ctx: SourceSchemeContext) => string | null;
  pluginId?: string;
}

/** Dossier file a plugin source link points to */
export interface SourceSchemeLocation {
  assetId: string;
  /** 1-based PDF page */
  page?: number | null;
}

// ─── Actions on a DataLake row ──────────────────────────────

/** A DataLake row as `api.datalake` reads it back, with the scope it was written in (absent for ZN's own rows and shared ones). */
export type DataLakeActionRow = (LakeElementRow | LakeLinkRow) & { scope?: string };

/**
 * What an action learns besides the row: the open dossier, whether the row is an element or a link, and the
 * referential the row is of (absent for the dossier's own DataLake). `api.datalake` reads the dossier's
 * DataLake only: a referential's row is handed over, never read nor written by the plugin.
 */
export interface DataLakeRowActionContext {
  dossierId: string;
  rowType: 'element' | 'link';
  /** The referential (DataLake shared by the dossiers) the row is of; absent for the dossier's own */
  referentialId?: string;
}

/**
 * An action a plugin offers on a DataLake row wherever ZN shows one (the
 * DataLake panel's links and results, the DataLake's timeline, the menu of a
 * DataLake point): e.g. open, in the plugin that wrote it, what the row came
 * from. ZN only hands the row over; nothing is written.
 */
export interface DataLakeRowAction {
  id: string;
  /** Short label (the button's title) */
  label: string;
  /** Lucide icon name */
  icon: string;
  /** Offered only on the rows it returns true for (all of them without it); keep it fast and synchronous */
  appliesTo?: (row: DataLakeActionRow, context: DataLakeRowActionContext) => boolean;
  /**
   * Offered on a referential's rows too (`context.referentialId` set) only when true: a plugin written
   * before referentials would look the row up in the dossier's DataLake, where another row may bear its id
   */
  referentials?: boolean;
  run: (row: DataLakeActionRow, context: DataLakeRowActionContext) => void | Promise<void>;
  pluginId?: string;
}

// ─── Synthesis parts ────────────────────────────────────────

/**
 * What a plugin writes in a synthesis part: plain text only, which ZN escapes
 * and lays out in each format (HTML, Markdown, Word, JSON).
 */
export type SynthesisBlock =
  | { type: 'heading'; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'table'; columns: string[]; rows: string[][] };

/** What the synthesis covers when a plugin writes its part */
export interface SynthesisPartContext {
  dossierId: string;
  /** Elements the synthesis covers (the scope, with the linked ones if asked) */
  elementIds: readonly string[];
  /** The whole dossier is covered, not a selection or a tab */
  wholeDossier: boolean;
  /** Language the synthesis is written in */
  language: string;
}

/**
 * A part a plugin adds to the synthesis: listed with ZN's own parts, which the
 * user includes and orders. `build` returns null or no block to write nothing.
 */
export interface SynthesisPartExtension {
  /** Unique within the plugin */
  id: string;
  /** Name in the list of parts and title of the part */
  label: string;
  build: (context: SynthesisPartContext) => Promise<SynthesisBlock[] | null>;
  pluginId?: string;
}

export interface PluginSlots {
  'header:right': ComponentType[];
  'home:actions': ComponentType<HomeActionsProps>[];
  'home:banner': ComponentType[];
  'app:global': ComponentType[];
  'home:card': HomeCardRegistration[];
  'panel:right': PanelPluginRegistration[];
  'contextMenu:element': ContextMenuExtension[];
  'contextMenu:link': ContextMenuExtension[];
  'contextMenu:canvas': ContextMenuExtension[];
  'report:toolbar': ComponentType<ReportToolbarPluginProps>[];
  'report:sectionActions': ComponentType<ReportSectionPluginProps>[];
  'keyboard:shortcuts': KeyboardShortcut[];
  'export:hooks': ExportHook[];
  'import:hooks': ImportHook[];
  'source:scheme': SourceSchemeExtension[];
  'datalake:rowActions': DataLakeRowAction[];
  'synthesis:parts': SynthesisPartExtension[];
}
