// ============================================================================
// IDENTIFIERS
// ============================================================================

/** All IDs are UUID v4 */
export type UUID = string;

export type DossierId = UUID;
export type ElementId = UUID;
export type LinkId = UUID;
export type CommentId = UUID;
export type AssetId = UUID;
export type ViewId = UUID;
export type ReportSectionId = UUID;
export type TagSetId = UUID;
export type TabId = UUID;
export type CustomIconId = UUID;

// ============================================================================
// UTILITY TYPES
// ============================================================================

/** Position on the canvas */
export interface Position {
  x: number;
  y: number;
}

/** Geographic coordinates (legacy, still used for events) */
export interface GeoCoordinates {
  lat: number;
  lng: number;
}

/** Geographic point with discriminator */
export interface GeoPoint {
  type: 'point';
  lat: number;
  lng: number;
  /** Altitude in meters above ground (optional) */
  altitude?: number;
  /** Whether to render as 3D extrusion on the map */
  extrude?: boolean;
}

/** Geographic polygon zone */
export interface GeoPolygon {
  type: 'polygon';
  coordinates: [number, number][]; // Array of [lng, lat] (GeoJSON convention)
  center: { lat: number; lng: number }; // Computed centroid
  /** Altitude in meters above ground (optional) */
  altitude?: number;
  /** Whether to render as 3D extrusion on the map */
  extrude?: boolean;
  /** Circle origin — enables resize editing instead of vertex editing */
  shapeOrigin?: 'circle';
  /** Radius in km (circles only) */
  radius?: number;
}

/** Union type for element geo data */
export type GeoData = GeoPoint | GeoPolygon;

/** Element event - tracks any temporal occurrence for an element */
export interface ElementEvent {
  id: string;           // UUID for the event
  date: Date;           // When this event occurred/started
  dateEnd?: Date;       // When it ended (optional, for events with duration)
  label: string;        // User-defined: "Escale Marseille", "Site piraté", "Changement proprio"
  description?: string; // Detailed description (optional)

  // Optional contextual data - user adds what's relevant
  geo?: GeoData; // Point or polygon — if present, event appears on map
  properties?: Property[]; // Typed properties (same system as elements/links)
  source?: string;      // Source of this information
  /** How precise `date`/`dateEnd` are; inferred when absent (00:00 = day, else minute) */
  precision?: DatePrecision;
  /** Approximate dating ("~2019", "vers mars 2019") */
  approximate?: boolean;
  /** Time zone (IANA) the hours were given in at the source; system zone when absent */
  timeZone?: string;
  /** Optional grading of this event (confidence model), 0-100; absent when not graded */
  confidence?: number;
  /** Optional grading of this event (two-axis models); absent when not graded */
  evaluation?: Evaluation;
}

/**
 * Precision of a date. A date is stored at the start of its period (1 January
 * for a year, the 1st for a month, local midnight for a day) and covers the
 * whole period.
 */
export type DatePrecision = 'year' | 'month' | 'day' | 'minute';

/** Date range for timeline */
export interface DateRange {
  start: Date | null;
  end: Date | null;
  /** Precision of both bounds; inferred when absent */
  precision?: DatePrecision;
  /** Approximate dating of the range */
  approximate?: boolean;
  /** Time zone (IANA) the bounds were given in at the source; system zone when absent */
  timeZone?: string;
}

/** Property types for typed input */
export type PropertyType = 'text' | 'number' | 'date' | 'datetime' | 'boolean' | 'choice' | 'geo' | 'country' | 'link';

/** Free-form property (key/value) with optional type */
export interface Property {
  key: string;
  value: string | number | boolean | Date | null;
  type?: PropertyType;
  /** `datetime` only: time zone (IANA) the hour was given in at the source; system zone when absent */
  timeZone?: string;
  /** Optional grading of this value (confidence model), 0-100; absent when not graded */
  confidence?: number;
  /** Optional grading of this value (two-axis models); absent when not graded */
  evaluation?: Evaluation;
}

/** Property definition for suggestions (includes type info) */
export interface PropertyDefinition {
  key: string;
  type: PropertyType;
  /** Available options for 'choice' type */
  choices?: string[];
}

