import { useState, useMemo, useEffect, useCallback, useRef, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '../../utils/formatBytes';
import { storageErrorText } from '../../utils/storageErrorText';
import { X, FileJson, AlertCircle, Save, FolderOpen, Check, HardDrive, ChevronLeft, ChevronRight, Clock, Loader2 } from 'lucide-react';
import { useMoveOpenDossier } from '../../hooks/useMoveOpenDossier';
import { dossierBaseState } from '../../db/storageSelect';
import { useStorageMove } from '../../stores/storageMoveStore';
import { useDossierStore, useTagSetStore, useJsonMappingStore, useTabStore, toast } from '../../stores';
import { useUIStore } from '../../stores/uiStore';
import { useViewStore } from '../../stores/viewStore';
import { createReferential, dropReferential, setReferentialCounts, withExistingDossierBase, withReferentialBase } from '../../db/storageSelect';
import type { BaseHandle } from '../../db/neuronedbPool';
import { IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../../db/importedData';
import { dossierMassChanged } from '../../hooks/useDossierMass';
import { featureCollectionRecords, isFeatureCollection } from '../../services/geoJSONRecords';
import { guessEndHolders } from '../../utils/endHolders';
import { isParquetName, openParquet, type StreamedRows } from '../../services/parquetTable';
import { openBigCsv } from '../../services/csvFile';
import { BIG_JSON, JsonFileError, jsonLinesAsTable, openBigJson } from '../../services/jsonFile';
import { CANVAS_LIMIT, MASS_SUGGEST, MASS_UNSUPPORTED_TARGETS, searchableFields, timeFieldOf, viewportFor, writeMass, MassCancelled, MassNoRoom, type MassFinishDetail, type MassPhase, type MassTable } from '../../services/massImport';
import type { Element, ElementVisual, Property, GeoData, Link } from '../../types';
import {
  findRecordSources,
  pickDefaultSource,
  rawRecordsForSource,
  getAtPath,
  sourceKey,
  collectFields,
  childFieldsOf,
  isUrl,
  toLngLatCoords,
  guessTarget,
  lastSegment,
  applyTemplate,
  coerceForTarget,
  dateColumnsOf,
  type DateColumn,
  isBlank,
  valueToString,
  flattenRecord,
  computeSignature,
  signatureOverlap,
  autoFieldMappings,
  detectCrossReferences,
  detectLinkEnds,
  idValuesOf,
  idKey,
  endIdentityFields,
  endIdentityKey,
  findSharedIdHub,
  guessIdField,
  isReferenceName,
  type FieldMapping,
  type FieldInfo,
  type RecordSource,
  type SourceIds,
  type MappingTarget,
  type CoordOrder,
  type ChildMapping,
  type MappingConfig,
  type TableConfig,
  type FilterCond,
  type FilterOp,
  type EventMapping,
  type LinkMapping,
  type LinkEnds,
  buildEvent,
  recordDate,
  guessEventFields,
  guessLinkFields,
  guessTimeField,
  guessLabelTemplate,
  linkDates,
  sameValue,
  coordsToDegrees,
  guessCoordCrs,
  type CoordCrs,
} from '../../utils/jsonMapping';
import { computePolygonCenter, parseLatLngPair } from '../../utils/geo';
import { layoutService, CIRCULAR_MAX_ELEMENTS, type LayoutType } from '../../services/layoutService';
import { JsonMappingManagerModal } from './JsonMappingManagerModal';
import { TagCombobox } from './TagCombobox';
import { TimeZoneButton } from '../common/TimeZoneButton';
import { JsonTablesDiagram, type DiagramTable } from './JsonTablesDiagram';
import { DialogFrame } from '../common/DialogFrame';
import { dayMonthWarning } from '../../services/importPropertyTypes';
import { useSpreadsheetToCsv } from '../../hooks/useSpreadsheetToCsv';
import { csvBytesToRecords, csvToRecords, detectCSVBytesDelimiter, detectCSVDelimiter, stripBom, CSV_DELIMITERS } from '../../utils/csv';
import { DOSSIER_LAKE, lakeKey } from '../../utils/dataLakeTarget';

const LAYOUTS: LayoutType[] = ['force', 'clusters', 'hierarchy', 'circular', 'grid'];

interface JsonMappingImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Pre-fill and parse this JSON or CSV when the modal opens (e.g. from a paste). */
  initialJson?: string;
  /** File name of the initial content: a .csv/.tsv name reads it as CSV and names its table */
  initialName?: string;
  /** A file to read when the modal opens (a CSV is read from its bytes) */
  initialFile?: File;
  /** The file chosen, when not the one read (a workbook read as the CSV of a sheet): its SHA-256 is kept with the dossier */
  initialSource?: File;
  /**
   * The initial content is read: the caller lets go of it. A file of hundreds of megabytes is
   * otherwise kept twice over (its text, held by the caller, and the records read from it).
   */
  onInitialTaken?: () => void;
  /**
   * Imports into a referential instead of the open dossier: a new one named `name` (made at the import,
   * dropped if it fails), or the one `id`. In mass only, no working graph.
   */
  referential?: { id?: string; name: string };
  /** The import into the referential is done. */
  onImported?: () => void;
}

/**
 * Records of a CSV, as one table named after the file: the mapping then
 * works on it as on a JSON array. Null when the text is not a CSV with a
 * header and at least one row (a pasted text needs two columns at least).
 */
function csvAsTable(raw: string, name: string | undefined, delimiter?: string): Record<string, Record<string, string>[]> | null {
  return tableOf(csvToRecords(raw, delimiter), name);
}

/** csvAsTable from the bytes of a file, never read as one text (csvBytesToRecords). */
function csvBytesAsTable(bytes: Uint8Array, name: string, delimiter?: string): Record<string, Record<string, string>[]> | null {
  return tableOf(csvBytesToRecords(bytes, delimiter), name);
}

function tableOf({ headers, records }: { headers: string[]; records: Record<string, string>[] }, name: string | undefined): Record<string, Record<string, string>[]> | null {
  const isCsvName = !!name && /\.(csv|tsv)$/i.test(name);
  if (records.length === 0 || (!isCsvName && headers.length < 2)) return null;
  const table = name ? name.replace(/\.[^.]+$/, '') : 'csv';
  return { [table || 'csv']: records };
}

/** A GeoJSON FeatureCollection as one table named after the file (featureCollectionRecords). */
function geoJSONAsTable(data: Parameters<typeof featureCollectionRecords>[0], name: string | undefined): Record<string, Record<string, unknown>[]> {
  const table = name ? name.replace(/\.[^.]+$/, '') : 'features';
  return { [table || 'features']: featureCollectionRecords(data) };
}

/** Targets a link record can put on the link or on one of its ends */
const HOLDABLE_TARGETS: MappingTarget[] = ['property', 'number', 'date', 'country', 'link', 'notes', 'source'];
/** The fields that follow one end of a table of links (guessEndHolders) put on it, unless the analyst placed them */
function withEndHolders(mapping: Record<string, FieldMapping>, records: readonly Record<string, unknown>[], links: { fromField: string; toField: string }): Record<string, FieldMapping> {
  const guess = guessEndHolders(records, Object.keys(mapping), links.fromField, links.toField);
  const next = { ...mapping };
  for (const [key, holder] of Object.entries(guess)) {
    const m = next[key];
    if (m?.enabled && m.holder === undefined && HOLDABLE_TARGETS.includes(m.target)) next[key] = { ...m, holder };
  }
  return next;
}

/** Where a field of a link record goes; `-id`: on that end, telling its elements apart */
type HolderChoice = 'link' | 'from' | 'from-id' | 'to' | 'to-id';

/** Targets a link cannot take: it has no id, references, media nor place of its own */
const LINK_OFF_TARGETS: MappingTarget[] = ['id', 'ref', 'asset', 'polygon', 'latlng', 'lat', 'lng'];

const TARGETS: MappingTarget[] = ['property', 'number', 'date', 'country', 'link', 'asset', 'notes', 'source', 'lat', 'lng', 'latlng', 'id', 'ref', 'pivot', 'polygon'];

// Large-file handling: sample records for the UI (detection/preview), but import them all.
const SAMPLE = 2000;           // records used for field detection / preview
const LAYOUT_CAP = 3000;       // skip auto-layout above this element count (force layout too slow)
const LARGE_TEXT = 1_000_000;  // chars: above this, don't render the JSON in the textarea
/** Tables too big to hold, by source key: their sample in the data, the file read again at the import */
type StreamedTables = ReadonlyMap<string, StreamedRows>;
const NO_STREAMS: StreamedTables = new Map();


/** Everything the analyst sets for one table (record source) of the payload */
interface SourceConfig {
  fieldSig: string;
  mapping: Record<string, FieldMapping>;
  childMappings: Record<string, ChildMapping>;
  labelTemplate: string;
  tagName: string;
  filters: FilterCond[];
  filterMode: 'all' | 'any';
  maxImport: number;
  /** Reference field whose target element receives the records (no element per record) */
  mergeField?: string;
  /** Records are events of an element rather than elements */
  events?: EventMapping;
  /** Records are links between two elements rather than elements */
  links?: LinkMapping;
}

/**
 * The table a table's records are folded into, when its merge field is a
 * reference to another imported table; null otherwise (one element per record).
 */
function mergeTargetOf(key: string, cfg: Pick<SourceConfig, 'mergeField' | 'mapping'>, included: Set<string>): string | null {
  const m = cfg.mergeField ? cfg.mapping[cfg.mergeField] : undefined;
  if (!m?.enabled || m.target !== 'ref' || !m.refSource || m.refSource === key || !included.has(m.refSource)) return null;
  return m.refSource;
}

/** Display name of a record source */
const sourceName = (s: RecordSource, wholeObject: string) => (s.kind === 'single' ? wholeObject : s.path || '(racine)');

/** Fields of a record source, from a flattened sample */
function fieldsOf(raw: Record<string, unknown>[]) {
  const records = raw.slice(0, SAMPLE).map((r) => flattenRecord(r));
  const fields = collectFields(records);
  return {
    records,
    fields,
    scalarFields: fields.filter((f) => f.kind === 'scalar'),
    childArrayFields: fields.filter((f) => f.kind === 'objectArray'),
    fieldSig: fields.map((f) => `${f.key}:${f.kind}`).join('|'),
  };
}

/** Tables of a payload whose records are links between the records of others */
function linkTablesOf(data: unknown, srcs: RecordSource[]): { key: string; ends: LinkEnds }[] {
  // A single table has no other to link (and reading its ids costs a pass over every record)
  if (srcs.filter((src) => src.kind === 'array').length < 2) return [];
  const tables = srcs.filter((src) => src.kind === 'array').map((src) => {
    const raw = rawRecordsForSource(data, src);
    const f = fieldsOf(raw);
    return { key: sourceKey(src), name: src.path, f, ids: idValuesOf(raw, guessIdField(raw, f.scalarFields)) };
  });
  return tables.flatMap((tb) => {
    const ends = detectLinkEnds(tb.f.records, tb.f.fields, tables.filter((o) => o.key !== tb.key));
    return ends ? [{ key: tb.key, ends }] : [];
  });
}

/** Whether a condition is usable (has a field, and a value unless 'nonempty'). */
const condActive = (c: FilterCond) => !!c.field && (c.op === 'nonempty' || c.value.trim() !== '');

/** Evaluate one filter condition against a raw record. */
function evalCond(raw: Record<string, unknown>, c: FilterCond): boolean {
  const v = getAtPath(raw, c.field);
  if (c.op === 'nonempty') return !isBlank(v);
  const s = valueToString(v).toLowerCase();
  const q = c.value.trim().toLowerCase();
  return c.op === 'equals' ? s === q : s.includes(q);
}

/** h:mm:ss, or m:ss under an hour. */
const clock = (sec: number): string => {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const ss = String(sec % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

/** Seconds rounded so the count does not flicker: 5 s under a minute, 10 s under an hour, then the minute. */
const steady = (sec: number): number => {
  const step = sec < 60 ? 5 : sec < 3600 ? 10 : 60;
  return Math.round(sec / step) * step;
};

/**
 * Time left, estimated from the pace of the current phase: recomputed only when the progress moves
 * (it moves by batches), smoothed with the previous estimate, and counted down second by second in
 * between. A dash until the pace is known (3 s and 1 % into the phase), and once `stopped` (cancelled).
 * Fixed width: the window keeps its size as the digits change.
 */
function Remaining({ phase, fraction, stopped, title }: { phase: string; fraction: number; stopped: boolean; title: string }) {
  const [shown, setShown] = useState<number | null>(null);
  const latest = useRef({ phase, fraction });
  useEffect(() => {
    latest.current = { phase, fraction };
  }, [phase, fraction]);
  useEffect(() => {
    if (stopped) return;
    let base = { phase: latest.current.phase, at: Date.now(), from: latest.current.fraction };
    let last = latest.current.fraction;
    let est: { left: number; at: number } | null = null;
    const id = setInterval(() => {
      const now = Date.now();
      const { phase: ph, fraction: f } = latest.current;
      if (ph !== base.phase || f < base.from) {
        base = { phase: ph, at: now, from: f };
        last = f;
        est = null;
      } else if (f !== last) {
        last = f;
        const spent = (now - base.at) / 1000;
        const gained = f - base.from;
        if (spent >= 3 && gained >= 0.01) {
          const fresh = (spent * (1 - f)) / gained;
          const counted = est === null ? fresh : Math.max(0, est.left - (now - est.at) / 1000);
          est = { left: est === null ? fresh : 0.6 * counted + 0.4 * fresh, at: now };
        }
      }
      setShown(est === null ? null : steady(Math.max(0, est.left - (now - est.at) / 1000)));
    }, 1000);
    return () => clearInterval(id);
  }, [stopped]);
  const value = stopped ? null : shown;
  return (
    <span className="inline-flex items-center justify-end gap-1 w-20 shrink-0 text-xs text-text-secondary tabular-nums" title={title} data-testid="json-mapping-mass-remaining">
      <Clock size={12} aria-hidden="true" />
      {value === null ? '–' : clock(value)}
    </span>
  );
}

export function JsonMappingImportModal({ isOpen, onClose, initialJson, initialName, initialFile, initialSource, onInitialTaken, referential, onImported }: JsonMappingImportModalProps) {
  const { t, i18n } = useTranslation('modals');
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** File the content was read from (none for a paste): kept with the dossier once imported */
  const sourceFileRef = useRef<File | null>(null);

  const [text, setText] = useState('');
  const [parsed, setParsed] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedInfo, setLoadedInfo] = useState<string | null>(null);
  // The raw content folded into one line once loaded or pasted
  const [rawHidden, setRawHidden] = useState(false);
  // File the content came from: tells CSV from JSON and names the CSV table
  const [contentFile, setContentFile] = useState<string | undefined>(undefined);
  // The content is a CSV (one table; its templates apart from JSON ones)
  const [fromCsv, setFromCsv] = useState(false);
  // CSV delimiter: detected, one of the usual ones, or any other character
  const [delimChoice, setDelimChoice] = useState<'auto' | 'custom' | (typeof CSV_DELIMITERS)[number]>('auto');
  const [customDelim, setCustomDelim] = useState('');
  const [detectedDelim, setDetectedDelim] = useState(',');
  // The content as loaded: a large file is kept out of the textarea, yet a new delimiter reads it again
  const rawRef = useRef('');
  // A big CSV is not kept as text: its file, read again from its bytes for a new delimiter
  const bigFileRef = useRef<File | null>(null);
  /** A table too big to hold (its key): only a sample in `parsed`, its file read again at the import */
  const [streamed, setStreamed] = useState<StreamedTables>(NO_STREAMS);
  /** A big JSON being read for its structure (a few seconds to a minute) */
  const [reading, setReading] = useState(false);
  // Source of what the import creates: the file name, or free text
  const [importSource, setImportSource] = useState('');
  // Elements of the dossier named like a value take its events and links
  const [attachExisting, setAttachExisting] = useState(false);
  // Zone (IANA) the hours of the file's dates are written in; undefined = the browser's
  const [importTimeZone, setImportTimeZone] = useState<string | undefined>(undefined);
  const [srcKey, setSrcKey] = useState('');
  // Several tables: each keeps its own config, the checked ones are imported together
  const [configs, setConfigs] = useState<Record<string, SourceConfig>>({});
  const [included, setIncluded] = useState<Set<string>>(new Set());
  const [mapping, setMapping] = useState<Record<string, FieldMapping>>({});
  const [childMappings, setChildMappings] = useState<Record<string, ChildMapping>>({});
  const [labelTemplate, setLabelTemplate] = useState('');
  const [tagName, setTagName] = useState('');
  const [mergeField, setMergeField] = useState<string | undefined>(undefined);
  const [eventMapping, setEventMapping] = useState<EventMapping | undefined>(undefined);
  const [linkMapping, setLinkMapping] = useState<LinkMapping | undefined>(undefined);
  const [ignoreEmpty, setIgnoreEmpty] = useState(true);
  const [layout, setLayout] = useState<LayoutType>('force');
  const [creating, setCreating] = useState(false);
  // Large imports: on the canvas (working graph) or in the dossier's imported mass, outside it
  const [massChoice, setMassChoice] = useState<'canvas' | 'mass' | null>(null);
  const massAbortRef = useRef<AbortController | null>(null);
  /** Cancel asked: the time left stops (the import ends its batch first) */
  const [massCancelled, setMassCancelled] = useState(false);
  // The import waiting for the count of a big CSV
  const [massProgress, setMassProgress] = useState<{ phase: MassPhase; done: number; total: number; detail?: MassFinishDetail } | null>(null);
  // Whether a dossier has a NeuroneDB base for the mass
  const [massBase, setMassBase] = useState<{ dossierId: string; found: boolean; docs: number } | null>(null);
  // Elements already in the mass rewritten from the records (kept as they are otherwise)
  const [massReplace, setMassReplace] = useState(false);

  // Import filter (multi-condition) + cap (to keep large datasets manageable)
  const [filters, setFilters] = useState<FilterCond[]>([]);
  const [filterMode, setFilterMode] = useState<'all' | 'any'>('all');
  const [maxImport, setMaxImport] = useState(2000);

  // Saved templates
  const allTemplates = useJsonMappingStore((s) => s.templates);
  const loadTemplates = useJsonMappingStore((s) => s.load);
  const saveTemplate = useJsonMappingStore((s) => s.save);
  const updateTemplate = useJsonMappingStore((s) => s.update);
  const [templateSaved, setTemplateSaved] = useState(false);
  const [managerOpen, setManagerOpen] = useState(false);
  const [savingName, setSavingName] = useState<string | null>(null);
  const [suggestionDismissed, setSuggestionDismissed] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');

  useEffect(() => { if (isOpen) loadTemplates(); }, [isOpen, loadTemplates]);

  // A dossier still served by the Dexie storage has no base: no mass import there
  const openDossierId = useDossierStore((s) => s.currentDossier?.id);
  // Where the mass goes: the referential imported into, else the open dossier
  const referentialId = referential?.id;
  const massKey = referential ? `referential:${referentialId ?? ''}` : openDossierId;
  useEffect(() => {
    if (!isOpen || !massKey) return;
    let cancelled = false;
    const docs = async (base: BaseHandle) => (await base.stats()).collections[IMPORTED_ELEMENTS]?.docs ?? 0;
    // A new referential: its base is made at the import
    const read = referential
      ? (referentialId ? withReferentialBase(referentialId, docs) : Promise.resolve(0))
      : withExistingDossierBase(openDossierId!, docs);
    read
      .then((n) => { if (!cancelled) setMassBase({ dossierId: massKey, found: n !== null, docs: n ?? 0 }); })
      .catch(() => { if (!cancelled) setMassBase({ dossierId: massKey, found: false, docs: 0 }); });
    return () => { cancelled = true; };
  }, [isOpen, massKey, referential, referentialId, openDossierId]);
  // Null while not known for where the mass goes
  const massAvailable = massBase !== null && massBase.dossierId === massKey ? massBase.found : null;
  const massHasElements = massAvailable === true && (massBase?.docs ?? 0) > 0;

  const reset = useCallback(() => {
    setText(''); setParsed(null); setError(null); setLoadedInfo(null); setRawHidden(false); setContentFile(undefined); setFromCsv(false); setImportSource('');
    rawRef.current = ''; bigFileRef.current = null; setStreamed(NO_STREAMS); setDelimChoice('auto'); setCustomDelim(''); setAttachExisting(false); setImportTimeZone(undefined); setSrcKey(''); setConfigs({}); setIncluded(new Set());
    setMapping({}); setChildMappings({}); setLabelTemplate(''); setTagName(''); setMergeField(undefined); setEventMapping(undefined); setLinkMapping(undefined); setIgnoreEmpty(true); setLayout('force'); setCreating(false);
    setSavingName(null); setSuggestionDismissed(false); setSelectedTemplateId('');
    setFilters([]); setFilterMode('all'); setMaxImport(2000);
    setMassChoice(null); setMassProgress(null); setMassReplace(false);
  }, []);

  const handleClose = useCallback(() => { reset(); onClose(); }, [reset, onClose]);
  // The open dossier still in the former storage (not a base that failed to open): moved from the home
  // page (closed), then reopened
  const moveOpen = useMoveOpenDossier();
  const [notMoved, setNotMoved] = useState<{ dossierId: string; notMoved: boolean } | null>(null);
  useEffect(() => {
    if (!isOpen || referential || !openDossierId) return;
    let cancelled = false;
    dossierBaseState(openDossierId).then(
      (state) => { if (!cancelled) setNotMoved({ dossierId: openDossierId, notMoved: state === 'not-moved' }); },
      () => {},
    );
    return () => { cancelled = true; };
  }, [isOpen, referential, openDossierId]);
  const inOldStorage = !referential && notMoved?.dossierId === openDossierId && notMoved?.notMoved === true;
  // No NeuroneDB in this page (private browsing): no mass, said with its reason
  const lakesOff = useStorageMove((s) => s.state === 'unavailable');

  // Possible record sources (arrays of objects + whole-object-as-single-record)
  // A CSV is one table: the object wrapping it is no record of its own
  const sources = useMemo(
    () => (parsed != null ? findRecordSources(parsed).filter((src) => !(fromCsv && src.kind === 'single')) : []),
    [parsed, fromCsv],
  );
  const selectedSource = useMemo(
    () => sources.find((s) => sourceKey(s) === srcKey) ?? pickDefaultSource(sources),
    [sources, srcKey],
  );

  // Raw records (all, cheap) + a flattened SAMPLE for the UI (detection/preview).
  // The import flattens and processes ALL raw records.
  const rawRecords = useMemo(() => rawRecordsForSource(parsed, selectedSource), [parsed, selectedSource]);
  const selectedStream = selectedSource ? streamed.get(sourceKey(selectedSource)) : undefined;
  const streamedHere = selectedStream !== undefined;
  const recordCount = selectedStream ? selectedStream.count : rawRecords.length;
  // A big file counted after its mapping is shown: its count in place once read
  useEffect(() => {
    let live = true;
    for (const [key, s] of streamed) {
      const counting = s.counted;
      if (!counting) continue;
      counting.then(
        (n) => {
          if (!live) return;
          setStreamed((cur) => {
            const c = cur.get(key);
            if (c?.counted !== counting) return cur;
            const next = new Map(cur);
            next.set(key, { ...c, count: n, counted: undefined });
            return next;
          });
        },
        (err: unknown) => console.warn('[ZN] File not counted', err),
      );
    }
    return () => { live = false; };
  }, [streamed]);
  // While the file is read, the number held is only what was seen: "counting…" shown instead
  const countingHere = !!selectedStream?.counted;
  const records = useMemo(() => rawRecords.slice(0, SAMPLE).map((r) => flattenRecord(r)), [rawRecords]);

  // Import filter (multi-condition, ET/OU) + cap. Field discovery stays on the
  // unfiltered sample; only the records actually imported are filtered/capped.
  const filteredRaw = useMemo(() => {
    const active = filters.filter(condActive);
    if (active.length === 0) return rawRecords;
    return rawRecords.filter((raw) =>
      filterMode === 'all' ? active.every((c) => evalCond(raw, c)) : active.some((c) => evalCond(raw, c)),
    );
  }, [rawRecords, filters, filterMode]);
  // The Sample column: the values of one record, the filter applied, browsed one by one. A table read again
  // at the import, filtered: the records that pass, searched through the whole file (the sample is only its start)
  const filterSig = selectedSource && streamedHere ? JSON.stringify([sourceKey(selectedSource), filterMode, filters.filter(condActive)]) : '';
  // `matched`: how many records of the whole file pass (all of them read)
  // `matched`: how many records of the whole file pass, null while it is read (the first ones found already shown)
  const [found, setFound] = useState<{ sig: string; records: Record<string, unknown>[]; matched: number | null } | null>(null);
  /**
   * The records of a table read again at the import that pass its filters, searched through the whole file
   * (null: none searched for these filters); they stand for the import where the sample's start holds none
   */
  const foundFor = useCallback(
    (key: string, cfg: Pick<SourceConfig, 'filters' | 'filterMode'>) =>
      streamed.has(key) && found?.sig === JSON.stringify([key, cfg.filterMode, cfg.filters.filter(condActive)]) ? found : null,
    [streamed, found],
  );
  useEffect(() => {
    const stream = selectedStream;
    if (!stream || !filters.some(condActive)) return;
    const active = filters.filter(condActive);
    const keep = (r: Record<string, unknown>) => (filterMode === 'all' ? active.every((c) => evalCond(r, c)) : active.some((c) => evalCond(r, c)));
    const stop = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        const records: Record<string, unknown>[] = [];
        // Read to the end: the sample kept, every record passing counted
        let matched = 0;
        try {
          for await (const batch of stream.rows(stop.signal)) {
            if (stop.signal.aborted) return;
            const before = records.length;
            for (const r of batch) {
              if (!keep(r)) continue;
              matched++;
              if (records.length < SAMPLE) records.push(r);
            }
            // The first ones found shown at once, and the sample once full: the count goes on
            if ((before === 0 && records.length > 0) || (before < SAMPLE && records.length === SAMPLE)) setFound({ sig: filterSig, records: [...records], matched: null });
          }
        } catch (err) {
          if (!stop.signal.aborted) console.warn('[ZN] Sample not searched', err);
          return;
        }
        if (!stop.signal.aborted) setFound({ sig: filterSig, records, matched });
      })();
    }, 300);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [filterSig, selectedStream, filters, filterMode]);
  // A table read again at the import: its filters apply then, its size is the file's, or the count of its records passing them once read (no cap: in mass)
  const matchedCount = selectedStream ? (filters.some(condActive) && found?.sig === filterSig ? found.matched ?? selectedStream.count : selectedStream.count) : filteredRaw.length;
  // The count of a filtered big table not known yet (its file being read)
  const filterCounting = streamedHere && filters.some(condActive) && (found?.sig !== filterSig || found.matched === null);
  // The cap keeps the canvas usable: events add no element, so it does not apply to them
  const importCount = !streamedHere && maxImport > 0 && !eventMapping ? Math.min(matchedCount, maxImport) : matchedCount;

  const fields = useMemo(() => collectFields(records), [records]);
  const browsed = useMemo(
    () => (streamedHere && filters.some(condActive) ? (found?.sig === filterSig ? found.records : []) : filteredRaw),
    [streamedHere, filters, found, filterSig, filteredRaw],
  );
  const [sampleAt, setSampleAt] = useState(0);
  const sampleCount = Math.min(browsed.length, SAMPLE);
  const sampleIndex = Math.min(sampleAt, Math.max(0, sampleCount - 1));
  const sampleRecord = useMemo(() => (sampleCount > 0 ? flattenRecord(browsed[sampleIndex]!) : null), [browsed, sampleIndex, sampleCount]);
  const sampleOf = (key: string) => (sampleRecord ? valueToString(sampleRecord[key]).slice(0, 300) : '');
  // Scalar fields map to the parent element; array-of-objects fields can become linked children.
  const scalarFields = useMemo(() => fields.filter((f) => f.kind === 'scalar'), [fields]);
  const childArrayFields = useMemo(() => fields.filter((f) => f.kind === 'objectArray'), [fields]);
  const fieldSig = fields.map((f) => `${f.key}:${f.kind}`).join('|');

  // ── Several tables ────────────────────────────────────────────────────
  const activeKey = selectedSource ? sourceKey(selectedSource) : '';
  // Tables of links between the records of others (their ids are their own
  // row numbers, no shared key, whatever they overlap)
  const linkTables = useMemo(() => linkTablesOf(parsed, sources), [parsed, sources]);
  const linkTableKeys = useMemo(() => new Set(linkTables.map((l) => l.key)), [linkTables]);
  // The main table: that of the elements when the default one holds their links
  const defaultKey = useMemo(() => {
    const d = pickDefaultSource(sources);
    const key = d ? sourceKey(d) : '';
    return linkTables.find((l) => l.key === key)?.ends.fromTable ?? key;
  }, [sources, linkTables]);
  // Tables other records can point into: arrays of objects
  const tableSources = useMemo(() => sources.filter((src) => src.kind === 'array'), [sources]);
  const wholeObject = t('importJsonMapping.wholeObject');

  /** The config being edited, as a snapshot */
  const snapshot = (): SourceConfig => ({ fieldSig, mapping, childMappings, labelTemplate, tagName, filters, filterMode, maxImport, mergeField, events: eventMapping, links: linkMapping });

  // Id field of each table as the import opens it, told once over all its records (guessIdField)
  const guessedIds = useMemo(() => new Map(sources.map((src) => {
    const raw = rawRecordsForSource(parsed, src);
    return [sourceKey(src), guessIdField(raw, fieldsOf(raw).scalarFields)] as const;
  })), [sources, parsed]);

  /** Id field of a table: the one its config maps to 'id', else the one guessed */
  const idFieldOf = useCallback((key: string) => {
    const cfg = key === activeKey ? { mapping } : configs[key];
    const mapped = cfg && Object.entries(cfg.mapping).find(([, m]) => m.enabled && m.target === 'id')?.[0];
    return mapped ?? guessedIds.get(key);
  }, [activeKey, mapping, configs, guessedIds]);

  // Id field of each table, and whether one refers to its own table: what the ids below depend on
  // (not the whole mapping: a box ticked must not read every record again)
  const idFieldsSig = useMemo(() => JSON.stringify(tableSources.map((src) => {
    const key = sourceKey(src);
    const cfg = key === activeKey ? { mapping } : configs[key];
    const selfRef = !!cfg && Object.entries(cfg.mapping).some(([, m]) => m.enabled && m.target === 'ref' && (!m.refSource || m.refSource === key));
    return [key, idFieldOf(key) ?? null, selfRef];
  })), [tableSources, activeKey, mapping, configs, idFieldOf]);
  // Ids of every table, so a field can be recognised as pointing into another one. A single
  // table needs its own only when a field refers to it (the diagram's share of ids found)
  const tableIds = useMemo((): SourceIds[] => {
    const fields = JSON.parse(idFieldsSig) as [string, string | null, boolean][];
    return tableSources.map((src, i) => {
      const [key, idField, selfRef] = fields[i]!;
      const ids = tableSources.length < 2 && !selfRef ? new Set<string>() : idValuesOf(rawRecordsForSource(parsed, src), idField ?? undefined);
      return { key, name: src.path, ids };
    });
  }, [tableSources, parsed, idFieldsSig]);

  // Tables all keyed by a shared id (e.g. the case number in every "id"):
  // the hub and the tables whose id points at it
  const sharedIdHub = useMemo(() => tableSources.filter((src) => !linkTableKeys.has(sourceKey(src))).length < 2 ? { hub: null, members: new Set<string>() } : findSharedIdHub(tableSources.filter((src) => !linkTableKeys.has(sourceKey(src))).map((src) => {
    const raw = rawRecordsForSource(parsed, src);
    const idField = guessedIds.get(sourceKey(src));
    const ids = idValuesOf(raw, idField);
    const filled = idField ? raw.filter((r) => !isBlank(r[idField])).length : 0;
    return { key: sourceKey(src), ids, unique: ids.size > 0 && ids.size === filled };
  })), [tableSources, parsed, linkTableKeys, guessedIds]);

  /** Default config of a table, references to the other tables included */
  const autoConfigFor = useCallback((key: string): SourceConfig | null => {
    const src = sources.find((x) => sourceKey(x) === key);
    if (!src) return null;
    const f = fieldsOf(rawRecordsForSource(parsed, src));
    const own = tableIds.find((x) => x.key === key);
    const ownIdKey = guessedIds.get(key);
    const crossRefs = detectCrossReferences(f.records, f.scalarFields, ownIdKey, own?.ids ?? new Set(), tableIds.filter((x) => x.key !== key));
    const auto = autoFieldMappings(f.records, f.scalarFields, f.childArrayFields, crossRefs, ownIdKey);
    // Its "id" is the hub's id (shared key): a reference to the hub, not its own identifier
    if (ownIdKey && sharedIdHub.hub && sharedIdHub.members.has(key)) {
      auto.mapping[ownIdKey] = { enabled: true, target: 'ref', propKey: '', refSource: sharedIdHub.hub };
    }
    // A table of links between the records of other tables: its rows are links
    const ends = detectLinkEnds(f.records, f.fields, tableIds.filter((x) => x.key !== key));
    let links: LinkMapping | undefined;
    if (ends) {
      auto.mapping[ends.fromField] = { enabled: true, target: 'ref', propKey: '', refSource: ends.fromTable };
      auto.mapping[ends.toField] = { enabled: true, target: 'ref', propKey: '', refSource: ends.toTable };
      const guess = guessLinkFields(f.records, f.fields, (k) => auto.mapping[k]?.target === 'date');
      links = { ...guess, fromField: ends.fromField, toField: ends.toField };
      auto.mapping = withEndHolders(auto.mapping, f.records, links);
      auto.labelTemplate = ends.labelField ? `{${ends.labelField}}` : '';
      // The label field names the link: not repeated as a property of it
      if (ends.labelField && auto.mapping[ends.labelField]) auto.mapping[ends.labelField] = { ...auto.mapping[ends.labelField], enabled: false };
    }
    return {
      fieldSig: f.fieldSig,
      ...auto,
      links,
      // Tables beyond the main one get their name as tag, to tell their elements apart
      // (a link table creates no element: its name would only label its links)
      tagName: key === defaultKey || links ? '' : (src.kind === 'array' ? lastSegment(src.path) : ''),
      filters: [],
      filterMode: 'all',
      maxImport: 2000,
    };
  }, [sources, parsed, tableIds, defaultKey, sharedIdHub]);

  /** Open another table: keep the current one's settings for later */
  const selectSource = (key: string) => {
    if (key === activeKey) return;
    if (activeKey) setConfigs((c) => ({ ...c, [activeKey]: snapshot() }));
    setSrcKey(key);
  };

  /** Change one field of a table's mapping, open or not */
  const updateTableField = (key: string, field: string, patch: Partial<FieldMapping>) => {
    if (key === activeKey) {
      setMapping((m) => (m[field] ? { ...m, [field]: { ...m[field], ...patch } } : m));
      return;
    }
    setConfigs((c) => {
      const cfg = c[key] ?? autoConfigFor(key);
      if (!cfg?.mapping[field]) return c;
      return { ...c, [key]: { ...cfg, mapping: { ...cfg.mapping, [field]: { ...cfg.mapping[field], ...patch } } } };
    });
  };

  /** From the diagram: point a field into a table, or make it a plain property again */
  const setTableRef = (key: string, field: string, target: string | null) =>
    updateTableField(key, field, target === null
      ? { target: 'property', refSource: undefined }
      : { enabled: true, target: 'ref', refSource: target === key ? undefined : target });

  const toggleIncluded = (key: string) => setIncluded((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  // Initialise the table being opened: its saved settings, else the defaults
  useEffect(() => {
    if (fields.length === 0) { setMapping({}); setChildMappings({}); return; }
    // Saved settings are read, not watched: only opening a table re-runs this
    const saved = configs[activeKey];
    const cfg = saved && saved.fieldSig === fieldSig ? saved : autoConfigFor(activeKey);
    if (!cfg) return;
    setMapping(cfg.mapping);
    setChildMappings(cfg.childMappings);
    setLabelTemplate(cfg.labelTemplate);
    setTagName(cfg.tagName);
    setFilters(cfg.filters);
    setFilterMode(cfg.filterMode);
    setMaxImport(cfg.maxImport);
    setMergeField(cfg.mergeField);
    setEventMapping(cfg.events);
    setLinkMapping(cfg.links);
    setSuggestionDismissed(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldSig, activeKey]);

  // Signature of the current shape + best-matching saved template (suggestion).
  const signature = useMemo(() => computeSignature(fields), [fields]);
  // Templates of the same format only: a CSV template is no use on JSON, and
  // back. One saved before formats were told apart was made on JSON (the
  // only format then), unless its fields match this CSV's columns.
  const templates = useMemo(() => allTemplates.filter((tpl) => {
    const format = fromCsv ? 'csv' : 'json';
    if (tpl.config.format) return tpl.config.format === format;
    return format === 'json' || signatureOverlap(tpl.signature, signature) >= 0.6;
  }), [allTemplates, fromCsv, signature]);
  const suggestion = useMemo(() => {
    if (suggestionDismissed || fields.length === 0) return null;
    let best: typeof templates[number] | null = null;
    let score = 0;
    for (const tpl of templates) {
      const s = signatureOverlap(tpl.signature, signature);
      if (s > score) { score = s; best = tpl; }
    }
    return best && score >= 0.6 ? best : null;
  }, [templates, signature, fields.length, suggestionDismissed]);

  // Apply a saved config: only fields present in the current shape are overridden.
  // A multi-table template sets every table of the payload it knows, and the
  // tables to import together; an older one sets the open table only.
  const applyConfig = useCallback((cfg: MappingConfig) => {
    const keep = <T,>(current: Record<string, T>, saved: Record<string, T>) => {
      const nxt = { ...current };
      for (const k of Object.keys(saved)) if (nxt[k]) nxt[k] = saved[k];
      return nxt;
    };
    // A table is found by its name; a one-table payload (a CSV, named after
    // its file) takes the settings of the table open at save time whatever
    // its name, so that the template works on the next file of the same kind
    const own = cfg.tables?.[activeKey] ?? (!cfg.tables || tableSources.length === 1 ? cfg : null);
    setIgnoreEmpty(cfg.ignoreEmpty);
    setAttachExisting(cfg.attachExisting ?? false);
    setImportTimeZone(cfg.timeZone);
    setLayout((LAYOUTS.includes(cfg.layout as LayoutType) ? cfg.layout : 'force') as LayoutType);
    if (own) {
      setLabelTemplate(own.labelTemplate);
      setTagName(own.tagName);
      setMapping((prev) => keep(prev, own.mapping));
      setChildMappings((prev) => keep(prev, own.childMappings));
      if (own.filters) setFilters(own.filters);
      if (own.filterMode) setFilterMode(own.filterMode);
      if (own.maxImport !== undefined) setMaxImport(own.maxImport);
      setMergeField(own.mergeField);
      setEventMapping(own.events);
      setLinkMapping(own.links);
    }
    if (cfg.tables) {
      const present = new Set(sources.map((src) => sourceKey(src)));
      const others: Record<string, SourceConfig> = {};
      for (const [key, saved] of Object.entries(cfg.tables)) {
        if (key === activeKey || !present.has(key)) continue;
        const base = configs[key] ?? autoConfigFor(key);
        if (!base) continue;
        others[key] = {
          ...base,
          labelTemplate: saved.labelTemplate,
          tagName: saved.tagName,
          mapping: keep(base.mapping, saved.mapping),
          childMappings: keep(base.childMappings, saved.childMappings),
          filters: saved.filters ?? base.filters,
          filterMode: saved.filterMode ?? base.filterMode,
          maxImport: saved.maxImport ?? base.maxImport,
          mergeField: saved.mergeField,
          events: saved.events,
          links: saved.links,
        };
      }
      setConfigs((c) => ({ ...c, ...others }));
      const inc = (cfg.included ?? []).filter((key) => present.has(key));
      if (inc.length > 0) setIncluded(new Set(inc));
    }
    setSuggestionDismissed(true);
  }, [activeKey, sources, tableSources, configs, autoConfigFor]);

  // With a template selected, saving updates it; otherwise it asks for a name
  // and creates one (`name`).
  const handleSaveTemplate = useCallback(async (name: string | null) => {
    const selected = templates.find((x) => x.id === selectedTemplateId);
    const n = name?.trim() ?? '';
    if (!selected && !n) return;
    // Every checked table, the open one as being edited
    const all: Record<string, SourceConfig> = { ...configs, [activeKey]: snapshot() };
    const tables: Record<string, TableConfig> = {};
    for (const key of new Set([activeKey, ...included])) {
      const c = all[key] ?? autoConfigFor(key);
      if (!c) continue;
      tables[key] = {
        labelTemplate: c.labelTemplate, tagName: c.tagName, mapping: c.mapping, childMappings: c.childMappings,
        filters: c.filters, filterMode: c.filterMode, maxImport: c.maxImport, mergeField: c.mergeField,
        events: c.events, links: c.links,
      };
    }
    // Updating: keep the template's tables this payload does not have
    const present = new Set(sources.map((src) => sourceKey(src)));
    const kept = Object.entries(selected?.config.tables ?? {}).filter(([key]) => !present.has(key));
    const config: MappingConfig = {
      labelTemplate, tagName, ignoreEmpty, layout, mapping, childMappings,
      filters, filterMode, maxImport, mergeField, events: eventMapping, links: linkMapping,
      format: fromCsv ? 'csv' : 'json',
      attachExisting,
      ...(importTimeZone ? { timeZone: importTimeZone } : {}),
      tables: { ...Object.fromEntries(kept), ...tables }, included: [...included],
    };
    try {
      if (selected) {
        await updateTemplate(selected.id, { signature, config });
        setTemplateSaved(true);
        setTimeout(() => setTemplateSaved(false), 1500);
      } else {
        const tpl = await saveTemplate(n, signature, config);
        setSelectedTemplateId(tpl.id);
      }
      setSavingName(null);
      setError(null);
    } catch (e) {
      console.error('Save mapping template failed', e);
      setError(t('importJsonMapping.saveTemplateError'));
    }
    // snapshot() reads the edited state listed here
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labelTemplate, tagName, ignoreEmpty, layout, mapping, childMappings, signature, saveTemplate, t,
    configs, activeKey, included, autoConfigFor, fieldSig, filters, filterMode, maxImport, mergeField, eventMapping, linkMapping, fromCsv,
    attachExisting, importTimeZone,
    templates, selectedTemplateId, sources, updateTemplate]);

  /** What a file that could not be read gets as message: the line of JSON Lines that broke, else the cause */
  const fileErrorText = useCallback((e: unknown) => {
    if (e instanceof JsonFileError) return e.line !== undefined ? t('importJsonMapping.badLine', { line: e.line }) : t('importJsonMapping.fileError', { message: e.message });
    return t('importJsonMapping.invalidJson');
  }, [t]);

  /** delimiter: the CSV delimiter to use, detected when empty */
  const parse = useCallback((raw: string, name?: string, delimiter = '') => {
    rawRef.current = raw;
    if (!raw.trim()) { setError(null); setParsed(null); return; }
    try {
      // JSON first, unless the file says CSV; a text that is not JSON may be CSV
      let data: unknown;
      const csvFirst = !!name && /\.(csv|tsv)$/i.test(name);
      if (!csvFirst) {
        try { data = JSON.parse(raw); } catch { data = undefined; }
      }
      // One JSON object per line (JSON Lines): one table named after the file
      if (data === undefined && !csvFirst) data = jsonLinesAsTable(raw, name) ?? undefined;
      const fromCsvText = data === undefined;
      // A GeoJSON: one table of its features, coordinates read from the geometry
      if (isFeatureCollection(data)) data = geoJSONAsTable(data, name);
      if (data === undefined) {
        setDetectedDelim(detectCSVDelimiter(stripBom(raw)));
        data = csvAsTable(raw, name, delimiter);
        if (data === null) throw new Error('not JSON nor CSV');
      }
      applyData(data, fromCsvText);
    } catch (e) {
      setParsed(null);
      setStreamed(NO_STREAMS);
      setError(fileErrorText(e));
    }
    // applyData is stable (setters only)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, fileErrorText]);

  /** Parsed data in place: its tables, the one opened and the tables of links that come with it. */
  /** `stream`: the first table's rows read again (a big CSV, a Parquet), or the arrays read again by their path (a big JSON) */
  const applyData = useCallback((data: unknown, csv: boolean, stream: StreamedRows | ReadonlyMap<string, StreamedRows> | null = null) => {
    {
      setFromCsv(csv);
      const all = findRecordSources(data);
      const first = all[0];
      let byKey: StreamedTables = NO_STREAMS;
      if (stream instanceof Map) {
        const m = new Map<string, StreamedRows>();
        for (const src of all) {
          const rows = src.kind === 'array' && !src.keyed ? stream.get(src.path) : undefined;
          if (rows) m.set(sourceKey(src), rows);
        }
        byKey = m;
      } else if (stream && first) {
        byKey = new Map([[sourceKey(first), stream as StreamedRows]]);
      }
      setStreamed(byKey);
      setError(null);
      setParsed(data);
      const srcs = findRecordSources(data);
      const def = pickDefaultSource(srcs);
      // A table of links and the tables it links come together, the elements open
      const links = def ? linkTablesOf(data, srcs) : [];
      const defKey = def ? sourceKey(def) : '';
      const openKey = links.find((l) => l.key === defKey)?.ends.fromTable ?? defKey;
      const inc = new Set(openKey ? [openKey] : []);
      for (const l of links) {
        if (inc.has(l.ends.fromTable) || inc.has(l.ends.toTable)) [l.key, l.ends.fromTable, l.ends.toTable].forEach((k) => inc.add(k));
      }
      setSrcKey(openKey);
      setConfigs({});
      setIncluded(inc);
      setSelectedTemplateId('');
      if (!def) setError(t('importJsonMapping.noArray'));
    }
  }, [t]);

  // Load content: above LARGE_TEXT, keep it OUT of the textarea (10 MB in a
  // controlled textarea freezes the UI) — show an info banner instead.
  const loadContent = useCallback((content: string, label: string | null, name?: string) => {
    bigFileRef.current = null;
    sourceFileRef.current = null;
    if (content.length > LARGE_TEXT) {
      setText('');
      setLoadedInfo(label ?? formatBytes(content.length, i18n.language));
    } else {
      setText(content);
      setLoadedInfo(null);
    }
    // Loaded: the raw text folds away, the mapping gets the room
    setRawHidden(true);
    setContentFile(name);
    setImportSource(name ?? '');
    // A new content: its delimiter is detected again
    setDelimChoice('auto');
    setCustomDelim('');
    parse(content, name);
  }, [parse, i18n.language]);

  /** A big CSV read from its bytes with `delimiter` (detected when empty); the file is kept to be read again */
  // The last read of a big CSV asked: an earlier one ending after it (another delimiter chosen meanwhile) is dropped
  const bigReadSeq = useRef(0);
  const readBigCsv = useCallback(async (file: File, delimiter: string) => {
    const seq = ++bigReadSeq.current;
    // Too big for the canvas: a sample, the file read again by slices at the import
    const big = await openBigCsv(file, file.name, delimiter, SAMPLE);
    if (seq !== bigReadSeq.current) return;
    if (big) {
      setDetectedDelim(big.detected);
      applyData(big.table, true, big.streamed);
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (seq !== bigReadSeq.current) return;
    setDetectedDelim(detectCSVBytesDelimiter(bytes));
    const data = csvBytesAsTable(bytes, file.name, delimiter);
    if (data === null) {
      setParsed(null);
      setError(t('importJsonMapping.invalidJson'));
      return;
    }
    applyData(data, true);
  }, [applyData, t]);

  /**
   * Load a file: a big CSV is read from its bytes, never as one text (a file of hundreds of megabytes
   * would sit in memory twice over); anything else as its text.
   */
  const loadFile = useCallback(async (file: File) => {
    const label = `${file.name} — ${formatBytes(file.size, i18n.language)}`;
    // A Parquet file: its rows read batch by batch, typed as JSON values
    if (isParquetName(file.name)) {
      setText('');
      setLoadedInfo(label);
      setRawHidden(true);
      setContentFile(file.name);
      setImportSource(file.name);
      rawRef.current = '';
      bigFileRef.current = null;
      try {
        const { table, streamed: rows } = await openParquet(file, file.name, SAMPLE);
        applyData(table, false, rows);
      } catch (e) {
        setParsed(null);
        setStreamed(NO_STREAMS);
        setError(t('importJsonMapping.parquetError', { message: e instanceof Error ? e.message : String(e) }));
      }
      return;
    }
    // A JSON too big to be one text (a browser string holds 512 MB to 1 GB): its structure, big arrays cut, read again at the import
    if (!/\.(csv|tsv)$/i.test(file.name) && file.size > BIG_JSON) {
      setText('');
      setLoadedInfo(label);
      setRawHidden(true);
      setContentFile(file.name);
      setImportSource(file.name);
      rawRef.current = '';
      bigFileRef.current = null;
      setReading(true);
      try {
        const big = await openBigJson(file, file.name, SAMPLE);
        if (!big) throw new Error('not JSON');
        applyData(big.data, false, big.streams);
      } catch (e) {
        setParsed(null);
        setStreamed(NO_STREAMS);
        setError(fileErrorText(e));
      } finally {
        setReading(false);
      }
      return;
    }
    // A small file, or not a CSV: its text (a small one stays editable in the text box)
    if (!/\.(csv|tsv)$/i.test(file.name) || file.size <= LARGE_TEXT) {
      let content: string;
      try {
        content = await file.text();
      } catch (e) {
        setParsed(null);
        setStreamed(NO_STREAMS);
        setError(t('importJsonMapping.fileError', { message: e instanceof Error ? e.message : String(e) }));
        return;
      }
      loadContent(content, label, file.name);
      return;
    }
    setText('');
    setLoadedInfo(label);
    setRawHidden(true);
    setContentFile(file.name);
    setImportSource(file.name);
    rawRef.current = '';
    bigFileRef.current = file;
    setDelimChoice('auto');
    setCustomDelim('');
    await readBigCsv(file, '');
  }, [loadContent, readBigCsv, applyData, fileErrorText, t, i18n.language]);

  const delimiterOf = (choice: typeof delimChoice, custom: string) => (choice === 'auto' ? '' : choice === 'custom' ? custom : choice);
  const changeDelimiter = (choice: typeof delimChoice, custom: string) => {
    setDelimChoice(choice);
    setCustomDelim(custom);
    // A big file read again from its bytes, else the text kept
    if (bigFileRef.current) void readBigCsv(bigFileRef.current, delimiterOf(choice, custom));
    else parse(rawRef.current, contentFile, delimiterOf(choice, custom));
  };
  const delimLabel = (d: string) => (d === '\t' ? t('export.csv.tab') : d);

  const { toCsv, picker: sheetPicker } = useSpreadsheetToCsv();
  const handleFile = useCallback(async (chosen: File) => {
    // A workbook (XLSX, ODS): the CSV of the sheet chosen
    const converted = await toCsv(chosen);
    if (!('file' in converted)) {
      if ('error' in converted) toast.error(converted.error);
      return;
    }
    await loadFile(converted.file);
    // The file chosen (the workbook), whose SHA-256 is kept with the dossier
    sourceFileRef.current = chosen;
  }, [loadFile, toCsv]);

  // Pre-fill from a paste when the modal opens
  useEffect(() => {
    if (isOpen && initialJson) {
      // A file shows its name rather than its content
      loadContent(initialJson, initialName ? `${initialName} — ${formatBytes(initialJson.length, i18n.language)}` : null, initialName);
      onInitialTaken?.();
      sourceFileRef.current = initialSource ?? null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialJson, initialName]);

  // Pre-fill from a file chosen in the import dialog (a big CSV: read from its bytes)
  useEffect(() => {
    if (!isOpen || !initialFile) return;
    onInitialTaken?.();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loadFile reads the file before it sets any state
    void loadFile(initialFile).then(() => {
      // The file whose SHA-256 is kept with the dossier: the one chosen, else the one read
      sourceFileRef.current = initialSource ?? initialFile;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialFile]);

  // Preview of the first record's computed label
  const previewLabel = useMemo(() => {
    if (filteredRaw.length === 0) return '';
    const flat = flattenRecord(filteredRaw[0]);
    const label = applyTemplate(labelTemplate, flat);
    // A link: its two ends, then its label (the tag when there is none)
    if (linkMapping) {
      const end = (k: string) => valueToString(flat[k]).trim() || '—';
      const text = label || tagName.trim();
      return `${end(linkMapping.fromField)} → ${end(linkMapping.toField)}${text ? ` — ${text}` : ''}`;
    }
    return label || t('importJsonMapping.noLabel');
  }, [filteredRaw, labelTemplate, linkMapping, tagName, t]);

  const setFieldTarget = (key: string, target: MappingTarget) =>
    setMapping((m) => {
      const next = { ...m, [key]: { ...m[key], target } };
      // A lat and a lng both mapped: their system guessed on the sample (degrees, or a projection), unless chosen
      const lat = Object.keys(next).find((k) => next[k]?.enabled && next[k]?.target === 'lat');
      const lng = Object.keys(next).find((k) => next[k]?.enabled && next[k]?.target === 'lng');
      if (lat && lng && !next[lat]!.crs && !next[lng]!.crs) {
        const crs = guessCoordCrs(records, lat, lng);
        if (crs !== 'wgs84') {
          next[lat] = { ...next[lat]!, crs };
          next[lng] = { ...next[lng]!, crs };
        }
      }
      return next;
    });
  // The system of the lat/lng fields: the same on both
  const setCoordCrs = (crs: CoordCrs) =>
    setMapping((m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v && (v.target === 'lat' || v.target === 'lng') ? { ...v, crs: crs === 'wgs84' ? undefined : crs } : v])));
  const setFieldKey = (key: string, propKey: string) =>
    setMapping((m) => ({ ...m, [key]: { ...m[key], propKey } }));
  const setFieldEnabled = (key: string, enabled: boolean) =>
    setMapping((m) => ({ ...m, [key]: { ...m[key], enabled } }));
  const allEnabled = scalarFields.length > 0 && scalarFields.every((f) => mapping[f.key]?.enabled);
  const toggleAll = () =>
    setMapping((m) => {
      const target = !allEnabled;
      const next = { ...m };
      for (const f of scalarFields) if (next[f.key]) next[f.key] = { ...next[f.key], enabled: target };
      return next;
    });
  const setFieldRefSource = (key: string, refSource: string | undefined) =>
    setMapping((m) => ({ ...m, [key]: { ...m[key], refSource } }));
  // Tables a link end or an event's element can name the ids of
  const endTables = tableSources.filter((src) => sourceKey(src) !== activeKey);
  const setEndTable = (key: string, table: string | undefined) =>
    setMapping((m) => ({ ...m, [key]: table
      ? { ...m[key], enabled: true, target: 'ref', refSource: table }
      : { ...m[key], target: 'property', propKey: m[key]?.propKey || lastSegment(key), refSource: undefined } }));
  /** On the link or one of its ends; `-id`: that end, and it tells its elements apart */
  const setFieldHolder = (key: string, choice: HolderChoice) =>
    setMapping((m) => {
      const holder = choice === 'link' ? undefined : choice.startsWith('from') ? 'from' as const : 'to' as const;
      return { ...m, [key]: { ...m[key], holder, identifies: choice.endsWith('-id') || undefined } };
    });
  // Ends named by value that take fields of the row but none telling them
  // apart: two homonyms there make one element, and its links mix
  const homonymEnds = useMemo((): ('from' | 'to')[] => {
    if (!linkMapping?.fromField || !linkMapping.toField) return [];
    return (['from', 'to'] as const).filter((end) => {
      const field = end === 'from' ? linkMapping.fromField : linkMapping.toField;
      if (mapping[field]?.target === 'ref' && mapping[field]?.refSource) return false;
      const held = Object.values(mapping).filter((m) => m?.enabled && m.holder === end && HOLDABLE_TARGETS.includes(m.target));
      return held.length > 0 && !held.some((m) => m.identifies);
    });
  }, [linkMapping, mapping]);
  const setFieldPivotMatch = (key: string, pivotMatch: string) =>
    setMapping((m) => ({ ...m, [key]: { ...m[key], pivotMatch: pivotMatch || undefined } }));
  const setFieldOwner = (key: string, pivotOwner: string | undefined) =>
    setMapping((m) => ({ ...m, [key]: { ...m[key], pivotOwner } }));
  /** Fields a pivot can be attached to, besides the record's element: the
   *  other end of a link, the other pivots */
  const pivotOwners = (key: string): string[] => {
    const ends = linkMapping ? [linkMapping.toField] : [];
    const pivots = scalarFields
      .filter((f) => f.key !== key && mapping[f.key]?.enabled && mapping[f.key]?.target === 'pivot')
      .map((f) => f.key);
    return [...new Set([...ends, ...pivots])].filter((k) => k && k !== key);
  };
  // Event and link settings: a label, then its column(s)
  const modeSelectCls = 'px-2 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary';
  const modeField = (label: string, control: React.ReactNode) => (
    <div className="flex items-center gap-1.5">
      <span className="text-xs font-medium text-text-secondary">{label}</span>
      {control}
    </div>
  );
  /** A labelled column picker of an event or link setting; a time column is narrower */
  const fieldSelect = <T extends { dateField?: string; timeField?: string; endField?: string; endTimeField?: string }>(
    cur: T, set: (next: T) => void, key: Extract<keyof T, string>, testId: string, labelKey: string, optional: boolean, time = false,
  ) => modeField(t(`importJsonMapping.${labelKey}`), (
    <select
      value={((cur as Record<string, unknown>)[key] as string | undefined) ?? ''}
      onChange={(e) => set(withTime(cur, key, e.target.value || undefined))}
      data-testid={testId}
      aria-label={t(`importJsonMapping.${labelKey}`)}
      className={`${time ? 'max-w-[120px]' : 'max-w-[160px]'} ${modeSelectCls}`}
    >
      {optional ? <option value="">{t('importJsonMapping.eventEndNone')}</option>
        : !(cur as Record<string, unknown>)[key] && <option value="">—</option>}
      {scalarFields.map((f) => <option key={f.key} value={f.key}>{f.key}</option>)}
    </select>
  ));
  /** Start or end: its date and time side by side, wrapping together */
  const datePair = (children: React.ReactNode) => <div className="flex flex-wrap items-center gap-x-3 gap-y-2">{children}</div>;
  // Columns an event or link setting uses: shown as such in the table, not as fields to map
  const roles = new Map<string, string>();
  const roleNames: [string | undefined, string][] = eventMapping
    ? [[eventMapping.hostField, 'eventHost'], [eventMapping.dateField, 'eventDate'], [eventMapping.timeField, 'fieldTime'], [eventMapping.endField, 'eventEnd'], [eventMapping.endTimeField, 'fieldEndTime']]
    : linkMapping
      ? [[linkMapping.fromField, 'linkFrom'], [linkMapping.toField, 'linkTo'], [linkMapping.dateField, 'eventDate'], [linkMapping.timeField, 'fieldTime'], [linkMapping.endField, 'eventEnd'], [linkMapping.endTimeField, 'fieldEndTime']]
      : [];
  for (const [k, role] of roleNames) if (k && !roles.has(k)) roles.set(k, role);
  // A column "Attached to" when a field can go elsewhere than on the record's element
  const showAttach = !!linkMapping || scalarFields.some((f) => mapping[f.key]?.enabled && mapping[f.key]?.target === 'pivot' && pivotOwners(f.key).length > 0);
  const gridCols = showAttach ? 'grid-cols-[24px_1fr_1fr_130px_96px_100px]' : 'grid-cols-[24px_1fr_1fr_130px_100px]';
  const setFieldOrder = (key: string, coordOrder: CoordOrder) =>
    setMapping((m) => ({ ...m, [key]: { ...m[key], coordOrder } }));
  const setChild = (key: string, patch: Partial<ChildMapping>) =>
    setChildMappings((c) => ({ ...c, [key]: { ...c[key], ...patch } }));
  const addFilter = () => setFilters((f) => [...f, { field: '', op: 'contains', value: '' }]);
  const updateFilter = (i: number, patch: Partial<FilterCond>) =>
    setFilters((f) => f.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));
  const removeFilter = (i: number) => setFilters((f) => f.filter((_, idx) => idx !== i));
  const allChildrenEnabled = childArrayFields.length > 0 && childArrayFields.every((f) => childMappings[f.key]?.enabled);
  const toggleAllChildren = () =>
    setChildMappings((c) => {
      const target = !allChildrenEnabled;
      const next = { ...c };
      for (const f of childArrayFields) if (next[f.key]) next[f.key] = { ...next[f.key], enabled: target };
      return next;
    });

  /** Records each checked table would import (its filters and cap applied) */
  const planFor = useCallback((key: string, cfg: SourceConfig, uncapped = false) => {
    const src = sources.find((x) => sourceKey(x) === key);
    if (!src) return null;
    const raw = rawRecordsForSource(parsed, src);
    const active = cfg.filters.filter(condActive);
    const filtered = active.length === 0
      ? raw
      : raw.filter((r) => (cfg.filterMode === 'all' ? active.every((c) => evalCond(r, c)) : active.some((c) => evalCond(r, c))));
    // The "Max" cap keeps the canvas usable: a mass import takes every record
    const keep = (r: Record<string, unknown>) => cfg.filterMode === 'all' ? active.every((c) => evalCond(r, c)) : active.some((c) => evalCond(r, c));
    // Too big to hold: the sample for the fields, the file read again (filtered) at the import
    const stream = streamed.get(key);
    if (stream) {
      const read = stream.rows;
      const rows = active.length === 0 ? read : async function* (signal?: AbortSignal) {
        for await (const batch of read(signal)) yield batch.filter(keep);
      };
      const hit = active.length > 0 ? foundFor(key, cfg) : null;
      return { key, src, cfg, raw: filtered.length > 0 || !hit ? filtered : hit.records, count: hit?.matched ?? stream.count, rows, cappedOut: 0 };
    }
    const capped = !uncapped && cfg.maxImport > 0 && !cfg.events ? filtered.slice(0, cfg.maxImport) : filtered;
    return { key, src, cfg, raw: capped, count: undefined as number | undefined, rows: undefined as StreamedRows['rows'] | undefined, cappedOut: filtered.length - capped.length };
  }, [sources, parsed, streamed, foundFor]);

  // How many elements the checked tables give (the open one as edited)
  const includedCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const key of included) {
      if (key === activeKey) { counts.set(key, importCount); continue; }
      const cfg = configs[key] ?? autoConfigFor(key);
      const plan = cfg ? planFor(key, cfg) : null;
      counts.set(key, plan ? plan.count ?? plan.raw.length : 0);
    }
    return counts;
  }, [included, activeKey, importCount, configs, autoConfigFor, planFor]);
  // The same before the "Max" cap: the size of the file, which decides the mass import
  const includedMatched = useMemo(() => {
    const counts = new Map<string, number>();
    for (const key of included) {
      if (key === activeKey) { counts.set(key, matchedCount); continue; }
      const cfg = configs[key] ?? autoConfigFor(key);
      const plan = cfg ? planFor(key, cfg, true) : null;
      counts.set(key, plan ? plan.count ?? plan.raw.length : 0);
    }
    return counts;
  }, [included, activeKey, matchedCount, configs, autoConfigFor, planFor]);
  // References of the open table to another checked table: each can carry
  // its records into the element they point to
  const mergeSelectId = useId();
  const recordAsId = useId();
  const importSourceId = useId();

  // Switching to events: the date is the first date field, the element the
  // first other field (both changed in the selects)
  const setRecordAs = (as: 'element' | 'event' | 'link') => {
    const isDate = (k: string) => mapping[k]?.target === 'date' || guessTarget(k) === 'date';
    setEventMapping(undefined);
    setLinkMapping(undefined);
    if (as === 'event') {
      const guess = guessEventFields(records, scalarFields, isDate);
      setEventMapping({ hostField: guess.hostField, dateField: guess.dateField, timeField: guessTimeField(records, fields, guess.dateField) });
      // The element's name labelled every record: an event wants its kind instead
      setLabelTemplate(guess.labelTemplate);
    } else if (as === 'link') {
      const guess = guessLinkFields(records, fields, isDate);
      // Ends naming the ids of other tables: they link those tables' elements
      const ends = detectLinkEnds(records, fields, tableIds.filter((x) => x.key !== activeKey));
      if (ends) {
        setLinkMapping({ ...guess, fromField: ends.fromField, toField: ends.toField });
        setMapping((m) => withEndHolders(m, records, ends));
        setMapping((m) => ({
          ...m,
          [ends.fromField]: { ...m[ends.fromField], enabled: true, target: 'ref', refSource: ends.fromTable },
          [ends.toField]: { ...m[ends.toField], enabled: true, target: 'ref', refSource: ends.toTable },
        }));
      } else {
        setLinkMapping(guess);
        if (guess.fromField && guess.toField) setMapping((m) => withEndHolders(m, records, guess as { fromField: string; toField: string }));
      }
      // The label of each link is written by the analyst; empty, it takes the tag
      setLabelTemplate(ends?.labelField ? `{${ends.labelField}}` : '');
    } else {
      setLabelTemplate(guessLabelTemplate(scalarFields));
    }
  };
  /** Ends of the links chosen: the fields that follow one of them proposed on it */
  const setLinkEnds = (next: LinkMapping) => {
    setLinkMapping(next);
    if (next.fromField && next.toField) setMapping((m) => withEndHolders(m, records, { fromField: next.fromField, toField: next.toField }));
  };
  /** Choosing a date column also picks its time column, when the file splits them */
  const withTime = <T extends { dateField?: string; timeField?: string; endField?: string; endTimeField?: string }>(cur: T, key: string, value: string | undefined): T => {
    const next = { ...cur, [key]: value };
    if (key === 'dateField') next.timeField = guessTimeField(records, fields, value);
    if (key === 'endField') next.endTimeField = guessTimeField(records, fields, value);
    return next;
  };
  const mergeCandidates = useMemo(() => scalarFields
    .filter((f) => {
      const m = mapping[f.key];
      return m?.enabled && m.target === 'ref' && !!m.refSource && m.refSource !== activeKey && included.has(m.refSource);
    })
    .map((f) => {
      const src = sources.find((x) => sourceKey(x) === mapping[f.key].refSource);
      return { field: f.key, table: src ? sourceName(src, wholeObject) : String(mapping[f.key].refSource) };
    }), [scalarFields, mapping, activeKey, included, sources, wholeObject]);

  // Records of a table folded into another one create no element
  const mergedTables = useMemo(() => {
    const merged = new Set<string>();
    for (const key of included) {
      const cfg = key === activeKey ? { mapping, mergeField } : configs[key];
      if (cfg && mergeTargetOf(key, cfg, included)) merged.add(key);
    }
    return merged;
  }, [included, activeKey, mapping, mergeField, configs]);
  const totalImportCount = [...includedCounts.entries()].reduce((sum, [key, n]) => sum + (mergedTables.has(key) ? 0 : n), 0);
  // Records to create, as the measure of the import's size (for a table of
  // links, the elements its ends create are known only once read)
  // Offered by the size of the file (before the cap: a big file is seen with
  // the default Max); the canvas refused by what would go on it (after the cap)
  const totalMatchedCount = [...includedMatched.entries()].reduce((sum, [key, n]) => sum + (mergedTables.has(key) ? 0 : n), 0);
  // A referential holds a DataLake only: always in mass
  // A table read again at the import goes in mass only (only a sample of it is held), however few of its records pass the filter
  const streamedIncluded = [...streamed.keys()].some((k) => included.has(k));
  const massOffered = referential || streamedIncluded ? totalMatchedCount > 0 : totalMatchedCount > MASS_SUGGEST;
  const canvasRefused = totalImportCount > CANVAS_LIMIT || streamedIncluded;
  // Past what the canvas holds, the mass is chosen unless the canvas is (the cap then applies)
  const massActive = massOffered && (!!referential || canvasRefused || massChoice === 'mass' || (massChoice === null && totalMatchedCount > CANVAS_LIMIT));

  // What the checked tables ask for that a mass import does not carry: said
  // before the import, never dropped in silence
  const massIssues = useMemo(() => {
    if (!massActive) return null;
    const events: string[] = [];
    const items: { key: string; fields: string[] }[] = [];
    const add = (key: string, field: string) => {
      let item = items.find((x) => x.key === key);
      if (!item) items.push((item = { key, fields: [] }));
      if (!item.fields.includes(field)) item.fields.push(field);
    };
    const itemOf: Partial<Record<string, string>> = { asset: 'massItemAsset', polygon: 'massItemPolygon' };
    for (const key of included) {
      const cfg = key === activeKey
        ? { mapping, childMappings, events: eventMapping, links: linkMapping, mergeField }
        : configs[key] ?? autoConfigFor(key);
      if (!cfg) continue;
      const src = sources.find((x) => sourceKey(x) === key);
      const name = src ? sourceName(src, wholeObject) : key;
      if (cfg.events) { events.push(name); continue; }
      for (const [field, m] of Object.entries(cfg.mapping)) {
        if (!m?.enabled) continue;
        if (MASS_UNSUPPORTED_TARGETS.includes(m.target)) add(itemOf[m.target]!, field);
      }
      for (const [field, cm] of Object.entries(cfg.childMappings)) if (cm?.enabled) add('massItemChildren', field);
      if (!cfg.links && mergeTargetOf(key, cfg, included) && cfg.mergeField) add('massItemMerge', cfg.mergeField);
    }
    if (attachExisting) items.push({ key: 'massItemAttach', fields: [] });
    return { events, items };
  }, [massActive, included, activeKey, mapping, childMappings, eventMapping, linkMapping, mergeField, configs, autoConfigFor, sources, wholeObject, attachExisting]);

  /**
   * What the mass import will make of the checked element tables: the fields
   * searched with the label, the coordinates placing them on the map, and a
   * label repeated over many records (the search by label then finds nothing
   * useful). Read on a sample spread over each table.
   */
  const massSearch = useMemo(() => {
    if (!massActive) return null;
    const searched: string[] = [];
    const geo: string[] = [];
    const dated: string[] = [];
    const repeated: { table: string; distinct: number; sample: number }[] = [];
    // A table with an id: its records may find elements already in the mass
    let keyed = false;
    for (const src of tableSources) {
      const key = sourceKey(src);
      if (!included.has(key)) continue;
      const cfg = key === activeKey
        ? { mapping, labelTemplate, events: eventMapping, links: linkMapping, filters, filterMode }
        : configs[key] ?? autoConfigFor(key);
      if (!cfg || cfg.events) continue;
      // The records imported: the filter applied (found through the whole file when the sample's start has none)
      const all = rawRecordsForSource(parsed, src);
      const active = cfg.filters.filter(condActive);
      const kept = active.length === 0 ? all : all.filter((r) => (cfg.filterMode === 'all' ? active.every((c) => evalCond(r, c)) : active.some((c) => evalCond(r, c))));
      const records = kept.length > 0 || active.length === 0 ? kept : foundFor(key, cfg)?.records ?? kept;
      // A table of links: the fields it puts on its ends are searched on their elements
      if (cfg.links?.fromField && cfg.links.toField) {
        for (const f of searchableFields({ records, mapping: cfg.mapping, links: cfg.links }, included)) if (!searched.includes(f.propKey)) searched.push(f.propKey);
        continue;
      }
      if (Object.values(cfg.mapping).some((m) => m?.enabled && m.target === 'id')) keyed = true;
      for (const f of searchableFields({ records, mapping: cfg.mapping }, included)) if (!searched.includes(f.propKey)) searched.push(f.propKey);
      const time = timeFieldOf({ records, mapping: cfg.mapping }, included);
      if (time && !dated.includes(time)) dated.push(time);
      for (const [field, m] of Object.entries(cfg.mapping)) if (m?.enabled && (m.target === 'lat' || m.target === 'lng' || m.target === 'latlng') && !geo.includes(field)) geo.push(field);
      const step = Math.max(1, Math.floor(records.length / SAMPLE));
      const labels = new Set<string>();
      let read = 0;
      for (let i = 0; i < records.length && read < SAMPLE; i += step, read++) labels.add(applyTemplate(cfg.labelTemplate, flattenRecord(records[i]!)));
      if (read >= 100 && labels.size * 10 < read) repeated.push({ table: sourceName(src, wholeObject), distinct: labels.size, sample: read });
    }
    return { searched, geo, dated, repeated, keyed };
  }, [massActive, tableSources, included, activeKey, mapping, labelTemplate, eventMapping, linkMapping, filters, filterMode, configs, autoConfigFor, parsed, wholeObject, foundFor]);

  // Nothing dated in the DataLake: the columns of the open table that read as dates, one to choose
  const dateColumns = useMemo(() => {
    if (!massActive || !massSearch || massSearch.dated.length > 0) return [];
    const src = tableSources.find((s) => sourceKey(s) === activeKey);
    if (!src) return [];
    const records = rawRecordsForSource(parsed, src);
    const step = Math.max(1, Math.floor(records.length / 200));
    const stats = new Map<string, { values: number; dates: number; distinct: Set<number> }>();
    for (let i = 0, n = 0; i < records.length && n < 200; i += step, n++) {
      for (const [k, v] of Object.entries(flattenRecord(records[i]!))) {
        if (v === null || v === undefined || v === '' || typeof v === 'number' || typeof v === 'boolean') continue;
        const s = stats.get(k) ?? { values: 0, dates: 0, distinct: new Set<number>() };
        s.values++;
        const d = coerceForTarget(v, 'date');
        if (d instanceof Date && Number.isFinite(d.getTime())) {
          s.dates++;
          if (s.distinct.size < 3) s.distinct.add(d.getTime());
        }
        stats.set(k, s);
      }
    }
    return [...stats.entries()].filter(([, s]) => s.dates >= Math.max(2, s.values / 2) && s.distinct.size > 1).map(([k]) => k);
  }, [massActive, massSearch, tableSources, activeKey, parsed]);
  /** The column chosen dates the elements: mapped as a date */
  const dateBy = (key: string) =>
    setMapping((prev) => ({ ...prev, [key]: { ...(prev[key] ?? { propKey: key }), enabled: true, target: 'date' } as FieldMapping }));

  // Whether any checked table reads a date: the import zone then matters (and shows)
  const readsDates = useMemo(() => {
    for (const key of new Set([activeKey, ...included])) {
      const cfg = key === activeKey
        ? { mapping, events: eventMapping, links: linkMapping }
        : configs[key] ?? autoConfigFor(key);
      if (!cfg) continue;
      if (cfg.events?.dateField || cfg.links?.dateField) return true;
      if (Object.values(cfg.mapping).some((m) => m?.enabled && m.target === 'date')) return true;
    }
    return false;
  }, [activeKey, included, mapping, eventMapping, linkMapping, configs, autoConfigFor]);
  // The checked tables and their references, for the diagram
  const diagramTables = useMemo((): DiagramTable[] => tableSources
    .filter((src) => included.has(sourceKey(src)))
    .map((src) => {
      const key = sourceKey(src);
      const m = key === activeKey ? mapping : (configs[key] ?? autoConfigFor(key))?.mapping ?? {};
      const raw = rawRecordsForSource(parsed, src);
      const scalar = key === activeKey ? scalarFields : fieldsOf(raw).scalarFields;
      const idField = scalar.find((f) => m[f.key]?.enabled && m[f.key]?.target === 'id')?.key;
      const flats = raw.slice(0, SAMPLE).map((r) => flattenRecord(r));
      const refs = scalar
        .filter((f) => m[f.key]?.enabled && m[f.key]?.target === 'ref')
        .map((f) => {
          const target = m[f.key].refSource || key;
          // Share of the field's values found among the target's ids: tells a sound link from a broken one
          const ids = tableIds.find((x) => x.key === target)?.ids ?? new Set<string>();
          let total = 0, found = 0;
          for (const r of flats) {
            const v = r[f.key];
            for (const x of Array.isArray(v) ? v : (isBlank(v) ? [] : [v])) {
              const k = idKey(x);
              if (!k) continue;
              total++;
              if (ids.has(k)) found++;
            }
          }
          return { field: f.key, target, matched: total > 0 ? found / total : 0 };
        });
      const candidates = scalar
        .filter((f) => f.key !== idField && !(m[f.key]?.enabled && m[f.key]?.target === 'ref'))
        .map((f) => f.key);
      return { key, name: src.path, count: includedCounts.get(key) ?? 0, idField, refs, candidates };
    }), [tableSources, included, activeKey, mapping, configs, autoConfigFor, scalarFields, parsed, includedCounts, tableIds]);

  /**
   * The checked tables written into the dossier's imported mass
   * (massImport.ts), by batches, without building any element of the working
   * graph; the new block framed on the canvas once written.
   */
  const importInMass = useCallback(async (dossierId: string | null, plans: NonNullable<ReturnType<typeof planFor>>[]) => {
    // A big file still being counted: not waited for, its count estimated from the file's size (the new
    // block is laid out by it); counted already: its count is exact
    const countOf = (key: string, count: number | undefined) => {
      const s = streamed.get(key);
      return s?.counted && s.estimated !== undefined && count === s.count ? s.estimated : count;
    };
    const tables: MassTable[] = plans.map((p) => ({
      key: p.key,
      records: p.raw,
      // Not filtered (its count the lower bound seen): the file's
      ...(p.rows ? { count: countOf(p.key, p.count), rows: p.rows } : {}),
      mapping: p.cfg.mapping,
      labelTemplate: p.cfg.labelTemplate,
      kind: p.cfg.tagName,
      links: p.cfg.links?.fromField && p.cfg.links.toField ? p.cfg.links : undefined,
    }));
    // The working graph's box: the new block goes under it too (a referential has none)
    let minX = Infinity, maxY = -Infinity;
    for (const el of dossierId === null ? [] : useDossierStore.getState().elements) {
      if (el.position.x < minX) minX = el.position.x;
      if (el.position.y > maxY) maxY = el.position.y;
    }
    const avoid = Number.isFinite(minX) ? { minX, maxY } : null;
    setError(null);
    setCreating(true);
    setMassProgress({ phase: 'elements', done: 0, total: 0 });
    setMassCancelled(false);
    const abort = new AbortController();
    massAbortRef.current = abort;
    let shown = 0;
    // A new referential is made here, and dropped unless the import is done
    let madeId: string | null = null;
    let done = false;
    const inBase = async <T,>(fn: (base: BaseHandle) => Promise<T>): Promise<T | null> => {
      if (dossierId !== null) return withExistingDossierBase(dossierId, fn);
      const id = referential!.id ?? (madeId ??= await createReferential(referential!.name));
      return withReferentialBase(id, fn);
    };
    const changed = () => { if (dossierId !== null) dossierMassChanged(dossierId); };
    try {
      const result = await inBase((base) => writeMass(
        base,
        tables,
        { noLabel: t('importJsonMapping.noLabel'), included, source: importSource.trim() || undefined, avoid, replace: massReplace, signal: abort.signal, stats: dossierId === null, timeZone: importTimeZone },
        (phase, done, total, detail) => {
          // A few repaints a second at most (the engine sends the finishing's steps as often)
          const now = performance.now();
          if (phase !== 'elements' && phase !== 'links') shown = 0;
          if (now - shown < 100) return;
          shown = now;
          setMassProgress({ phase, done, total, ...(detail ? { detail } : {}) });
        },
      ));
      if (result === null) {
        setError(t('importJsonMapping.massUnavailable'));
        return;
      }
      const c = result.counts;
      if (dossierId === null) {
        // The referential's counts, for the home page
        const id = referential!.id ?? madeId!;
        const totals = await withReferentialBase(id, async (base) => {
          const { collections } = await base.stats();
          return { elements: collections[IMPORTED_ELEMENTS]?.docs ?? 0, links: collections[IMPORTED_LINKS]?.docs ?? 0 };
        });
        await setReferentialCounts(id, totals);
        // Its views (its page's graph and map) read its size again: one read during the import saw no links yet
        dossierMassChanged(lakeKey('', { kind: 'referential', id }));
        done = true;
        onImported?.();
      } else {
        // A dossier made on the home page for this import is no longer provisional:
        // its working graph is empty, its data is in the mass
        if (useUIStore.getState().provisionalDossierId === dossierId) useUIStore.getState().setProvisionalDossierId(null);
        dossierMassChanged(dossierId);
        // Shown in the DataLake (the working canvas does not draw the mass), framed on the new block
        useTabStore.getState().setDataLake(DOSSIER_LAKE);
        if (result.rect) useViewStore.getState().requestViewportChange(viewportFor(result.rect, window.innerWidth, window.innerHeight));
      }
      toast.success(t('importJsonMapping.massDone', { elements: c.elements.toLocaleString(), links: c.links.toLocaleString() }));
      if (result.mergeIncomplete) toast.warning(t('importJsonMapping.massMergeIncomplete'));
      const cappedOut = plans.reduce((n, p) => n + p.cappedOut, 0);
      if (cappedOut > 0) toast.warning(t('importJsonMapping.cappedOut', { count: cappedOut }));
      if (c.existing > 0) toast.info(t('importJsonMapping.massExisting', { count: c.existing }));
      if (c.retagged > 0) toast.info(t('importJsonMapping.massRetagged', { count: c.retagged }));
      if (c.replaced > 0) toast.info(t('importJsonMapping.massReplaced', { count: c.replaced }));
      if (c.skippedLinks > 0) toast.warning(t('importJsonMapping.linksSkipped', { count: c.skippedLinks }));
      if (c.unmatchedEnds > 0) toast.warning(t('importJsonMapping.linkEndsNotFound', { count: c.unmatchedEnds }));
      if (c.endConflicts > 0) toast.warning(t('importJsonMapping.massEndConflicts', { count: c.endConflicts }));
      if (c.pivotAmbiguous > 0) toast.warning(t('importJsonMapping.massPivotAmbiguous', { count: c.pivotAmbiguous }));
      if (c.endAmbiguous > 0) toast.warning(t('importJsonMapping.massEndAmbiguous', { count: c.endAmbiguous }));
      if (c.pivotNotFound > 0) toast.warning(t('importJsonMapping.massPivotNotFound', { count: c.pivotNotFound }));
      if (c.refsNotFound > 0) toast.warning(t('importJsonMapping.massRefsNotFound', { count: c.refsNotFound }));
      if (c.unreadDates > 0) toast.warning(t('importJsonMapping.datesKeptAsText', { count: c.unreadDates }));
      handleClose();
    } catch (e) {
      if (e instanceof MassCancelled) {
        // Nothing kept of a first load; batches written into a DataLake already there stay
        toast.info(t('importJsonMapping.massCancelled'));
        changed();
        return;
      }
      console.error('Mass import failed', e);
      // A load stopped before it fills the storage: its figures (nothing written); full otherwise
      setError((e as { code?: string })?.code === 'QUOTA'
        ? (e instanceof MassNoRoom ? storageErrorText(e) : t('importJsonMapping.massQuota'))
        : t('importJsonMapping.massFailed', { message: e instanceof Error ? e.message : String(e) }));
      // What was written before the error is in the mass: shown as it is
      changed();
    } finally {
      if (madeId !== null && !done) await dropReferential(madeId).catch((err) => console.warn('[ZN] Referential left', madeId, err));
      massAbortRef.current = null;
      setCreating(false);
      setMassProgress(null);
    }
  }, [t, included, importSource, massReplace, handleClose, referential, onImported, importTimeZone, streamed]);

  const handleImport = useCallback(async () => {
    const dossier = useDossierStore.getState().currentDossier;
    if ((!dossier && !referential) || totalImportCount === 0) return;
    // Settings of every checked table — the open one as being edited
    const all: Record<string, SourceConfig> = { ...configs, [activeKey]: snapshot() };
    const plans = sources
      .map((src) => sourceKey(src))
      .filter((key) => included.has(key))
      .map((key) => { const cfg = all[key] ?? autoConfigFor(key); return cfg ? planFor(key, cfg, massActive) : null; })
      // A table read again at the import counts even when no record of its sample passes the filter
      .filter((p): p is NonNullable<typeof p> => !!p && (p.rows !== undefined || p.raw.length > 0));
    if (plans.length === 0) return;
    // Tables folded into another one come after it: their records look up
    // the elements it created
    const mergeTargets = new Map(plans.map((p) => [p.key, mergeTargetOf(p.key, p.cfg, included)]));
    // Event and link tables last too: their elements may be those of another table
    const rank = (p: (typeof plans)[number]) => (mergeTargets.get(p.key) || p.cfg.events || p.cfg.links ? 1 : 0);
    plans.sort((a, b) => rank(a) - rank(b));
    if (massActive) {
      await importInMass(referential ? null : dossier!.id, plans);
      return;
    }
    if (!dossier) return;
    let skippedEvents = 0;
    // Rows missing one end: no link
    let skippedLinks = 0;
    // Rows naming the same element at both ends: events of it
    let selfEvents = 0;
    // Link ends naming an id no table has: an element named after it instead
    const unmatchedEnds = new Set<string>();
    // Values of a date column that are no date: kept as text, counted
    let unreadDates = 0;
    setCreating(true);
    try {
      const tagStore = useTagSetStore.getState();
      // Ensure a tag exists and return a base visual derived from it.
      const ensureVisual = async (name: string): Promise<ElementVisual> => {
        const base: ElementVisual = { color: '#ffffff', borderColor: '#e5e7eb', shape: 'rectangle', size: 'medium', icon: null, image: null };
        const tn = name.trim();
        if (!tn) return base;
        let ts = tagStore.getByName(tn);
        if (!ts) {
          ts = await tagStore.create({ name: tn, description: '', defaultVisual: { color: '#fcd34d', shape: 'circle', icon: null }, suggestedProperties: [], isBuiltIn: false });
        }
        const dv = ts.defaultVisual;
        if (dv.color) base.color = dv.color;
        if (dv.shape) base.shape = dv.shape;
        if (dv.icon) { base.icon = dv.icon; base.iconColor = dv.iconColor ?? null; }
        return base;
      };

      const now = new Date();
      const elements: Element[] = [];
      const links: Link[] = [];
      const assetDownloads: { elementId: string; urls: string[] }[] = [];
      // Pivots are shared across tables: one node per tag and value
      const pivotByKey = new Map<string, Element>();
      let pivotIdx = 0;
      const pivotLinked = new Set<string>();
      // Values are matched as written (two writings of one number are two
      // elements: Insights offers to merge them)
      const keyOf = (v: string) => v.trim();
      // Elements of the dossier a value may name: they take the events and
      // links instead of a copy. A stand-in collects what they receive; the
      // placement adds it to the element itself.
      const existingByKey = new Map<string, Element[]>();
      if (attachExisting) {
        for (const el of useDossierStore.getState().elements) {
          if (el.isGroup || el.isAnnotation) continue;
          const k = keyOf(el.label);
          if (!k) continue;
          const same = existingByKey.get(k);
          if (same) same.push(el); else existingByKey.set(k, [el]);
        }
        // Two elements of the dossier already linked: no second link between them
        for (const l of useDossierStore.getState().links) pivotLinked.add([l.fromId, l.toId].sort().join('|'));
      }
      const attached = new Map<string, Element>();
      // What the import adds to elements of the dossier besides events
      const addedTo = new Map<string, { properties: Property[]; notes: string }>();
      /** Fields of a link record put on one of its ends: each property once
       *  (same key and value), notes and sources not repeated */
      const putOn = (el: Element, p: { properties: Property[]; notes: string; source: string }) => {
        const standIn = attached.get(el.id) === el;
        let extra = standIn ? addedTo.get(el.id) : undefined;
        if (standIn && !extra) { extra = { properties: [], notes: '' }; addedTo.set(el.id, extra); }
        for (const pr of p.properties) {
          if (el.properties.some((x) => x.key === pr.key && sameValue(x.value, pr.value))) continue;
          el.properties.push(pr);
          extra?.properties.push(pr);
        }
        if (p.notes && !el.notes.includes(p.notes)) {
          el.notes = el.notes ? `${el.notes}\n\n${p.notes}` : p.notes;
          if (extra) extra.notes = extra.notes ? `${extra.notes}\n\n${p.notes}` : p.notes;
        }
        if (p.source && !standIn && !el.source.split(' | ').includes(p.source)) {
          el.source = el.source ? `${el.source} | ${p.source}` : p.source;
        }
      };
      /** The dossier's element of that label (with `identity`, the one also
       *  holding those properties, homonyms staying apart) */
      const existingFor = (key: string, identity?: Property[]): Element | undefined => {
        const el = identity
          ? existingByKey.get(key)?.find((e) => identity.every((p) => e.properties.some((x) => x.key === p.key && sameValue(x.value, p.value))))
          : existingByKey.get(key)?.[0];
        if (!el) return undefined;
        let standIn = attached.get(el.id);
        if (!standIn) {
          standIn = { ...el, tags: [...el.tags], properties: [...el.properties], events: [] };
          attached.set(el.id, standIn);
        }
        return standIn;
      };

      // 'date' fields whose NN/NN/YYYY dates were read day first by default
      const assumedDayMonth: string[] = [];
      const buildProps = (
        flat: Record<string, unknown>,
        fieldList: FieldInfo[],
        getMap: (k: string) => FieldMapping | undefined,
        columns: Map<string, DateColumn> = new Map(),
      ) => {
        const properties: Property[] = [];
        let source = '';
        const notesParts: { key: string; text: string }[] = [];
        let lat: number | null = null, lng: number | null = null;
        // The system of the lat/lng fields (absent: degrees)
        let crs: CoordCrs | undefined;
        for (const f of fieldList) {
          const m = getMap(f.key);
          if (!m || !m.enabled) continue;
          const raw = flat[f.key];
          if (ignoreEmpty && isBlank(raw)) continue;
          const propKey = m.propKey.trim() || lastSegment(f.key);
          const dateColumn = m.target === 'date' ? columns.get(f.key) : undefined;
          const coerced = coerceForTarget(raw, m.target, importTimeZone, dateColumn?.dayOrder);
          if (coerced === null) {
            // A date that cannot be read stays as written rather than lost
            if (m.target === 'date' && !isBlank(raw)) {
              properties.push({ key: propKey, value: valueToString(raw), type: 'text' });
              unreadDates++;
            }
            continue;
          }
          switch (m.target) {
            // An id named like a reference stays on the element too, as in mass
            case 'id': if (isReferenceName(f.key)) properties.push({ key: propKey, value: valueToString(raw).trim(), type: 'text' }); break;
            case 'ref': case 'polygon': case 'latlng': case 'asset': case 'pivot': break; // handled separately
            case 'source': source = source ? `${source} | ${coerced}` : String(coerced); break;
            case 'notes': notesParts.push({ key: propKey, text: String(coerced) }); break;
            case 'lat': lat = coerced as number; crs ??= m.crs; break;
            case 'lng': lng = coerced as number; crs ??= m.crs; break;
            case 'date': properties.push({ key: propKey, value: coerced as Date, type: dateColumn?.timed ? 'datetime' : 'date' }); break;
            case 'number': properties.push({ key: propKey, value: coerced, type: typeof coerced === 'number' ? 'number' : 'text' }); break;
            case 'country': properties.push({ key: propKey, value: coerced as string, type: 'country' }); break;
            case 'link': properties.push({ key: propKey, value: coerced as string, type: 'link' }); break;
            default: properties.push({ key: propKey, value: coerced as string, type: 'text' });
          }
        }
        // Several fields mapped to the notes: each paragraph names its field,
        // on every element alike (even when a record fills only one of them).
        const notesFields = fieldList.filter((f) => { const m = getMap(f.key); return m?.enabled && m.target === 'notes'; }).length;
        const notes = notesParts
          .map((p) => (notesFields > 1 ? `**${p.key}** : ${p.text}` : p.text))
          .join('\n\n');
        // Degrees, a projection converted; no place when out of range
        const place = lat !== null && lng !== null ? coordsToDegrees(lat, lng, crs) : null;
        return { properties, source, notes, lat: place?.lat ?? null, lng: place?.lng ?? null };
      };

      const mkElement = (partial: Partial<Element> & { label: string; visual: ElementVisual; position: { x: number; y: number } }): Element => ({
        id: crypto.randomUUID(), dossierId: dossier.id, label: partial.label, notes: partial.notes ?? '', tags: partial.tags ?? [],
        properties: partial.properties ?? [], confidence: null, source: partial.source ?? '', date: null, dateRange: null,
        position: partial.position, isPositionLocked: false, geo: partial.geo ?? null, events: [],
        visual: partial.visual, assetIds: [], parentGroupId: null, isGroup: false, isAnnotation: false, childIds: [],
        createdAt: now, updatedAt: now,
      });

      // Per table: id value → element, and the parent element of each record
      const idMaps = new Map<string, Map<string, string>>();
      const elementById = new Map<string, Element>();
      const built: { key: string; mapping: Record<string, FieldMapping>; scalar: FieldInfo[]; flats: Record<string, unknown>[]; parents: Element[] }[] = [];
      let originY = 0;

      for (const plan of plans) {
        const { cfg } = plan;
        // A reference into a table that is not imported keeps its value as a
        // property: no link can be made, the data must not be lost
        const mapping: Record<string, FieldMapping> = Object.fromEntries(Object.entries(cfg.mapping).map(([k, m]) => (
          m.target === 'ref' && m.refSource && !included.has(m.refSource)
            ? [k, { ...m, target: 'property' as const, propKey: lastSegment(k), refSource: undefined }]
            : [k, m]
        )));
        // Records as events: the element and date fields are read apart, and
        // what only makes sense for an element of its own (id, references,
        // media) is left out; pivots still create and link their elements
        const ev = cfg.events?.hostField && cfg.events.dateField ? cfg.events : undefined;
        const hostRef = ev ? cfg.mapping[ev.hostField] : undefined;
        const hostRefIds = hostRef?.enabled && hostRef.target === 'ref' && hostRef.refSource && hostRef.refSource !== plan.key
          ? idMaps.get(hostRef.refSource) : undefined;
        if (ev) {
          const own = [ev.hostField, ev.dateField, ev.timeField, ev.endField, ev.endTimeField];
          for (const [k, m] of Object.entries(mapping)) {
            if (own.includes(k) || ['id', 'ref', 'asset'].includes(m.target)) {
              mapping[k] = { ...m, enabled: false };
            }
          }
        }
        // Records as links: the ends and dates are read apart; a link has no
        // id, references, media nor place of its own
        const lk = !ev && cfg.links?.fromField && cfg.links.toField ? cfg.links : undefined;
        // A link end naming the ids of another table: the elements of that table
        const endIds = (field: string) => {
          const m = cfg.mapping[field];
          return m?.enabled && m.target === 'ref' && m.refSource && m.refSource !== plan.key && included.has(m.refSource)
            ? idMaps.get(m.refSource) : undefined;
        };
        const fromIds = lk ? endIds(lk.fromField) : undefined;
        const toIds = lk ? endIds(lk.toField) : undefined;
        if (lk) {
          const own = [lk.fromField, lk.toField, lk.dateField, lk.timeField, lk.endField, lk.endTimeField];
          for (const [k, m] of Object.entries(mapping)) {
            if (own.includes(k) || LINK_OFF_TARGETS.includes(m.target)) {
              mapping[k] = { ...m, enabled: false };
            }
          }
        }
        // Event and link tables: one element per distinct value, whether the
        // value is the record's element, a link end or a pivot (a phone number
        // calls and is called)
        const byRow = !!(ev || lk);
        // Fields telling apart the elements each end names (homonyms)
        const idFieldsOf = (end: 'from' | 'to') => (lk ? endIdentityFields(mapping, end).filter((k) => HOLDABLE_TARGETS.includes(mapping[k]!.target)) : []);
        const fromIdFields = idFieldsOf('from');
        const toIdFields = idFieldsOf('to');
        const byValue = new Map<string, Element>();
        const withTag = (el: Element, tag: string) => { if (tag && !el.tags.includes(tag)) el.tags.push(tag); return el; };
        const flats = plan.raw.map((r) => flattenRecord(r));
        const dateColumns = dateColumnsOf(flats, mapping);
        for (const [k, c] of dateColumns) if (c.assumed) assumedDayMonth.push(mapping[k].propKey.trim() || lastSegment(k));
        const { scalarFields: scalar, childArrayFields: childArrays } = fieldsOf(rawRecordsForSource(parsed, plan.src));
        const tn = cfg.tagName.trim();
        const parentVisual = await ensureVisual(tn);
        // The tag of each end of a link: its own when given, else the table's
        const endTags = { from: lk?.fromTag !== undefined ? lk.fromTag.trim() : tn, to: lk?.toTag !== undefined ? lk.toTag.trim() : tn };
        const endVisuals = { from: endTags.from === tn ? parentVisual : await ensureVisual(endTags.from), to: endTags.to === tn ? parentVisual : await ensureVisual(endTags.to) };

        // Resolve visuals for each enabled child-array field's tag.
        const enabledChildren = childArrays.filter((f) => cfg.childMappings[f.key]?.enabled && (cfg.childMappings[f.key]?.asEvents || cfg.childMappings[f.key]?.tag.trim()));
        const childVisuals: Record<string, ElementVisual> = {};
        for (const f of enabledChildren) childVisuals[f.key] = await ensureVisual(cfg.childMappings[f.key].tag);

        // Pivot fields: a shared value → one dedup'd node linking every record that has it.
        const pivotFields = scalar.filter((f) => mapping[f.key]?.enabled && mapping[f.key]?.target === 'pivot');
        const pivotTagOf = (key: string) => (mapping[key]?.propKey.trim() || lastSegment(key));
        const pivotVisuals: Record<string, ElementVisual> = {};
        for (const f of pivotFields) pivotVisuals[f.key] = await ensureVisual(pivotTagOf(f.key));

        const idField = scalar.find((f) => mapping[f.key]?.enabled && mapping[f.key]?.target === 'id')?.key;
        const polyFieldKey = scalar.find((f) => mapping[f.key]?.enabled && mapping[f.key]?.target === 'polygon')?.key;
        const polyOrder: CoordOrder = polyFieldKey ? (mapping[polyFieldKey]?.coordOrder ?? 'latlng') : 'latlng';
        const latlngFieldKey = scalar.find((f) => mapping[f.key]?.enabled && mapping[f.key]?.target === 'latlng')?.key;
        const assetFields = scalar.filter((f) => mapping[f.key]?.enabled && mapping[f.key]?.target === 'asset');
        const idToElement = new Map<string, string>();
        const parents: Element[] = [];
        const cols = Math.max(1, Math.ceil(Math.sqrt(flats.length)));
        // Folded into another table: id value → element of that table
        const mergeKey = mergeTargets.get(plan.key);
        const hostIds = mergeKey ? idMaps.get(mergeKey) : undefined;

        // Pivot nodes: a dedup'd node per shared value, linked to the record's
        // element, or to the element of the field it is attached to (a link
        // end, the event's element, another pivot). Returns the pivot nodes.
        const addPivots = (flat: Record<string, unknown>, parent: Element, anchors = new Map<string, Element>()): Element[] => {
          const nodes: { field: string; el: Element }[] = [];
          // Field → its element in this record (the first value of a list)
          const elementOf = new Map(anchors);
          for (const pf of pivotFields) {
            const tag = pivotTagOf(pf.key);
            const raw = flat[pf.key];
            const vals = Array.isArray(raw) ? raw : (isBlank(raw) ? [] : [raw]);
            for (const v of vals) {
              const val = valueToString(v).trim();
              if (!val) continue;
              const valKey = keyOf(val);
              const key = `${tag}\u0000${valKey}`;
              let pivot = (byRow ? byValue.get(valKey) : pivotByKey.get(key)) ?? existingFor(valKey);
              if (pivot) {
                withTag(pivot, tag);
                pivotByKey.set(key, pivot);
                if (byRow) byValue.set(valKey, pivot);
              }
              if (!pivot) {
                pivot = mkElement({
                  label: val,
                  tags: tag ? [tag] : [],
                  visual: { ...pivotVisuals[pf.key] },
                  position: { x: -360, y: (pivotIdx++) * 130 },
                });
                elements.push(pivot);
                pivotByKey.set(key, pivot);
                if (byRow) byValue.set(valKey, pivot);
              }
              nodes.push({ field: pf.key, el: pivot });
              if (!elementOf.has(pf.key)) elementOf.set(pf.key, pivot);
            }
          }
          const touched: Element[] = [];
          for (const { field, el } of nodes) {
            if (el.id !== parent.id && !touched.includes(el)) touched.push(el);
            const owner = mapping[field]?.pivotOwner;
            const to = (owner && owner !== field ? elementOf.get(owner) : undefined) ?? parent;
            if (el.id === to.id) continue;
            // One link per pair, in either direction, however many records
            // share it (A calls B, then B calls A: one link)
            const pair = [to.id, el.id].sort().join('|');
            if (pivotLinked.has(pair)) continue;
            pivotLinked.add(pair);
            links.push({
              id: crypto.randomUUID(), dossierId: dossier.id, fromId: to.id, toId: el.id,
              sourceHandle: null, targetHandle: null,
              label: '', notes: '', tags: [], properties: [],
              directed: false, direction: 'none', confidence: null, source: '', date: null, dateRange: null,
              visual: { color: '#9ca3af', style: 'dashed', thickness: 2 },
              curveOffset: { x: 0, y: 0 },
              createdAt: now, updatedAt: now,
            });
          }
          return touched;
        };

        // Linked children from array-of-objects fields, or events of the
        // record's element when the field is set to events
        const addChildren = (flat: Record<string, unknown>, parent: Element) => {
          let childIdx = 0;
          for (const f of enabledChildren) {
            const cm = cfg.childMappings[f.key];
            const arr = flat[f.key];
            if (!Array.isArray(arr)) continue;
            const subFields = childFieldsOf([flat], f.key);
            for (const item of arr) {
              if (item == null || typeof item !== 'object') continue;
              const childFlat = flattenRecord(item);
              if (cm.asEvents) {
                // Dated by its first field named like a date, else the first holding one
                const dateKey = Object.keys(childFlat).find((k) => guessTarget(k) === 'date' && recordDate(childFlat[k]))
                  ?? Object.keys(childFlat).find((k) => typeof childFlat[k] === 'string' && recordDate(childFlat[k]));
                if (!dateKey) { skippedEvents++; continue; }
                const others = subFields.filter((sf) => lastSegment(sf.key) !== dateKey && sf.key !== dateKey);
                const ep = buildProps(childFlat, others, (k) => ({ enabled: true, target: 'property', propKey: lastSegment(k) }));
                const event = buildEvent(childFlat, applyTemplate(cm.labelTemplate, childFlat) || lastSegment(f.key), { dateField: dateKey, timeZone: importTimeZone },
                  { properties: ep.properties.filter((pr) => pr.key !== dateKey), source: ep.source, notes: ep.notes, geo: null });
                if (event) parent.events.push(event); else skippedEvents++;
                continue;
              }
              const cp = buildProps(childFlat, subFields, (k) => ({ enabled: true, target: guessTarget(k) === 'date' ? 'date' : 'property', propKey: lastSegment(k) }));
              const child = mkElement({
                label: applyTemplate(cm.labelTemplate, childFlat) || t('importJsonMapping.noLabel'),
                tags: cm.tag.trim() ? [cm.tag.trim()] : [], properties: cp.properties, source: cp.source,
                visual: { ...childVisuals[f.key] },
                position: { x: parent.position.x + (childIdx % 3) * 175, y: parent.position.y + 160 + Math.floor(childIdx / 3) * 110 },
              });
              elements.push(child);
              links.push({
                id: crypto.randomUUID(), dossierId: dossier.id, fromId: parent.id, toId: child.id,
                sourceHandle: null, targetHandle: null,
                label: cm.linkLabel.trim(), notes: '', tags: [], properties: [],
                directed: true, direction: 'forward', confidence: null, source: '', date: null, dateRange: null,
                visual: { color: '#9ca3af', style: 'solid', thickness: 2 },
                curveOffset: { x: 0, y: 0 },
                createdAt: now, updatedAt: now,
              });
              childIdx++;
            }
          }
        };

        // End of a link: one element per distinct value (or the dossier's own)
        // `key`: the value and its identifying fields (endIdentityKey); `identity`:
        // the properties those fields make, to find the dossier's element
        const endOf = (val: string, key = keyOf(val), identity?: Property[], tag = tn, visual = parentVisual): Element => {
          const k = key;
          let el = byValue.get(k) ?? existingFor(keyOf(val), identity);
          if (el) { withTag(el, tag); byValue.set(k, el); return el; }
          const n = byValue.size;
          el = mkElement({
            label: val, tags: tag ? [tag] : [], visual: { ...visual },
            position: { x: (n % cols) * 380, y: originY + Math.floor(n / cols) * 320 },
          });
          elements.push(el);
          elementById.set(el.id, el);
          byValue.set(k, el);
          return el;
        };

        flats.forEach((flat, i) => {
          // A link record keeps on the link the fields its ends do not take
          const holderOf = (k: string) => mapping[k]?.holder ?? 'link';
          const { properties, source, notes, lat, lng } = buildProps(flat, scalar, (k) => (lk && holderOf(k) !== 'link' ? undefined : mapping[k]), dateColumns);
          let geo: GeoData | null = null;
          if (polyFieldKey) {
            const coords = toLngLatCoords(flat[polyFieldKey], polyOrder);
            if (coords.length >= 3) geo = { type: 'polygon', coordinates: coords, center: computePolygonCenter(coords) };
          }
          if (!geo && latlngFieldKey) {
            const p = parseLatLngPair(valueToString(flat[latlngFieldKey]));
            if (p) geo = { type: 'point', lat: p.lat, lng: p.lng };
          }
          if (!geo && lat != null && lng != null) geo = { type: 'point', lat, lng };
          // Event record: dated, on the element its element field names
          // (another table's element for a reference, else one per value)
          if (ev) {
            const hostVal = valueToString(flat[ev.hostField]).trim();
            const label = applyTemplate(cfg.labelTemplate, flat) || tn || hostVal;
            const event = hostVal ? buildEvent(flat, label, { ...ev, timeZone: ev.timeZone ?? importTimeZone }, { properties, source, notes, geo }) : null;
            if (!event) { skippedEvents++; return; }
            let eventHost = hostRefIds ? elementById.get(hostRefIds.get(idKey(flat[ev.hostField])) ?? '') : undefined;
            if (!eventHost) {
              const hostKey = keyOf(hostVal);
              eventHost = byValue.get(hostKey) ?? existingFor(hostKey);
              if (eventHost) { withTag(eventHost, tn); byValue.set(hostKey, eventHost); }
              if (!eventHost) {
                const n = byValue.size;
                eventHost = mkElement({
                  label: hostVal, tags: tn ? [tn] : [], visual: { ...parentVisual },
                  position: { x: (n % cols) * 380, y: originY + Math.floor(n / cols) * 320 },
                });
                elements.push(eventHost);
                elementById.set(eventHost.id, eventHost);
                byValue.set(hostKey, eventHost);
              }
            }
            eventHost.events.push(event);
            // The event also goes on the pivots (a call shows on both numbers)
            for (const pivot of addPivots(flat, eventHost, new Map([[ev.hostField, eventHost]]))) {
              if (ev.alsoOnPivots !== false) pivot.events.push({ ...event, id: crypto.randomUUID() });
            }
            addChildren(flat, eventHost);
            return;
          }
          // Link record: from one end to the other, dated, carrying the fields
          if (lk) {
            const fromVal = valueToString(flat[lk.fromField]).trim();
            const toVal = valueToString(flat[lk.toField]).trim();
            if (!fromVal || !toVal) { skippedLinks++; return; }
            // An id of another table: its element; not found, one named after the value
            const refEnd = (ids: Map<string, string> | undefined, field: string) => {
              if (!ids) return undefined;
              const el = elementById.get(ids.get(idKey(flat[field])) ?? '');
              if (!el) unmatchedEnds.add(`${plan.key}|${idKey(flat[field])}`);
              return el;
            };
            const fromRef = refEnd(fromIds, lk.fromField);
            const toRef = refEnd(toIds, lk.toField);
            const fromKey = endIdentityKey(fromVal, flat, fromIdFields);
            const toKey = endIdentityKey(toVal, flat, toIdFields);
            const identityOf = (fields: string[]) => (fields.length === 0 ? undefined
              : buildProps(flat, scalar, (k) => (fields.includes(k) ? mapping[k] : undefined), dateColumns).properties);
            const fromEnd = () => endOf(fromVal, fromKey, identityOf(fromIdFields), endTags.from, endVisuals.from);
            const toEnd = () => endOf(toVal, toKey, identityOf(toIdFields), endTags.to, endVisuals.to);
            // The same element at both ends (a transfer to oneself): no link
            // can be drawn, the row becomes an event of that element
            if (fromRef && toRef ? fromRef === toRef : !fromRef && !toRef && fromKey === toKey) {
              const self = fromRef ?? fromEnd();
              const label = applyTemplate(cfg.labelTemplate, flat) || tn || fromVal;
              const event = lk.dateField
                ? buildEvent(flat, label, { dateField: lk.dateField, timeField: lk.timeField, endField: lk.endField, endTimeField: lk.endTimeField, timeZone: lk.timeZone ?? importTimeZone }, { properties, source, notes, geo: null })
                : null;
              if (!event) { skippedEvents++; return; }
              self.events.push(event);
              selfEvents++;
              putOn(self, buildProps(flat, scalar, (k) => (holderOf(k) === 'from' || holderOf(k) === 'to' ? mapping[k] : undefined), dateColumns));
              addPivots(flat, self, new Map([[lk.fromField, self], [lk.toField, self]]));
              addChildren(flat, self);
              return;
            }
            const fromEl = fromRef ?? fromEnd();
            const toEl = toRef ?? toEnd();
            const { range, unread } = linkDates(flat, lk.timeZone || !importTimeZone ? lk : { ...lk, timeZone: importTimeZone });
            if (unread && lk.dateField) {
              properties.push({ key: lastSegment(lk.dateField), value: valueToString(flat[lk.dateField]), type: 'text' });
              unreadDates++;
            }
            links.push({
              id: crypto.randomUUID(), dossierId: dossier.id, fromId: fromEl.id, toId: toEl.id,
              sourceHandle: null, targetHandle: null,
              label: applyTemplate(cfg.labelTemplate, flat) || tn, notes, tags: [], properties,
              directed: true, direction: 'forward', confidence: null, source, date: null, dateRange: range,
              visual: { color: '#6b7280', style: 'solid', thickness: 2 },
              curveOffset: { x: 0, y: 0 },
              createdAt: now, updatedAt: now,
            });
            putOn(fromEl, buildProps(flat, scalar, (k) => (holderOf(k) === 'from' ? mapping[k] : undefined), dateColumns));
            putOn(toEl, buildProps(flat, scalar, (k) => (holderOf(k) === 'to' ? mapping[k] : undefined), dateColumns));
            addPivots(flat, fromEl, new Map([[lk.fromField, fromEl], [lk.toField, toEl]]));
            addChildren(flat, fromEl);
            return;
          }
          // Folded record: its fields go to the element it refers to, which
          // also takes its sub-elements, pivots and links below. Without a
          // match it stays an element of its own, so nothing is lost.
          const host = hostIds && cfg.mergeField
            ? elementById.get(hostIds.get(idKey(flat[cfg.mergeField])) ?? '')
            : undefined;
          let parent: Element;
          if (host) {
            host.properties.push(...properties);
            if (source) host.source = host.source ? `${host.source} | ${source}` : source;
            if (notes) host.notes = host.notes ? `${host.notes}\n\n${notes}` : notes;
            if (geo && !host.geo) host.geo = geo;
            parent = host;
          } else {
            parent = mkElement({
              label: applyTemplate(cfg.labelTemplate, flat) || t('importJsonMapping.noLabel'),
              tags: tn ? [tn] : [], properties, source, notes, geo,
              visual: { ...parentVisual },
              position: { x: (i % cols) * 380, y: originY + Math.floor(i / cols) * 320 },
            });
            elements.push(parent);
            elementById.set(parent.id, parent);
          }
          parents.push(parent);
          if (idField) {
            const idv = idKey(flat[idField]);
            if (idv && !idToElement.has(idv)) idToElement.set(idv, parent.id);
          }
          // Collect media URLs to download + attach after the element is created.
          if (assetFields.length > 0) {
            const urls: string[] = [];
            for (const af of assetFields) {
              const raw = flat[af.key];
              const vals = Array.isArray(raw) ? raw : (isBlank(raw) ? [] : [raw]);
              for (const v of vals) { const s = valueToString(v).trim(); if (isUrl(s)) urls.push(s); }
            }
            if (urls.length) assetDownloads.push({ elementId: parent.id, urls });
          }

        });

        idMaps.set(plan.key, idToElement);
        built.push({ key: plan.key, mapping, scalar, flats, parents });
        // Next table below this one, before the layout rearranges everything
        originY += (Math.ceil(flats.length / cols) + 1) * 320;
      }

      // Second pass: resolve reference fields (ids of records of the same or
      // another table) into DIRECTED links. Reciprocal references (A→B and
      // B→A) collapse into a single bidirectional link.
      const edgeSet = new Set<string>();
      const edges: { from: string; to: string; label: string }[] = [];
      for (const b of built) {
        const refFields = b.scalar.filter((f) => b.mapping[f.key]?.enabled && b.mapping[f.key]?.target === 'ref');
        if (refFields.length === 0) continue;
        b.flats.forEach((flat, i) => {
          const fromId = b.parents[i].id;
          for (const rf of refFields) {
            const targetIds = idMaps.get(b.mapping[rf.key]?.refSource || b.key);
            if (!targetIds) continue;
            const raw = flat[rf.key];
            const refVals = Array.isArray(raw) ? raw : (isBlank(raw) ? [] : [raw]);
            const label = (b.mapping[rf.key]?.propKey ?? '').trim();
            for (const rv of refVals) {
              const targetId = targetIds.get(idKey(rv));
              if (!targetId || targetId === fromId) continue;
              const key = `${fromId}|${targetId}`;
              if (edgeSet.has(key)) continue;
              edgeSet.add(key);
              edges.push({ from: fromId, to: targetId, label });
            }
          }
        });
      }
      const donePairs = new Set<string>();
      for (const e of edges) {
        const pair = [e.from, e.to].sort().join('|');
        if (donePairs.has(pair)) continue; // emit one link per unordered pair
        donePairs.add(pair);
        const bidi = edgeSet.has(`${e.to}|${e.from}`);
        links.push({
          id: crypto.randomUUID(), dossierId: dossier.id, fromId: e.from, toId: e.to,
          sourceHandle: null, targetHandle: null,
          label: e.label, notes: '', tags: [], properties: [],
          directed: true, direction: bidi ? 'both' : 'forward', confidence: null, source: '', date: null, dateRange: null,
          visual: { color: '#6b7280', style: 'solid', thickness: 2 },
          curveOffset: { x: 0, y: 0 },
          createdAt: now, updatedAt: now,
        });
      }

      // Lay the subgraph out properly (force/hierarchy/… respecting the links)
      // instead of the naive build-order grid. Skipped for very large imports
      // (force layout would freeze) — the build-order grid is kept.
      if (elements.length > 1 && elements.length <= LAYOUT_CAP) {
        // One ring of that many elements cannot be seen whole: grid instead
        const applied = layout === 'circular' && elements.length > CIRCULAR_MAX_ELEMENTS ? 'grid' : layout;
        // Links to elements of the dossier do not move them: laid out among the new ones only
        const created = new Set(elements.map((el) => el.id));
        const { positions } = layoutService.applyLayout(applied, elements, links.filter((l) => created.has(l.fromId) && created.has(l.toId)));
        for (const el of elements) {
          const p = positions.get(el.id);
          if (p) el.position = p;
        }
      }

      // The import's source on what has none of its own (a source column wins)
      const src = importSource.trim();
      if (src) {
        for (const el of elements) {
          if (!el.source) el.source = src;
          for (const ev of el.events) if (!ev.source) ev.source = src;
        }
        for (const l of links) if (!l.source) l.source = src;
        for (const standIn of attached.values()) for (const ev of standIn.events) if (!ev.source) ev.source = src;
      }

      // Hand the built elements/links to placement mode: the user clicks on the
      // canvas to position the block (same UX as file import). Positions are
      // relative to the bounding box and shifted to the click point.
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const el of elements) {
        const { x, y } = el.position;
        if (x < minX) minX = x; if (y < minY) minY = y;
        if (x > maxX) maxX = x; if (y > maxY) maxY = y;
      }
      // Everything went to elements of the dossier: nothing to place, a point
      if (elements.length === 0) { minX = minY = maxX = maxY = 0; }
      useUIStore.getState().enterImportPlacementMode({
        boundingBox: { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY, elementCount: elements.length },
        prebuilt: {
          elements, links, assets: assetDownloads,
          attached: [...attached.values()]
            .filter((el) => el.events.length > 0 || addedTo.has(el.id))
            .map((el) => ({ elementId: el.id, events: el.events, properties: addedTo.get(el.id)?.properties, notes: addedTo.get(el.id)?.notes })),
        },
        dossierId: dossier.id,
        sourceFile: sourceFileRef.current ?? undefined,
      });
      const cappedOut = plans.reduce((n, p) => n + p.cappedOut, 0);
      if (cappedOut > 0) toast.warning(t('importJsonMapping.cappedOut', { count: cappedOut }));
      if (skippedEvents > 0) toast.warning(t('importJsonMapping.eventsSkipped', { count: skippedEvents }));
      if (skippedLinks > 0) toast.warning(t('importJsonMapping.linksSkipped', { count: skippedLinks }));
      if (selfEvents > 0) toast.info(t('importJsonMapping.selfLinksAsEvents', { count: selfEvents }));
      if (unmatchedEnds.size > 0) toast.warning(t('importJsonMapping.linkEndsNotFound', { count: unmatchedEnds.size }));
      if (unreadDates > 0) toast.warning(t('importJsonMapping.datesKeptAsText', { count: unreadDates }));
      const dayMonth = dayMonthWarning(assumedDayMonth);
      if (dayMonth) toast.warning(dayMonth);
      handleClose();
    } catch (e) {
      console.error('JSON mapping import failed', e);
      setError(String(e));
      setCreating(false);
    }
    // snapshot() reads the edited state listed here
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalImportCount, activeKey, configs, sources, included, autoConfigFor, planFor, parsed, ignoreEmpty, layout, t, handleClose,
    fieldSig, mapping, childMappings, labelTemplate, tagName, filters, filterMode, maxImport, mergeField, eventMapping, linkMapping, importSource,
    attachExisting, massActive, importInMass, referential, importTimeZone]);

  const titleId = useId();
  // A mass import writing cannot be left halfway from the form: it closes once done
  const massWriting = massProgress !== null;
  /** Share of the current phase done (the bar, and the pace of the time left) */
  const massFraction = massProgress === null
    ? 0
    : Math.min(1, massProgress.detail && massProgress.phase === 'finishing'
      ? (massProgress.detail.total > 0 ? massProgress.detail.done / massProgress.detail.total : 0)
      : massProgress.total > 0 ? massProgress.done / massProgress.total : 0);
  const closeIfIdle = useCallback(() => { if (!massWriting) handleClose(); }, [massWriting, handleClose]);

  if (!isOpen) return null;

  // Every checked table needs a label template (the open one as edited)
  const labelsOk = [...included].every((key) => {
    const cfg = key === activeKey ? { labelTemplate, events: eventMapping, links: linkMapping } : configs[key];
    // An event takes the tag or the element's name when its template is empty
    if (cfg?.events) return !!cfg.events.hostField && !!cfg.events.dateField;
    // A link takes the tag, or no label
    if (cfg?.links) return !!cfg.links.fromField && !!cfg.links.toField && cfg.links.fromField !== cfg.links.toField;
    return (cfg?.labelTemplate ?? '{}').trim().length > 0;
  });
  // In mass: a base to write into, and no table of events
  const massBlocked = massActive && (massAvailable !== true || (massIssues?.events.length ?? 0) > 0);
  const canImport = totalImportCount > 0 && labelsOk && !creating && !massBlocked;
  // The engine's step while it finishes: the last batch written, its indexes, the batches merged, the merged indexes
  const finishText = (d: MassFinishDetail) => {
    const n = { done: d.done.toLocaleString(), total: d.total.toLocaleString() };
    switch (d.step) {
      case 'write': return t('importJsonMapping.massFinishWrite');
      case 'index': return t('importJsonMapping.massFinishIndex', { done: d.done + 1, total: d.total });
      case 'check': return t('importJsonMapping.massFinishCheck', n);
      case 'merge': return t('importJsonMapping.massFinishMerge', n);
      case 'mergeIndex': return t('importJsonMapping.massFinishMergeIndex', { done: d.done + 1, total: d.total });
      default: return t('importJsonMapping.massFinishing');
    }
  };
  // A batch completing a segment while the file is read: written with its indexes
  const batchText = (d: MassFinishDetail) =>
    d.step === 'index' ? t('importJsonMapping.massBatchIndex', { done: d.done + 1, total: d.total }) : t('importJsonMapping.massBatchWrite');
  const massProgressText = massProgress === null
    ? null
    : massCancelled
      // Cancel asked: the batch being written ends, what was written is removed, then the window closes
      ? t('importJsonMapping.massCancelling')
    : massProgress.phase === 'index'
      ? t('importJsonMapping.massIndexing')
      : massProgress.phase === 'finishing' && massProgress.detail
      ? finishText(massProgress.detail)
      : massProgress.detail
      ? `${t('importJsonMapping.massProgress', { done: massProgress.done.toLocaleString(), total: massProgress.total.toLocaleString() })} · ${batchText(massProgress.detail)}`
      : massProgress.phase === 'finishing' || massProgress.phase === 'done'
      ? t('importJsonMapping.massFinishing')
      : t('importJsonMapping.massProgress', { done: massProgress.done.toLocaleString(), total: massProgress.total.toLocaleString() });

  return (
    <>
    <DialogFrame
        onClose={closeIfIdle}
        layer="z-[1100]"
        backdrop="bg-black/40"
        closeOnBackdrop={false}
        labelledBy={titleId}
        testId="json-mapping-modal"
        className={`bg-bg-primary border border-border-default sketchy-border-soft modal-shadow w-[92vw] ${showAttach ? 'max-w-5xl' : 'max-w-4xl'} max-h-[88vh] flex flex-col`}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-default">
          <div className="flex items-center gap-2">
            <FileJson size={16} className="text-text-secondary" />
            <h2 id={titleId} className="text-sm font-semibold text-text-primary">{t('importJsonMapping.title')}</h2>
          </div>
          <button onClick={closeIfIdle} disabled={massWriting} aria-label={t('common:actions.close')} className="p-1 hover:bg-bg-tertiary rounded transition-colors disabled:opacity-50">
            <X size={18} className="text-text-secondary" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto flex-1 space-y-4">
          {/* JSON input */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-text-secondary">{t('importJsonMapping.pasteLabel')}</label>
              <button
                onClick={() => fileInputRef.current?.click()}
                className="text-xs text-text-secondary hover:text-accent"
              >
                {t('importJsonMapping.orFile')}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.geojson,.ndjson,.jsonl,application/json,.txt,.csv,text/csv,.tsv,.xlsx,.xlsm,.ods,.parquet"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ''; }}
                className="hidden"
              />
            </div>
            {(loadedInfo || (rawHidden && parsed != null)) && (
              <div className="flex items-center gap-3 px-2 py-1.5 text-xs bg-bg-secondary border border-border-default rounded" data-testid="json-mapping-raw-folded">
                <span className="flex-1 text-text-secondary truncate">
                  <FileJson size={12} className="inline mr-1 text-text-tertiary" />
                  {loadedInfo ?? `${contentFile ?? t('importJsonMapping.pastedText')} — ${formatBytes(text.length, i18n.language)}`}
                </span>
                {reading && (
                  <span className="flex items-center gap-1 text-text-tertiary shrink-0" role="status" data-testid="json-mapping-reading">
                    <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                    {t('importJsonMapping.reading')}
                  </span>
                )}
                {!loadedInfo && (
                  <button onClick={() => setRawHidden(false)} data-testid="json-mapping-raw-show" className="text-text-tertiary hover:text-text-secondary shrink-0">{t('importJsonMapping.showRaw')}</button>
                )}
                <button onClick={() => { setText(''); setParsed(null); setLoadedInfo(null); setRawHidden(false); setContentFile(undefined); setFromCsv(false); rawRef.current = ''; bigFileRef.current = null; setStreamed(NO_STREAMS); }} className="text-text-tertiary hover:text-text-secondary shrink-0">{t('importJsonMapping.clear')}</button>
              </div>
            )}
            {fromCsv && (text.trim() !== '' || loadedInfo) && (
              <div className="flex items-center gap-2">
                <label htmlFor={`${titleId}-delim`} className="text-xs font-medium text-text-secondary">{t('importJsonMapping.delimiter')}</label>
                <select
                  id={`${titleId}-delim`}
                  value={delimChoice}
                  data-testid="json-mapping-delimiter"
                  onChange={(e) => changeDelimiter(e.target.value as typeof delimChoice, customDelim)}
                  className="px-2 py-1 text-xs rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent"
                >
                  <option value="auto">{t('importJsonMapping.delimiterAuto', { detected: delimLabel(detectedDelim) })}</option>
                  {CSV_DELIMITERS.map((d) => <option key={d} value={d}>{delimLabel(d)}</option>)}
                  <option value="custom">{t('importJsonMapping.delimiterOther')}</option>
                </select>
                {delimChoice === 'custom' && (
                  <input
                    value={customDelim}
                    maxLength={1}
                    autoFocus
                    aria-label={t('importJsonMapping.delimiterOther')}
                    data-testid="json-mapping-delimiter-custom"
                    // A quote or a line break cannot split fields: they frame cells and rows
                    onChange={(e) => changeDelimiter('custom', e.target.value.replace(/["\r\n]/g, ''))}
                    className="w-10 px-2 py-1 text-xs font-mono text-center rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent"
                  />
                )}
              </div>
            )}
            {!loadedInfo && (
              <textarea
                value={text}
                onChange={(e) => { setText(e.target.value); parse(e.target.value, contentFile, delimiterOf(delimChoice, customDelim)); }}
                onPaste={() => setRawHidden(true)}
                placeholder={t('importJsonMapping.pastePlaceholder')}
                spellCheck={false}
                className={`${rawHidden && parsed != null ? 'hidden' : ''} w-full h-28 px-2 py-1.5 text-xs font-mono bg-bg-secondary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary resize-y`}
              />
            )}
          </div>

          {error && (
            <div className="flex items-center gap-2 p-2 rounded bg-error/10 border border-error/30">
              <AlertCircle size={14} className="text-error shrink-0" />
              <span className="text-xs text-error">{error}</span>
            </div>
          )}

          {records.length > 0 && (
            <>
              {/* Templates (save / load / manage) */}
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-xs font-medium text-text-secondary">{t('importJsonMapping.template')}</label>
                <select
                  value={selectedTemplateId}
                  data-testid="json-mapping-template"
                  onChange={(e) => {
                    const tpl = templates.find((x) => x.id === e.target.value);
                    setSelectedTemplateId(e.target.value);
                    if (tpl) applyConfig(tpl.config);
                  }}
                  className="px-2 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                >
                  <option value="">{templates.length ? t('importJsonMapping.loadTemplate') : t('importJsonMapping.noTemplates')}</option>
                  {templates.map((tpl) => <option key={tpl.id} value={tpl.id}>{tpl.name}</option>)}
                </select>
                {savingName === null ? (
                  <button
                    onClick={() => (templates.some((x) => x.id === selectedTemplateId) ? handleSaveTemplate(null) : setSavingName(''))}
                    data-testid="json-mapping-save-template"
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded border border-border-default"
                  >
                    {templateSaved ? <Check size={12} className="text-success" /> : <Save size={12} />} {t('importJsonMapping.saveTemplate')}
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <input
                      type="text" value={savingName} autoFocus
                      data-testid="json-mapping-template-name"
                      onChange={(e) => setSavingName(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') handleSaveTemplate(savingName); if (e.key === 'Escape') setSavingName(null); }}
                      placeholder={t('importJsonMapping.templateName')}
                      className="px-2 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                    />
                    <button onClick={() => handleSaveTemplate(savingName)} disabled={!savingName.trim()} className="p-1 text-success hover:bg-bg-tertiary rounded disabled:opacity-40"><Check size={14} /></button>
                    <button onClick={() => setSavingName(null)} className="p-1 text-text-tertiary hover:bg-bg-tertiary rounded"><X size={14} /></button>
                  </span>
                )}
                <button onClick={() => setManagerOpen(true)} className="inline-flex items-center gap-1 px-2 py-1 text-xs text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded border border-border-default">
                  <FolderOpen size={12} /> {t('importJsonMapping.manage')}
                </button>
              </div>

              {/* One zone for the hours of the file's dates (a date without hour is a day, whatever the zone) */}
              {readsDates && (
                <div className="flex items-center gap-2">
                  <label className="text-xs font-medium text-text-secondary">{t('importJsonMapping.timeZone')}</label>
                  <span data-testid="json-mapping-timezone" className="inline-flex"><TimeZoneButton value={importTimeZone} onChange={setImportTimeZone} /></span>
                </div>
              )}

              {/* Suggestion banner */}
              {suggestion && (
                <div className="flex items-center gap-2 p-2 rounded bg-accent/10 border border-accent/30">
                  <span className="text-xs text-text-primary flex-1">{t('importJsonMapping.suggestion', { name: suggestion.name })}</span>
                  <button onClick={() => { applyConfig(suggestion.config); setSelectedTemplateId(suggestion.id); }} className="px-2 py-1 text-xs bg-accent text-white rounded hover:bg-accent-hover">{t('importJsonMapping.apply')}</button>
                  <button onClick={() => setSuggestionDismissed(true)} className="px-2 py-1 text-xs text-text-secondary hover:bg-bg-tertiary rounded">{t('importJsonMapping.dismiss')}</button>
                </div>
              )}

              {/* Tables: tick the ones to import, click one to set its mapping */}
              {sources.length > 1 && (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-text-secondary">{t('importJsonMapping.tables')}</label>
                  <div className="flex flex-wrap gap-1.5" data-testid="json-mapping-tables">
                    {sources.map((src) => {
                      const key = sourceKey(src);
                      const active = key === activeKey;
                      const on = included.has(key);
                      return (
                        <div
                          key={key}
                          className={`flex items-center gap-1.5 pl-2 pr-1 py-0.5 text-xs rounded border ${active ? 'border-accent bg-accent/10' : 'border-border-default bg-bg-primary'}`}
                        >
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={() => toggleIncluded(key)}
                            aria-label={t('importJsonMapping.includeTable', { name: sourceName(src, wholeObject) })}
                            className="rounded border-border-default"
                          />
                          <button
                            onClick={() => selectSource(key)}
                            className={`px-1 ${active ? 'text-text-primary font-medium' : 'text-text-secondary hover:text-text-primary'}`}
                          >
                            {sourceName(src, wholeObject)}
                            <span className="text-text-tertiary"> — {streamed.get(key)?.counted && !filters.some(condActive) ? t('importJsonMapping.counting') : on ? (includedCounts.get(key) ?? 0) : (streamed.get(key)?.count ?? src.length)}</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  {!included.has(activeKey) && (
                    <p className="text-[10px] text-text-tertiary">{t('importJsonMapping.tableNotIncluded')}</p>
                  )}
                  {diagramTables.length >= 2 && (
                    <JsonTablesDiagram
                      tables={diagramTables}
                      activeKey={activeKey}
                      onOpen={selectSource}
                      onSetRef={setTableRef}
                    />
                  )}
                </div>
              )}

              {/* Each record: an element, an event of an element, or a link between two */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <label className="flex items-center gap-2">
                  <span className="text-xs font-medium text-text-secondary">{t('importJsonMapping.recordAs')}</span>
                  <select
                    id={recordAsId}
                    value={eventMapping ? 'event' : linkMapping ? 'link' : 'element'}
                    onChange={(e) => setRecordAs(e.target.value as 'element' | 'event' | 'link')}
                    data-testid="json-mapping-record-as"
                    className={modeSelectCls}
                  >
                    <option value="element">{t('importJsonMapping.recordAsElement')}</option>
                    <option value="event" disabled={massActive}>{t('importJsonMapping.recordAsEvent')}</option>
                    <option value="link">{t('importJsonMapping.recordAsLink')}</option>
                  </select>
                </label>
                {eventMapping && (
                  <>
                    {fieldSelect(eventMapping, setEventMapping, 'hostField', 'json-mapping-hostField', 'eventHost', false)}
                    {datePair(<>
                      {fieldSelect(eventMapping, setEventMapping, 'dateField', 'json-mapping-dateField', 'eventDate', false)}
                      {fieldSelect(eventMapping, setEventMapping, 'timeField', 'json-mapping-timeField', 'fieldTime', true, true)}
                      <TimeZoneButton keepSystem={importTimeZone !== undefined} value={eventMapping.timeZone} onChange={(timeZone) => setEventMapping({ ...eventMapping, timeZone })} />
                    </>)}
                    {datePair(<>
                      {fieldSelect(eventMapping, setEventMapping, 'endField', 'json-mapping-endField', 'eventEnd', true)}
                      {eventMapping.endField && fieldSelect(eventMapping, setEventMapping, 'endTimeField', 'json-mapping-endTimeField', 'fieldEndTime', true, true)}
                    </>)}
                  </>
                )}
                {linkMapping && (
                  <>
                    {fieldSelect(linkMapping, setLinkEnds, 'fromField', 'json-mapping-link-fromField', 'linkFrom', false)}
                    {fieldSelect(linkMapping, setLinkEnds, 'toField', 'json-mapping-link-toField', 'linkTo', false)}
                    {datePair(<>
                      {fieldSelect(linkMapping, setLinkMapping, 'dateField', 'json-mapping-link-dateField', 'eventDate', true)}
                      {linkMapping.dateField && fieldSelect(linkMapping, setLinkMapping, 'timeField', 'json-mapping-link-timeField', 'fieldTime', true, true)}
                      {linkMapping.dateField && <span data-testid="json-mapping-link-timezone" className="inline-flex"><TimeZoneButton keepSystem={importTimeZone !== undefined} value={linkMapping.timeZone} onChange={(timeZone) => setLinkMapping({ ...linkMapping, timeZone })} /></span>}
                    </>)}
                    {linkMapping.dateField && datePair(<>
                      {fieldSelect(linkMapping, setLinkMapping, 'endField', 'json-mapping-link-endField', 'eventEnd', true)}
                      {linkMapping.endField && fieldSelect(linkMapping, setLinkMapping, 'endTimeField', 'json-mapping-link-endTimeField', 'fieldEndTime', true, true)}
                    </>)}
                  </>
                )}
              </div>
              {homonymEnds.length > 0 && (
                <p className="text-[10px] text-warning -mt-1" data-testid="json-mapping-link-homonyms">
                  {t('importJsonMapping.linkHomonyms', { ends: homonymEnds.map((e) => t(e === 'from' ? 'importJsonMapping.linkFrom' : 'importJsonMapping.linkTo')).join(', ') })}
                </p>
              )}
              {eventMapping && (
                <>
                  <label className="flex items-center gap-1.5 text-xs text-text-secondary -mt-1">
                    <input
                      type="checkbox"
                      checked={eventMapping.alsoOnPivots !== false}
                      onChange={(e) => setEventMapping({ ...eventMapping, alsoOnPivots: e.target.checked })}
                      data-testid="json-mapping-event-on-pivots"
                      className="rounded border-border-default"
                    />
                    {t('importJsonMapping.eventOnPivots')}
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-text-secondary -mt-1">
                    <input
                      type="checkbox"
                      checked={eventMapping.midnightIsDayBefore === true}
                      onChange={(e) => setEventMapping({ ...eventMapping, midnightIsDayBefore: e.target.checked || undefined })}
                      data-testid="json-mapping-midnight-day-before"
                      className="rounded border-border-default"
                    />
                    {t('importJsonMapping.midnightIsDayBefore')}
                  </label>
                </>
              )}

              {/* Label template */}
              <div className="space-y-1">
                <label className="text-xs font-medium text-text-secondary">{t(eventMapping ? 'importJsonMapping.eventLabelTemplate' : linkMapping ? 'importJsonMapping.linkLabelTemplate' : 'importJsonMapping.labelTemplate')}</label>
                <input
                  type="text"
                  value={labelTemplate}
                  onChange={(e) => setLabelTemplate(e.target.value)}
                  placeholder="{first_name} {last_name}"
                  className="w-full px-2 py-1.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary font-mono"
                />
                <p className="text-[10px] text-text-tertiary">{t('importJsonMapping.labelTemplateHint')}</p>
              </div>

              {/* Tag + options */}
              <div className="flex flex-wrap items-center gap-3">
                {linkMapping ? (
                  // Links: a tag for the elements of each end
                  (['from', 'to'] as const).map((end) => {
                    const key = end === 'from' ? 'fromTag' : 'toTag';
                    const label = t(end === 'from' ? 'importJsonMapping.linkFromTag' : 'importJsonMapping.linkToTag');
                    return (
                      <div key={end} className="flex items-center gap-2">
                        <label className="text-xs font-medium text-text-secondary">{label}</label>
                        <TagCombobox
                          value={linkMapping[key] ?? tagName}
                          onChange={(value) => setLinkMapping({ ...linkMapping, [key]: value })}
                          aria-label={label}
                          className="px-2 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                        />
                      </div>
                    );
                  })
                ) : (
                <div className="flex items-center gap-2">
                  <label className="text-xs font-medium text-text-secondary">{t('importJsonMapping.tag')}</label>
                  <TagCombobox
                    value={tagName}
                    onChange={setTagName}
                    placeholder={t('importJsonMapping.tagPlaceholder')}
                    aria-label={t('importJsonMapping.tag')}
                    className="px-2 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                  />
                </div>
                )}
                <div className="flex items-center gap-2">
                  <label htmlFor={importSourceId} className="text-xs font-medium text-text-secondary">{t('importJsonMapping.importSource')}</label>
                  <input
                    id={importSourceId}
                    type="text"
                    value={importSource}
                    onChange={(e) => setImportSource(e.target.value)}
                    placeholder={t('importJsonMapping.importSourcePlaceholder')}
                    data-testid="json-mapping-source"
                    className="w-48 px-2 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                  />
                </div>
                {mergeCandidates.length > 0 && !eventMapping && !linkMapping && (
                  <div className="flex items-center gap-2">
                    <label htmlFor={mergeSelectId} className="text-xs font-medium text-text-secondary">{t('importJsonMapping.mergeInto')}</label>
                    <select
                      id={mergeSelectId}
                      value={mergeCandidates.some((c) => c.field === mergeField) ? mergeField : ''}
                      onChange={(e) => setMergeField(e.target.value || undefined)}
                      disabled={massActive}
                      data-testid="json-mapping-merge"
                      className="px-2 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                    >
                      <option value="">{t('importJsonMapping.mergeNone')}</option>
                      {mergeCandidates.map((c) => (
                        <option key={c.field} value={c.field}>{c.table} ({c.field})</option>
                      ))}
                    </select>
                  </div>
                )}
                <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                  <input type="checkbox" checked={ignoreEmpty} onChange={(e) => setIgnoreEmpty(e.target.checked)} className="rounded border-border-default" />
                  {t('importJsonMapping.ignoreEmpty')}
                </label>
                <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                  <input type="checkbox" checked={attachExisting} onChange={(e) => setAttachExisting(e.target.checked)} disabled={massActive} data-testid="json-mapping-attach-existing" className="rounded border-border-default" />
                  {t('importJsonMapping.attachExisting')}
                </label>
                <div className="flex items-center gap-2">
                  <label className="text-xs font-medium text-text-secondary">{t('importJsonMapping.layout')}</label>
                  <select
                    value={layout}
                    onChange={(e) => setLayout(e.target.value as LayoutType)}
                    disabled={massActive}
                    className="px-2 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                  >
                    {LAYOUTS.map((l) => (
                      <option key={l} value={l}>{t(`pages:dossier.layout.types.${l}.name`)}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Import filter (multi-condition) + cap */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <label className="text-xs font-medium text-text-secondary">{t('importJsonMapping.filter')}</label>
                  {filters.length > 1 && (
                    <select
                      value={filterMode}
                      onChange={(e) => setFilterMode(e.target.value as 'all' | 'any')}
                      className="px-1 py-0.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                    >
                      <option value="all">{t('importJsonMapping.filterAll')}</option>
                      <option value="any">{t('importJsonMapping.filterAny')}</option>
                    </select>
                  )}
                  <button onClick={addFilter} className="text-xs text-text-secondary hover:text-accent" data-testid="json-mapping-filter-add">+ {t('importJsonMapping.addCondition')}</button>
                  {!eventMapping && <div className="flex items-center gap-1.5 ml-auto">
                    <label className="text-xs font-medium text-text-secondary">{t('importJsonMapping.max')}</label>
                    <input
                      type="number" min={0} value={maxImport}
                      onChange={(e) => setMaxImport(Math.max(0, parseInt(e.target.value, 10) || 0))}
                      disabled={massActive}
                      className="w-20 px-2 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary disabled:text-text-tertiary"
                      title={massActive ? t('importJsonMapping.maxIgnoredMass') : t('importJsonMapping.maxHint')}
                    />
                  </div>}
                </div>
                {filters.map((c, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <select
                      value={c.field}
                      onChange={(e) => updateFilter(i, { field: e.target.value })}
                      data-testid="json-mapping-filter-field"
                      className="px-2 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary max-w-[180px]"
                    >
                      <option value="">{t('importJsonMapping.filterField')}</option>
                      {scalarFields.map((f) => <option key={f.key} value={f.key}>{f.key}</option>)}
                    </select>
                    <select
                      value={c.op}
                      onChange={(e) => updateFilter(i, { op: e.target.value as FilterOp })}
                      data-testid="json-mapping-filter-op"
                      className="px-1 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                    >
                      <option value="contains">{t('importJsonMapping.filterContains')}</option>
                      <option value="equals">{t('importJsonMapping.filterEquals')}</option>
                      <option value="nonempty">{t('importJsonMapping.filterNonEmpty')}</option>
                    </select>
                    {c.op !== 'nonempty' && (
                      <input
                        type="text" value={c.value}
                        onChange={(e) => updateFilter(i, { value: e.target.value })}
                        placeholder={t('importJsonMapping.filterValue')}
                        className="flex-1 px-2 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                      />
                    )}
                    <button onClick={() => removeFilter(i)} className="p-1 text-text-tertiary hover:text-error shrink-0"><X size={14} /></button>
                  </div>
                ))}
              </div>

              {/* Mapping table */}
              <div className="border border-border-default rounded overflow-hidden">
                <div className={`grid ${gridCols} gap-2 px-2 py-1.5 bg-bg-secondary text-[10px] font-medium text-text-secondary uppercase tracking-wider items-center`}>
                  <input
                    type="checkbox"
                    checked={allEnabled}
                    onChange={toggleAll}
                    className="rounded border-border-default"
                    title={t('importJsonMapping.toggleAll')}
                  />
                  <span>{t('importJsonMapping.field')}</span>
                  <span className="flex items-center gap-1 normal-case">
                    <span className="uppercase">{t('importJsonMapping.sample')}</span>
                    {sampleCount > 1 ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setSampleAt(Math.max(0, sampleIndex - 1))}
                          disabled={sampleIndex === 0}
                          aria-label={t('importJsonMapping.samplePrev')}
                          title={t('importJsonMapping.samplePrev')}
                          className="p-0.5 rounded hover:bg-bg-tertiary disabled:opacity-40"
                          data-testid="json-mapping-sample-prev"
                        >
                          <ChevronLeft size={12} />
                        </button>
                        <span className="tabular-nums font-normal" data-testid="json-mapping-sample-at">{sampleIndex + 1}/{sampleCount}</span>
                        <button
                          type="button"
                          onClick={() => setSampleAt(Math.min(sampleCount - 1, sampleIndex + 1))}
                          disabled={sampleIndex >= sampleCount - 1}
                          aria-label={t('importJsonMapping.sampleNext')}
                          title={t('importJsonMapping.sampleNext')}
                          className="p-0.5 rounded hover:bg-bg-tertiary disabled:opacity-40"
                          data-testid="json-mapping-sample-next"
                        >
                          <ChevronRight size={12} />
                        </button>
                      </>
                    ) : null}
                  </span>
                  <span>{t('importJsonMapping.target')}</span>
                  {showAttach && <span>{t('importJsonMapping.pivotOwner')}</span>}
                  <span>{t('importJsonMapping.propKey')}</span>
                </div>
                <div className="max-h-64 overflow-y-auto divide-y divide-border-default">
                  {scalarFields.map((f) => {
                    const m = mapping[f.key];
                    if (!m) return null;
                    const showKey = m.target === 'property' || m.target === 'date' || m.target === 'country' || m.target === 'ref' || m.target === 'link' || m.target === 'pivot' || m.target === 'notes';
                    // Records as links: the field goes on the link or on one of its ends
                    const holdable = !!linkMapping && HOLDABLE_TARGETS.includes(m.target);
                    const owners = m.target === 'pivot' ? pivotOwners(f.key) : [];
                    const role = roles.get(f.key);
                    if (role) {
                      return (
                        <div key={f.key} className={`grid ${gridCols} gap-2 px-2 py-1 items-center`}>
                          <span />
                          <span className="text-xs font-mono text-text-primary truncate" title={f.key}>{f.key}</span>
                          <span className="text-xs text-text-tertiary truncate" title={sampleOf(f.key)} data-testid={`json-mapping-sample-${f.key}`}>{sampleOf(f.key)}</span>
                          <div className={`flex items-center gap-2 min-w-0 ${showAttach ? 'col-span-3' : 'col-span-2'}`}>
                            <span className="text-xs text-text-secondary" data-testid={`json-mapping-role-${f.key}`}>{t(`importJsonMapping.${role}`)}</span>
                            {(role === 'linkFrom' || role === 'linkTo' || role === 'eventHost') && endTables.length > 0 && (
                              <select
                                value={m.target === 'ref' && m.refSource && m.refSource !== activeKey ? m.refSource : ''}
                                onChange={(e) => setEndTable(f.key, e.target.value || undefined)}
                                aria-label={t('importJsonMapping.refTable')}
                                data-testid={`json-mapping-end-table-${f.key}`}
                                className="min-w-0 px-1 py-0.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                              >
                                <option value="">{t('importJsonMapping.endByValue')}</option>
                                {endTables.map((src) => (
                                  <option key={sourceKey(src)} value={sourceKey(src)}>→ {sourceName(src, wholeObject)}</option>
                                ))}
                              </select>
                            )}
                            {m.target === 'ref' && m.refSource && m.refSource !== activeKey && !included.has(m.refSource) && (
                              <span className="text-[10px] text-warning leading-tight truncate">{t('importJsonMapping.endTableNotIncluded')}</span>
                            )}
                          </div>
                        </div>
                      );
                    }
                    const selectCls = 'w-full px-1 py-0.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary';
                    return (
                      <div key={f.key} className={`grid ${gridCols} gap-2 px-2 py-1 items-center ${m.enabled ? '' : 'opacity-45'}`}>
                        <input
                          type="checkbox"
                          checked={m.enabled}
                          onChange={(e) => setFieldEnabled(f.key, e.target.checked)}
                          className="rounded border-border-default"
                          data-testid={`json-mapping-enabled-${f.key}`}
                        />
                        <span className="text-xs font-mono text-text-primary truncate" title={f.key}>{f.key}</span>
                        <span className="text-xs text-text-tertiary truncate" title={sampleOf(f.key)} data-testid={`json-mapping-sample-${f.key}`}>{sampleOf(f.key)}</span>
                        <select
                          value={m.target}
                          disabled={!m.enabled}
                          onChange={(e) => setFieldTarget(f.key, e.target.value as MappingTarget)}
                          data-testid={`json-mapping-target-${f.key}`}
                          className="px-1 py-0.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary disabled:opacity-60"
                        >
                          {TARGETS.map((tg) => (
                            <option key={tg} value={tg} disabled={(!!eventMapping && ['id', 'ref', 'asset'].includes(tg)) || (!!linkMapping && LINK_OFF_TARGETS.includes(tg))}>{t(`importJsonMapping.targets.${tg}`)}</option>
                          ))}
                        </select>
                        {showAttach && (
                          !m.enabled ? <span /> : holdable && linkMapping ? (
                            <select
                              value={m.holder ? (m.identifies ? `${m.holder}-id` : m.holder) : 'link'}
                              onChange={(e) => setFieldHolder(f.key, e.target.value as HolderChoice)}
                              aria-label={t('importJsonMapping.pivotOwner')}
                              data-testid={`json-mapping-holder-${f.key}`}
                              className={selectCls}
                            >
                              <option value="link">{t('importJsonMapping.holderLink')}</option>
                              <option value="from">{t('importJsonMapping.linkFrom')}</option>
                              <option value="from-id">{t('importJsonMapping.holderFromId')}</option>
                              <option value="to">{t('importJsonMapping.linkTo')}</option>
                              <option value="to-id">{t('importJsonMapping.holderToId')}</option>
                            </select>
                          ) : owners.length > 0 ? (
                            <select
                              value={m.pivotOwner && owners.includes(m.pivotOwner) ? m.pivotOwner : ''}
                              onChange={(e) => setFieldOwner(f.key, e.target.value || undefined)}
                              aria-label={t('importJsonMapping.pivotOwner')}
                              data-testid={`json-mapping-owner-${f.key}`}
                              className={selectCls}
                            >
                              <option value="">{linkMapping ? t('importJsonMapping.linkFrom') : t('importJsonMapping.eventHost')}</option>
                              {owners.map((k) => (
                                <option key={k} value={k}>{k === linkMapping?.toField ? t('importJsonMapping.linkTo') : k}</option>
                              ))}
                            </select>
                          ) : <span />
                        )}
                        <div className="flex flex-col gap-1 min-w-0">
                        {m.enabled && (m.target === 'lat' || m.target === 'lng') ? (
                          <select
                            value={m.crs ?? 'wgs84'}
                            onChange={(e) => setCoordCrs(e.target.value as CoordCrs)}
                            className="px-1 py-0.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                            title={t('importJsonMapping.coordCrs')}
                            aria-label={t('importJsonMapping.coordCrs')}
                            data-testid={`json-mapping-crs-${f.key}`}
                          >
                            <option value="wgs84">WGS 84</option>
                            <option value="lambert93">Lambert 93</option>
                            <option value="webmercator">Web Mercator</option>
                          </select>
                        ) : m.enabled && m.target === 'polygon' ? (
                          <select
                            value={m.coordOrder ?? 'latlng'}
                            onChange={(e) => setFieldOrder(f.key, e.target.value as CoordOrder)}
                            className="px-1 py-0.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                            title={t('importJsonMapping.coordOrder')}
                          >
                            <option value="latlng">lat, lng</option>
                            <option value="lnglat">lng, lat</option>
                          </select>
                        ) : showKey && m.enabled ? (
                          <div className="flex flex-col gap-1">
                            {m.target === 'ref' && tableSources.length > 1 && (
                              <select
                                value={m.refSource || activeKey}
                                onChange={(e) => setFieldRefSource(f.key, e.target.value === activeKey ? undefined : e.target.value)}
                                title={t('importJsonMapping.refTable')}
                                aria-label={t('importJsonMapping.refTable')}
                                className="px-1 py-0.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                              >
                                {tableSources.map((src) => (
                                  <option key={sourceKey(src)} value={sourceKey(src)}>→ {sourceName(src, wholeObject)}</option>
                                ))}
                              </select>
                            )}
                            {m.target === 'ref' && m.refSource && !included.has(m.refSource) && (
                              <span className="text-[10px] text-warning leading-tight">{t('importJsonMapping.refTableNotIncluded')}</span>
                            )}
                            <input
                              type="text"
                              value={m.propKey}
                              onChange={(e) => setFieldKey(f.key, e.target.value)}
                              placeholder={m.target === 'ref' ? t('importJsonMapping.linkLabel') : undefined}
                              className="px-1 py-0.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                            />
                            {/* In the DataLake: the pivot found again by a property of its elements (else by label) */}
                            {m.target === 'pivot' && massActive && (
                              <input
                                type="text"
                                value={m.pivotMatch ?? ''}
                                onChange={(e) => setFieldPivotMatch(f.key, e.target.value)}
                                placeholder={t('importJsonMapping.pivotMatch')}
                                title={t('importJsonMapping.pivotMatchHint')}
                                data-testid={`json-mapping-pivot-match-${f.key}`}
                                className="px-1 py-0.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                              />
                            )}
                          </div>
                        ) : <span />}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
              <p className="text-[10px] text-text-tertiary">{t('importJsonMapping.enabledCount', { enabled: scalarFields.filter((f) => !roles.has(f.key) && mapping[f.key]?.enabled).length, total: scalarFields.filter((f) => !roles.has(f.key)).length })}</p>

              {/* Linked sub-elements (array-of-objects fields) */}
              {childArrayFields.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-text-secondary">{t('importJsonMapping.subElements')}</label>
                    {childArrayFields.length > 1 && (
                      <label className="flex items-center gap-1.5 text-[11px] text-text-secondary cursor-pointer">
                        <input type="checkbox" checked={allChildrenEnabled} onChange={toggleAllChildren} className="rounded border-border-default" />
                        {t('importJsonMapping.toggleAll')}
                      </label>
                    )}
                  </div>
                  <p className="text-[10px] text-text-tertiary">{t('importJsonMapping.subElementsHint')}</p>
                  {childArrayFields.map((f) => {
                    const cm = childMappings[f.key];
                    if (!cm) return null;
                    const count = records.reduce((n, r) => n + (Array.isArray(r[f.key]) ? (r[f.key] as unknown[]).length : 0), 0);
                    return (
                      <div key={f.key} className={`border border-border-default rounded p-2 space-y-2 ${cm.enabled ? '' : 'opacity-60'}`}>
                        <label className="flex items-center gap-2 text-xs">
                          <input type="checkbox" checked={cm.enabled} onChange={(e) => setChild(f.key, { enabled: e.target.checked })} className="rounded border-border-default" />
                          <span className="font-mono text-text-primary">{f.key}</span>
                          <span className="text-text-tertiary">— {t('importJsonMapping.subElementsCount', { count })}</span>
                        </label>
                        {cm.enabled && (
                          <label className="flex items-center gap-2 pl-6 text-xs text-text-secondary">
                            <input type="checkbox" checked={!!cm.asEvents} onChange={(e) => setChild(f.key, { asEvents: e.target.checked })} className="rounded border-border-default" />
                            {t('importJsonMapping.childAsEvents')}
                          </label>
                        )}
                        {cm.enabled && cm.asEvents && (
                          <label className="flex flex-col gap-0.5 pl-6">
                            <span className="text-[10px] text-text-tertiary">{t('importJsonMapping.eventLabelTemplate')}</span>
                            <input type="text" value={cm.labelTemplate} onChange={(e) => setChild(f.key, { labelTemplate: e.target.value })} className="px-1 py-0.5 text-xs font-mono bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary" />
                          </label>
                        )}
                        {cm.enabled && !cm.asEvents && (
                          <div className="grid grid-cols-[1fr_1fr_1fr] gap-2 pl-6">
                            <label className="flex flex-col gap-0.5">
                              <span className="text-[10px] text-text-tertiary">{t('importJsonMapping.childTag')}</span>
                              <TagCombobox value={cm.tag} onChange={(tag) => setChild(f.key, { tag })} aria-label={t('importJsonMapping.childTag')} className="w-full px-1 py-0.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary" />
                            </label>
                            <label className="flex flex-col gap-0.5">
                              <span className="text-[10px] text-text-tertiary">{t('importJsonMapping.childLabel')}</span>
                              <input type="text" value={cm.labelTemplate} onChange={(e) => setChild(f.key, { labelTemplate: e.target.value })} className="px-1 py-0.5 text-xs font-mono bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary" />
                            </label>
                            <label className="flex flex-col gap-0.5">
                              <span className="text-[10px] text-text-tertiary">{t('importJsonMapping.linkLabel')}</span>
                              <input type="text" value={cm.linkLabel} onChange={(e) => setChild(f.key, { linkLabel: e.target.value })} className="px-1 py-0.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary" />
                            </label>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* "All will be imported" is true only without the cap */}
              {recordCount > SAMPLE && importCount >= matchedCount && (
                <p className="text-[10px] text-warning">{countingHere ? t('importJsonMapping.largeNoticeCounting', { sample: SAMPLE }) : t('importJsonMapping.largeNotice', { sample: SAMPLE, count: recordCount })}</p>
              )}

              {/* Large imports: the working graph or the imported mass, outside it */}
              {massOffered && (
                <div className="space-y-1.5 px-2 py-2 border border-border-default rounded bg-bg-secondary" data-testid="json-mapping-mass">
                  {/* A referential holds a DataLake only: no choice there */}
                  {!referential && (<>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1" role="radiogroup" aria-label={t('importJsonMapping.massChoice')}>
                    <span className="text-xs font-medium text-text-secondary">{t('importJsonMapping.massChoice')}</span>
                    <label className={`flex items-center gap-1.5 text-xs ${canvasRefused ? 'text-text-tertiary' : 'text-text-primary'}`}>
                      <input
                        type="radio" name="json-mapping-mass-choice" checked={!massActive}
                        disabled={canvasRefused || creating}
                        onChange={() => setMassChoice('canvas')}
                        data-testid="json-mapping-mass-canvas"
                      />
                      {t('importJsonMapping.massChoiceCanvas')}
                      <span className="text-text-tertiary">— {t('importJsonMapping.massChoiceCanvasHint')}</span>
                    </label>
                    <label className="flex items-center gap-1.5 text-xs text-text-primary">
                      <input
                        type="radio" name="json-mapping-mass-choice" checked={massActive}
                        disabled={creating || lakesOff}
                        onChange={() => setMassChoice('mass')}
                        data-testid="json-mapping-mass-mass"
                      />
                      {t('importJsonMapping.massChoiceMass')}
                      <span className="text-text-tertiary">— {t('importJsonMapping.massChoiceMassHint')}</span>
                    </label>
                  </div>
                  <p className="text-[10px] text-text-tertiary">
                    {canvasRefused
                      ? t('importJsonMapping.massRequired', { limit: CANVAS_LIMIT.toLocaleString() })
                      : t('importJsonMapping.massSuggest', { limit: MASS_SUGGEST.toLocaleString() })}
                  </p>
                  </>)}
                  {massActive && massAvailable === false && (lakesOff ? (
                    <p className="text-[10px] text-error" data-testid="json-mapping-mass-unavailable">{t('common:errors.storageUnavailable')}</p>
                  ) : !inOldStorage ? (
                    <p className="text-[10px] text-error" data-testid="json-mapping-mass-unavailable">{t('importJsonMapping.massUnavailable')}</p>
                  ) : (
                    <div className="flex items-center gap-2 text-[10px] text-text-secondary" data-testid="json-mapping-mass-unavailable">
                      <span className="inline-flex items-center gap-1" title={t('importJsonMapping.massUnavailable')}>
                        <HardDrive size={12} aria-hidden />
                        {t('importJsonMapping.oldStorage')}
                      </span>
                      {moveOpen.available && (
                        <button
                          type="button"
                          onClick={() => moveOpen.move(handleClose)}
                          data-testid="json-mapping-move-storage"
                          className="text-accent hover:underline"
                        >
                          {t('importJsonMapping.moveDossier')}
                        </button>
                      )}
                    </div>
                  ))}
                  {massActive && massIssues && massIssues.events.length > 0 && (
                    <p className="text-[10px] text-error">{t('importJsonMapping.massNoEvents', { tables: massIssues.events.join(', ') })}</p>
                  )}
                  {massActive && massIssues && massIssues.items.length > 0 && (
                    <div className="text-[10px] text-warning" data-testid="json-mapping-mass-not-handled">
                      <span>{t('importJsonMapping.massNotHandled')}</span>
                      <ul className="list-disc pl-4">
                        {massIssues.items.map((item) => (
                          <li key={item.key}>{t(`importJsonMapping.${item.key}`, { fields: item.fields.join(', ') })}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {massSearch && massSearch.repeated.map((r) => (
                    <p key={r.table} className="text-[10px] text-warning" data-testid="json-mapping-mass-label-repeats">
                      {t('importJsonMapping.massLabelRepeats', { table: r.table, distinct: r.distinct, sample: r.sample })}
                    </p>
                  ))}
                  {massSearch && (massSearch.searched.length > 0 ? (
                    // The fields searched: their number, their list unfolded on demand
                    <details className="text-[10px] text-text-tertiary" data-testid="json-mapping-mass-searched">
                      <summary className="cursor-pointer select-none">{t('importJsonMapping.massSearchedCount', { count: massSearch.searched.length + 1 })}</summary>
                      <p className="mt-0.5">{[t('importJsonMapping.massLabelField'), ...massSearch.searched].join(', ')}</p>
                    </details>
                  ) : (
                    <p className="text-[10px] text-text-tertiary" data-testid="json-mapping-mass-searched">{t('importJsonMapping.massSearchedNone')}</p>
                  ))}
                  {massSearch && (
                    <div className="flex flex-wrap items-center gap-2 text-[10px] text-text-tertiary" data-testid="json-mapping-mass-time">
                      <span>
                        {massSearch.dated.length > 0
                          ? t('importJsonMapping.massTime', { fields: massSearch.dated.join(', ') })
                          : t('importJsonMapping.massTimeNone')}
                      </span>
                      {dateColumns.length > 0 ? (
                        <select
                          value=""
                          onChange={(e) => e.target.value && dateBy(e.target.value)}
                          className="px-1 py-0.5 text-[10px] rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent"
                          data-testid="json-mapping-mass-date-by"
                        >
                          <option value="">{t('importJsonMapping.massDateBy')}</option>
                          {dateColumns.map((k) => <option key={k} value={k}>{k}</option>)}
                        </select>
                      ) : null}
                    </div>
                  )}
                  {massSearch && massSearch.geo.length > 0 && (
                    <p className="text-[10px] text-text-tertiary" data-testid="json-mapping-mass-geo">{t('importJsonMapping.massGeo', { fields: massSearch.geo.join(', ') })}</p>
                  )}
                  {massActive && massHasElements && massSearch?.keyed && (
                    <label className="flex items-center gap-1.5 text-xs text-text-primary">
                      <input type="checkbox" checked={massReplace} onChange={(e) => setMassReplace(e.target.checked)} disabled={creating} data-testid="json-mapping-mass-replace" className="rounded border-border-default" />
                      {t('importJsonMapping.massReplace')}
                    </label>
                  )}
                  {massActive && <p className="text-[10px] text-text-tertiary">{t('importJsonMapping.massLimits')}</p>}
                </div>
              )}

              {/* Preview */}
              <div className="text-xs text-text-secondary">
                {massActive
                  ? filterCounting || (countingHere && !filters.some(condActive))
                    ? t('importJsonMapping.willCreateMassCounting')
                    : t('importJsonMapping.willCreateMass', { count: totalMatchedCount })
                  : eventMapping && included.size <= 1
                  ? t('importJsonMapping.willCreateEvents', { count: importCount })
                  : linkMapping && included.size <= 1
                    ? t('importJsonMapping.willCreateLinks', { count: importCount })
                    : t('importJsonMapping.willCreate', { count: included.size > 1 ? totalImportCount : importCount })}
                {included.size > 1 && <span className="text-text-tertiary"> ({t('importJsonMapping.fromTables', { count: included.size })})</span>}
                {matchedCount !== recordCount && !countingHere && <span className="text-text-tertiary"> ({t('importJsonMapping.matchedOf', { matched: matchedCount, total: recordCount })})</span>}
                {!massActive && importCount < matchedCount && <span className="text-warning"> — {t('importJsonMapping.cappedLeft', { max: maxImport, left: matchedCount - importCount })}</span>}
                {previewLabel && (
                  <span className="text-text-tertiary"> — {t('importJsonMapping.previewLabel')} <span className="text-text-primary font-medium">{previewLabel}</span></span>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex justify-end gap-2 px-4 py-3 border-t border-border-default bg-bg-secondary">
          <button onClick={closeIfIdle} disabled={massWriting} className="px-3 py-1.5 text-sm text-text-secondary hover:bg-bg-tertiary rounded disabled:opacity-50 disabled:cursor-not-allowed">
            {t('importJsonMapping.cancel')}
          </button>
          <button
            onClick={handleImport}
            disabled={!canImport}
            data-testid="json-mapping-import"
            className="px-3 py-1.5 bg-accent text-white text-sm font-medium rounded hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {creating ? t('importJsonMapping.importing') : massActive ? t('importJsonMapping.massImport') : t('importJsonMapping.import')}
          </button>
        </div>
    </DialogFrame>
    <JsonMappingManagerModal isOpen={managerOpen} onClose={() => setManagerOpen(false)} />
    {sheetPicker}
    {massProgress !== null ? (
      // The import running: above everything, the rest of the page out of reach until it ends
      <div className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/40" data-testid="json-mapping-mass-running">
        <div role="dialog" aria-modal="true" aria-labelledby={`${titleId}-mass`} className="w-[400px] bg-bg-primary border border-border-default sketchy-border-soft modal-shadow">
          <div className="px-4 py-3 border-b border-border-default">
            <h2 id={`${titleId}-mass`} className="text-sm font-semibold text-text-primary">{t('importJsonMapping.massRunning')}</h2>
          </div>
          <div className="px-4 py-3 space-y-2">
            <div className="flex items-start justify-between gap-3">
              {/* Two lines kept, whatever the text: the window does not change size */}
              <p className="h-8 text-xs leading-4 text-text-primary line-clamp-2" title={massProgressText ?? undefined} role="status" aria-live="polite" data-testid="json-mapping-mass-progress">{massProgressText}</p>
              <Remaining stopped={massCancelled} phase={massProgress.phase === 'finishing' ? `${massProgress.phase}:${massProgress.detail?.step ?? ''}` : massProgress.phase} fraction={massFraction} title={t('importJsonMapping.massRemaining')} />
            </div>
            <div className="h-1.5 rounded bg-bg-tertiary overflow-hidden">
              <div className="h-full bg-accent transition-[width]" style={{ width: `${Math.round(100 * massFraction)}%` }} />
            </div>
          </div>
          <div className="flex justify-end gap-2 px-4 py-3 border-t border-border-default bg-bg-secondary">
            <button
              onClick={() => {
                massAbortRef.current?.abort();
                setMassCancelled(true);
              }}
              disabled={massProgress.phase !== 'elements' || massCancelled}
              title={massProgress.phase !== 'elements' ? t('importJsonMapping.massCancelLate') : undefined}
              className="px-3 py-1.5 text-sm font-medium rounded border border-border-default text-text-primary bg-bg-primary hover:bg-bg-secondary disabled:opacity-40"
              data-testid="json-mapping-mass-cancel"
            >
              {t('importJsonMapping.massCancel')}
            </button>
          </div>
        </div>
      </div>
    ) : null}
    </>
  );
}