// ============================================================================
// CUSTOM ICONS
// ============================================================================

/** Prefix used in icon name fields to reference a user-imported SVG icon */
export const CUSTOM_ICON_PREFIX = 'custom:';

/** User-imported SVG icon (global, referenced as `custom:<id>` in icon fields) */
export interface CustomIcon {
  id: CustomIconId;
  /** Display name (derived from filename, editable) */
  name: string;
  /** Sanitized SVG markup, normalized to currentColor */
  svg: string;
  createdAt: Date;
}

/** True if an icon name references a user-imported custom icon */
export function isCustomIconName(name: string | null | undefined): name is string {
  return typeof name === 'string' && name.startsWith(CUSTOM_ICON_PREFIX);
}

/** Extract the CustomIconId from a `custom:<id>` reference */
export function customIconIdFromName(name: string): CustomIconId {
  return name.slice(CUSTOM_ICON_PREFIX.length);
}

// ============================================================================
// TAGSET
// ============================================================================

/** Suggested property for a TagSet */
export interface SuggestedProperty {
  key: string;
  type: PropertyType;
  description: string;
  placeholder: string;
  /** Available options for 'choice' type */
  choices?: string[];
}

/** Default visual appearance for a TagSet */
export interface TagSetDefaultVisual {
  color: string | null;
  shape: ElementShape | null;
  icon: string | null;
  /** Colour of the icon when the element is shown as its icon; null or absent: automatic */
  iconColor?: string | null;
}

/** TagSet - reusable tag definition with suggested properties */
export interface TagSet {
  id: TagSetId;
  /** Tag name (unique, case-insensitive) */
  name: string;
  /** Description for the user */
  description: string;
  /** Default appearance when this tag is applied */
  defaultVisual: TagSetDefaultVisual;
  /** Suggested properties for this tag */
  suggestedProperties: SuggestedProperty[];
  /** Built-in TagSets cannot be deleted */
  isBuiltIn: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** Font size presets for elements and links */
export type FontSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

/** Font size preset to pixel mapping */
export const FONT_SIZE_PX: Record<FontSize, number> = {
  xs: 8, sm: 12, md: 14, lg: 18, xl: 22,
};

/** Element visual appearance */
export interface ElementVisual {
  color: string;
  borderColor: string;
  borderWidth?: number;  // default: 2
  borderStyle?: 'solid' | 'dashed' | 'dotted';  // default: 'solid'
  shape: ElementShape;
  size: ElementSize;
  icon: string | null;
  /** Colour of the icon when the element is shown as its icon (copied with the icon from the tag); null or absent: automatic */
  iconColor?: string | null;
  image: AssetId | null;
  /** Hide attached media on the canvas node, showing only the label (media stays attached) */
  hideMedia?: boolean;
  customWidth?: number;
  customHeight?: number;
  fontSize?: FontSize;
}

export type ElementShape = 'circle' | 'square' | 'diamond' | 'rectangle' | 'hexagon';
export type ElementSize = 'small' | 'medium' | 'large' | number;

/** Link visual appearance */
export interface LinkVisual {
  color: string;
  style: LinkStyle;
  thickness: number;
  fontSize?: FontSize;
}

export type LinkStyle = 'solid' | 'dashed' | 'dotted';

/** Link direction for arrows */
export type LinkDirection = 'none' | 'forward' | 'backward' | 'both';

/** Confidence level (0-100 in steps of 10) */
export type Confidence = 0 | 10 | 20 | 30 | 40 | 50 | 60 | 70 | 80 | 90 | 100;

/**
 * How a dossier evaluates its information, shared by every collaborator:
 * - 'zeroneurone': a single confidence level (0-100)
 * - 'europol': source reliability A/B/C/X + information accuracy 1-4
 *   (Regulation (EU) 2016/794, art. 29)
 * - 'admiralty': source reliability A-F + information credibility 1-6 (NATO)
 */
export type EvaluationModel = 'zeroneurone' | 'europol' | 'admiralty';

/** A grading scale (every evaluation model but the confidence one) */
export type EvaluationScale = Exclude<EvaluationModel, 'zeroneurone'>;

/**
 * Two-axis grading of an element or link. It keeps the scale it was given in:
 * switching the dossier model never converts it.
 */
export interface Evaluation {
  scale: EvaluationScale;
  /** Source reliability code ('A', 'B', ... or 'X'), null when not graded */
  source: string | null;
  /** Information accuracy code ('1', '2', ...), null when not graded */
  info: string | null;
}

// ============================================================================
// DOSSIER
// ============================================================================

/** A file imported into a dossier and its SHA-256. */
export interface ImportedFile {
  filename: string;
  sha256: string;
  importedAt: Date;
}

export interface Dossier {
  id: DossierId;
  name: string;
  description: string;
  startDate: Date | null;
  creator: string;
  /** Tags for organizing dossiers (e.g., "Cyber", "Client-X", "2026") */
  tags: string[];
  properties: Property[];
  createdAt: Date;
  updatedAt: Date;
  viewport: {
    x: number;
    y: number;
    zoom: number;
  };
  settings: DossierSettings;
  /** Whether this dossier is pinned/favorited for quick access */
  isFavorite?: boolean;
  /** Whether this dossier is archived (hidden from main list) */
  isArchived?: boolean;
  /** Local display preference: masked on the home page while the discreet mode is on. Never exported nor shared. */
  hiddenInDiscreet?: boolean;
  /** Data retention duration in days (null = unlimited) */
  retentionDays?: number | null;
  /** Behavior when retention expires */
  retentionPolicy?: 'warn' | 'readonly' | 'delete' | 'redact';
  /** What the retention counts from: creation (default) or closure */
  retentionFrom?: 'created' | 'closed';
  /**
   * Closure date (null or absent = open). A closed dossier is read-only until
   * it is reopened; its opening date is `startDate`.
   */
  closedAt?: Date | null;
  /**
   * Files imported into this dossier, oldest first, with their SHA-256 (as
   * `sha256sum` gives it), to compare with the fingerprint noted at the
   * export. Local only: it describes this device's imports.
   */
  importedFiles?: ImportedFile[];
  /**
   * When its DataLake last changed on this device (rows written, deleted, corrected...), as the event
   * dossier:dataLakeChanged says it. Not updatedAt: the graph did not change. Local only.
   */
  lakeChangedAt?: Date;
  /** Every past closure and its reopening, oldest first (the current closure stays in closedAt) */
  closureHistory?: { closedAt: Date; reopenedAt: Date }[];
  /**
   * How this dossier appeared on this device.
   * - 'created': the user created the dossier locally (HomePage / import / API). They own the data and may push their Dexie to the Y.Doc.
   * - 'joined':  the user obtained the dossier via a shared link (JoinPage). They MUST NOT push their local Dexie to the shared Y.Doc — its content is authoritative on the network.
   *
   * Absent on dossiers created before this field existed; in that case
   * loadDossier falls back to inspecting the description prefix that
   * JoinPage used to set ("Session partagée rejointe ...").
   */
  origin?: 'created' | 'joined';
  /**
   * E2E encryption key of the most recent shared session for this dossier,
   * persisted **locally only** (Dexie at-rest encryption applies via DEK).
   * Used by loadDossier to auto-resume the shared session when the user opens
   * `/dossier/{uuid}` directly, instead of falling back to local-only mode
   * and missing peer sync.
   *
   * MUST NEVER be written to the Y.Doc metaMap or otherwise broadcast — that
   * would defeat the E2E security model.
   *
   * Cleared on explicit unshare(). May become stale if the originator
   * re-shares (rotates the key); in that case auto-resume fails and falls
   * back to local mode with a console warning.
   */
  lastSharedKey?: string;
  /** Async buffering flag for the last shared session (paired with lastSharedKey). */
  lastSharedAsync?: boolean;
  /**
   * Write key of the last shared session when its room is signed (read-only
   * sharing, writeAccess.ts): public key, and the private key's seed unless
   * the dossier was joined with a read link. Local only, like lastSharedKey.
   */
  lastSharedWriteKey?: string;
  lastSharedWriteSeed?: string;
  /**
   * Evaluation model of the dossier (absent = 'zeroneurone'). Shared through
   * the Y.Doc meta map, so every collaborator works with the same model.
   */
  evaluationModel?: EvaluationModel;
  /**
   * Ids of the link suggestions the analyst dismissed (see linkSuggestions.ts),
   * so they don't come back. Shared through the Y.Doc meta map.
   */
  dismissedSuggestions?: string[];
  /** Per-dossier options, shared through the Y.Doc meta map as one object. */
  options?: DossierOptions;
  /**
   * Legend of the dossier: what the user means by a colour, a shape or a link
   * style. Shared through the Y.Doc meta map under its own key.
   */
  legend?: LegendEntry[];
}

/**
 * One legend line: a visual of elements (colour and/or shape), of map zones
 * (their colour) or of links (colour and/or style), as stored on them, and its
 * meaning. A part left out means any: a colour alone stands for that colour
 * whatever the shape.
 */
export interface LegendEntry {
  target: 'element' | 'zone' | 'link';
  /** Hex or theme variable */
  color?: string;
  /** Elements only */
  shape?: ElementShape;
  /** Links only */
  style?: LinkStyle;
  label: string;
}

/** Per-dossier options. Each one is optional: absent = default behaviour. */
export interface DossierOptions {
  /** New links get a forward arrow, unless their direction is given. */
  linkArrowByDefault?: boolean;
  /** Media blurred each time the dossier is opened (the user can unblur them). */
  blurMediaOnOpen?: boolean;
  /** Link labels wrap past this many characters (at spaces); absent = one line. */
  linkLabelWrap?: number;
  /** Legend box shown on the canvas, and drawn in the exports. */
  showLegend?: boolean;
}

export interface DossierSettings {
  defaultElementVisual: Partial<ElementVisual>;
  defaultLinkVisual: Partial<LinkVisual>;
  /** Property definitions with types for suggestions */
  suggestedProperties: PropertyDefinition[];
  existingTags: string[];
  /** Properties associated with each tag (e.g., "Entreprise" -> [{key: "SIREN", type: "text"}]) */
  tagPropertyAssociations: Record<string, PropertyDefinition[]>;
  /** Show confidence indicator (🤝 + %) on elements and links */
  showConfidenceIndicator?: boolean;
  /** Property keys to display on elements/links (e.g., ["SIREN", "Email"]) */
  displayedProperties?: string[];
  /** Tag display mode on canvas elements: none, icons only, labels only, or both */
  tagDisplayMode?: 'none' | 'icons' | 'labels' | 'both';
  /** Tag display size on canvas elements */
  tagDisplaySize?: 'small' | 'medium' | 'large';
  /** Link anchor mode: auto (system chooses best handles) or manual (user controls) */
  linkAnchorMode?: 'auto' | 'manual';
  /** Link curve mode: straight lines, curved bezier, or orthogonal (right angles) */
  linkCurveMode?: 'straight' | 'curved' | 'orthogonal';
  /** Right-angle links: a small arc where a horizontal segment crosses a vertical one */
  linkJumps?: boolean;
  /** Start/end dates of each link written on its line (display only). */
  showLinkDates?: boolean;
  /** Paperclip and count of the files attached to a link, under its label (display only; shown when absent). */
  showLinkFiles?: boolean;
  /** Elements drawn larger the more links they have (display only, this device). */
  sizeByDegree?: boolean;
  /** Elements drawn as their icon (copied from their main tag), in place of the label or the media (display only, this device). */
  showTagIcons?: boolean;
  /**
   * Several links between two elements: each drawn (multiple, default), one line for all (single)
   * or one line per direction (directed), as i2's connection multiplicity. Display only.
   */
  linkMultiplicity?: 'multiple' | 'single' | 'directed';
  /** Colours given to tags in this dossier only (from the tag's dot): they win over the tag family's */
  tagColors?: Record<string, string>;
}

// ============================================================================
// ELEMENT
// ============================================================================

export interface Element {
  id: ElementId;
  dossierId: DossierId;
  label: string;
  notes: string;
  tags: string[];
  properties: Property[];
  confidence: Confidence | null;
  /** Two-axis grading (Europol / Admiralty models), absent when never graded */
  evaluation?: Evaluation | null;
  source: string;
  date: Date | null;
  dateRange: DateRange | null;
  position: Position;
  /** When true, the element cannot be moved on the canvas */
  isPositionLocked: boolean;
  /** Geographic data: point or polygon zone */
  geo: GeoData | null;
  /** Event history - all temporal occurrences for this element */
  events: ElementEvent[];
  visual: ElementVisual;
  assetIds: AssetId[];
  parentGroupId: ElementId | null;
  isGroup: boolean;
  isAnnotation: boolean;
  childIds: ElementId[];
  createdAt: Date;
  updatedAt: Date;
}

// ============================================================================
// LINK
// ============================================================================

export interface Link {
  id: LinkId;
  dossierId: DossierId;
  fromId: ElementId;
  toId: ElementId;
  sourceHandle: string | null;
  targetHandle: string | null;
  /**
   * Per-link anchor override. When undefined, the dossier setting
   * (`DossierSettings.linkAnchorMode`) applies. Set to 'manual' when the user
   * drags an endpoint, so the chosen handles survive an auto-mode dossier.
   * `null` explicitly clears the override (used when resetting the dossier mode).
   */
  anchorMode?: 'auto' | 'manual' | null;
  label: string;
  notes: string;
  tags: string[];
  properties: Property[];
  directed: boolean; // @deprecated - use direction instead
  direction: LinkDirection;
  confidence: Confidence | null;
  /** Two-axis grading (Europol / Admiralty models), absent when never graded */
  evaluation?: Evaluation | null;
  source: string;
  date: Date | null;
  dateRange: DateRange | null;
  visual: LinkVisual;
  /** Manual curve control point offset from midpoint (pixels) */
  curveOffset: { x: number; y: number };
  /**
   * Manual offset of the right-angle route (pixels): moves its middle segment and its runs.
   * Kept apart from curveOffset so a curve drawn by hand does not distort right-angle routes.
   */
  orthogonalOffset?: { x: number; y: number } | null;
  /**
   * Right-angle route drawn by hand (segment handles). When set, it replaces the automatic
   * right-angle route and orthogonalOffset. Null or absent: automatic route.
   */
  orthogonalRoute?: OrthogonalRoute | null;
  /**
   * Straight mode: bend points placed by hand, from the source side, on the canvas
   * (utils/freeBends). Null or absent: a straight line.
   */
  bendPoints?: { x: number; y: number }[] | null;
  /**
   * Files attached to the link (a deed for a sale, a transfer order…), in their display order.
   * Absent on links written before links carried files: read as none.
   */
  assetIds?: AssetId[];
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Inner segments of a right-angle route drawn by hand, from the source side: the x of each vertical
 * segment and the y of each horizontal one, in turn, starting with `first`, on the canvas. They
 * stay in place when one end moves and move with both ends (utils/routeFollow).
 */
export interface OrthogonalRoute {
  first: 'x' | 'y';
  positions: number[];
}

// ============================================================================
// SAVED QUERY
// ============================================================================

export type SavedQueryId = UUID;

export interface SavedQuery {
  id: SavedQueryId;
  dossierId: DossierId;
  name: string;
  description: string;
  /** AST serialized as JSON */
  ast: unknown;
  /** ZNQuery text (for quick display without deserialization) */
  queryText: string;
  /** Default output mode */
  defaultOutput: 'canvas' | 'table' | 'both';
  /** Custom table columns (null = auto) */
  tableColumns: string[] | null;
  /**
   * The referential the query was saved on (docs/datalake-commun-v1.md §5.4); absent, it runs where the
   * query panel aims (the graph or the dossier's DataLake), as before
   */
  target?: { kind: 'referential'; id: string };
  createdAt: Date;
  updatedAt: Date;
}

// ============================================================================
// COMMENT
// ============================================================================

export type CommentTargetType = 'element' | 'link';

export interface Comment {
  id: CommentId;
  dossierId: DossierId;
  targetId: ElementId | LinkId;
  targetType: CommentTargetType;
  authorName: string;
  authorColor: string;
  content: string;
  resolved: boolean;
  resolvedBy: string | null;
  resolvedAt: Date | null;
  createdAt: Date;
}

// ============================================================================
// ASSET
// ============================================================================

export interface Asset {
  id: AssetId;
  dossierId: DossierId;
  filename: string;
  mimeType: string;
  size: number;
  hash: string;
  opfsPath: string;
  thumbnailDataUrl: string | null;
  extractedText: string | null;
  createdAt: Date;
}

// ============================================================================
// VIEW
// ============================================================================

/** Where the map looks: centre, zoom, tilt and rotation */
export interface MapCamera {
  lng: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number;
}

/** Graph temporal navigator as a view keeps it: dates in ms, so it survives any storage */
export interface ViewCanvasTemporal {
  active: boolean;
  dateMs: number | null;
  /** End of the period; null = instant */
  periodEndMs: number | null;
  showUndated: boolean;
}

export interface View {
  id: ViewId;
  dossierId: DossierId;
  name: string;
  viewport: {
    x: number;
    y: number;
    zoom: number;
  };
  filters: ViewFilters;
  hiddenElementIds: ElementId[];
  displayMode: DisplayMode;
  /** Optional saved element positions for layout restoration */
  elementPositions?: { id: ElementId; position: Position }[];
  /** Optional active tab when view was saved */
  activeTabId?: TabId | null;
  /** Elements outside the filters hidden rather than dimmed (absent in views saved before) */
  hideFilteredOut?: boolean;
  /** Query applied when the view was saved; null: none (absent in views saved before) */
  query?: { text: string; outputMode: 'canvas' | 'table' | 'both' | 'none' } | null;
  /** Map framing, for a view saved on the map */
  mapCamera?: MapCamera;
  /** Graph temporal navigator (instant or period), in ms; absent in views saved before */
  canvasTemporal?: ViewCanvasTemporal;
  createdAt: Date;
  updatedAt: Date;
}

export type DisplayMode = 'canvas' | 'map' | 'timeline' | 'matrix';

export interface ViewFilters {
  includeTags: string[];
  excludeTags: string[];
  hasProperty: string | null;
  /** Property key to display as badge on elements (with flag for country type) */
  badgePropertyKey: string | null;
  textSearch: string;
  minConfidence: Confidence | null;
  /** Accepted source reliability codes (grading models), null = no filter */
  evaluationSources?: string[] | null;
  /** Accepted information accuracy codes (grading models), null = no filter */
  evaluationInfos?: string[] | null;
  dateFrom: Date | null;
  dateTo: Date | null;
  hasGeo: boolean | null;
  /** Former form of the date property choice (the keys kept), still read for
   *  the views saved with it; empty means all of them. Takes precedence over
   *  `excludedDateProperties` when set; the filters panel now writes it empty. */
  includedDateProperties?: string[];
  /** Keys of the date/datetime properties unchecked in the filters panel:
   *  their dates no longer place the elements on the timeline and the map. */
  excludedDateProperties?: string[];
  /** Pairs of date properties read as one period (start → end) */
  dateRangeProperties?: { start: string; end: string }[];
  /** Canvas tabs the "All" view keeps (members of at least one); empty = all.
   *  Ignored inside a tab, which already narrows the views to its members. */
  includeTabs?: string[];
}

// ============================================================================
// CANVAS TAB
// ============================================================================

export interface CanvasTab {
  id: TabId;
  dossierId: DossierId;
  name: string;
  order: number;
  memberElementIds: ElementId[];
  /** Ghost element IDs explicitly dismissed by the user (won't reappear as ghosts) */
  excludedElementIds: ElementId[];
  viewport: { x: number; y: number; zoom: number };
  createdAt: Date;
  updatedAt: Date;
}

// ============================================================================
// REPORT
// ============================================================================

export interface Report {
  id: UUID;
  dossierId: DossierId;
  title: string;
  sections: ReportSection[];
  createdAt: Date;
  updatedAt: Date;
}

export interface ReportSection {
  id: ReportSectionId;
  title: string;
  order: number;
  content: string;
  elementIds: ElementId[];
  graphSnapshot: GraphSnapshot | null;
}

export interface GraphSnapshot {
  imageDataUrl: string;
  viewport: { x: number; y: number; zoom: number };
  capturedAt: Date;
}

// ============================================================================
// SEARCH
// ============================================================================

export interface SearchDocument {
  id: string;
  type: 'element' | 'link';
  dossierId: DossierId;
  label: string;
  notes: string;
  tags: string;
  properties: string;
  extractedText: string;
  /** Text of the comments on the element or link */
  comments: string;
  /** Labels, descriptions and sources of the element's events */
  events: string;
}

export interface SearchResult {
  id: string;
  type: 'element' | 'link';
  score: number;
  matches: Record<string, string[]>;
}

// ============================================================================
// INSIGHTS
// ============================================================================

export interface Cluster {
  id: number;
  elementIds: ElementId[];
  size: number;
}

export interface CentralityResult {
  elementId: ElementId;
  degree: number;
  betweenness: number;
  score: number;
}

// ============================================================================
// UI TYPES
// ============================================================================

export type ModalType =
  | 'create-dossier'
  | 'import-dossier'
  | 'import-csv'
  | 'export'
  | 'report'
  | 'focus'
  | 'paths'
  | 'create-view'
  | 'create-group'
  | 'confirm-delete'
  | 'tagset-manager'
  | 'merge-elements';

export interface Toast {
  id: string;
  type: 'success' | 'error' | 'warning' | 'info';
  message: string;
  duration?: number;
}

export type SidePanelTab = 'detail' | 'insights' | 'suggestions' | 'views' | 'filters' | 'query' | 'report' | (string & {});

// ============================================================================
// DEFAULT VALUES
// ============================================================================

export const DEFAULT_ELEMENT_VISUAL: ElementVisual = {
  color: '#f5f5f4', // neutral light gray - works on both light and dark themes
  borderColor: '#a8a29e', // warm gray border
  borderWidth: 2,
  borderStyle: 'solid',
  shape: 'circle',
  size: 'medium',
  icon: null,
  image: null,
};

export const DEFAULT_LINK_VISUAL: LinkVisual = {
  color: 'var(--color-text-tertiary)', // warm gray, adapts to theme
  style: 'solid',
  thickness: 2,
};

export const DEFAULT_FILTERS: ViewFilters = {
  includeTags: [],
  excludeTags: [],
  hasProperty: null,
  badgePropertyKey: null,
  textSearch: '',
  minConfidence: null,
  evaluationSources: null,
  evaluationInfos: null,
  dateFrom: null,
  dateTo: null,
  hasGeo: null,
  includedDateProperties: [],
  excludedDateProperties: [],
  dateRangeProperties: [],
  includeTabs: [],
};

/** Line widths offered (px), for links and element borders: the last step is wide apart so it stands out */
export const LINE_WIDTHS = [1, 2, 3, 4, 8];

/** Share of its colour a group's background takes: canvas, overview and SVG/PDF export alike. */
export const GROUP_TINT = 0.2;

// Saturated colors for nodes - work well on both light and dark backgrounds
// These use CSS variables to automatically adapt to the current theme
/** Plain colours: tag families, element icons (written as is in SVG exports and map markers) */
export const ICON_COLORS = [
  '#3b82f6', // Blue
  '#8b5cf6', // Violet
  '#ec4899', // Pink
  '#ef4444', // Red
  '#f97316', // Orange
  '#f59e0b', // Amber
  '#22c55e', // Green
  '#14b8a6', // Teal
  '#06b6d4', // Cyan
  '#6366f1', // Indigo
  '#64748b', // Slate
];

export const DEFAULT_COLORS = [
  'var(--color-node-yellow)',
  'var(--color-node-pink)',
  'var(--color-node-blue)',
  'var(--color-node-green)',
  'var(--color-node-orange)',
  'var(--color-node-purple)',
  'var(--color-node-red)',
  'var(--color-node-cyan)',
  'var(--color-node-lime)',
];
