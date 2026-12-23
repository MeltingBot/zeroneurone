import { useState, useCallback, useEffect, useRef, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { X, AlertCircle, Loader2 } from 'lucide-react';
import { importService } from '../../services/importService';
import { withImportProgress } from '../../services/importProgress';
import type { ZipTabsOverview } from '../../services/zipTabSelection';
import { exportService } from '../../services/exportService';
import { anbBoundingBox, isANBFormat } from '../../services/importANB';
import { previewFECGraph } from '../../services/importFEC';
import { useImportOptionSteps } from '../../hooks/useImportOptionSteps';
import { useSpreadsheetToCsv } from '../../hooks/useSpreadsheetToCsv';
import { FECOptionsPanel } from './FECOptionsPanel';
import { GeoJSONOptionsPanel } from './GeoJSONOptionsPanel';
import { ImportDropZone, ImportMappingEntry, CsvTemplateCard } from './ImportSections';
import { ImportProgressLine } from './ImportProgressLine';
import { startMermaidPlacement } from '../../services/mermaidPlacement';
import { startDotPlacement } from '../../services/dotPlacement';
import { useDossierStore, useUIStore, useTabStore, toast } from '../../stores';
import { DialogFrame } from '../common/DialogFrame';
import { splitCSVRecords, isNativeCSV, isNativeCSVHeader } from '../../utils/csv';
import { isMassGeoJSON } from '../../services/geoJSONRecords';
import { isParquetName } from '../../services/parquetTable';
import { DOSSIER_LAKE } from '../../utils/dataLakeTarget';
import { useMoveOpenDossier } from '../../hooks/useMoveOpenDossier';
import { needsMove } from '../../db/storageSelect';

/** Bytes read from the start of a CSV to decide on its header line. */
const HEADER_BYTES = 64 * 1024;

interface ImportIntoCurrentModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Open the column mapping modal (closes this one first), with a CSV
   *  file the native import does not understand */
  /** The field mapping, opened on a text, or on a file read there (a big CSV is never read here as one text); `source`: the file chosen, when not the one read (a workbook), whose SHA-256 is kept */
  onOpenJsonMapping?: (initial?: { content?: string; file?: File; name: string; source?: File }) => void;
  /** File chosen elsewhere (home page): processed as soon as the modal opens. */
  initialFile?: File | null;
}

/**
 * Estimate element count from file content for non-ZIP formats.
 * Used to show a preview in placement mode.
 */
function estimateElementCount(file: File, content: string): number {
  const name = file.name.toLowerCase();

  if (name.endsWith('.csv')) {
    // Count non-empty, non-header lines
    const lines = splitCSVRecords(content);
    return Math.max(lines.length - 1, 1); // minus header
  }

  if (name.endsWith('.geojson')) {
    try {
      const data = JSON.parse(content);
      if (data.type === 'FeatureCollection' && Array.isArray(data.features)) return data.features.length;
    } catch { /* fall through */ }
    return 10;
  }

  if (name.endsWith('.json') || name.endsWith('.excalidraw')) {
    try {
      const data = JSON.parse(content);
      // GeoJSON via .json extension
      if (data.type === 'FeatureCollection' && Array.isArray(data.features)) return data.features.length;
      // ZeroNeurone native
      if (data.elements && Array.isArray(data.elements)) return data.elements.length;
      // Excalidraw
      if (data.type === 'excalidraw' && Array.isArray(data.elements)) return data.elements.length;
      // STIX 2.1
      if (data.type === 'bundle' && Array.isArray(data.objects)) return data.objects.length;
      // OSINT Industries (array format)
      if (Array.isArray(data)) return data.length;
      // OI Palette / PredicaGraph
      if (data.nodes) return Object.keys(data.nodes).length;
    } catch { /* fall through */ }
    return 10;
  }

  if (name.endsWith('.gexf')) {
    // Count <node> tags in GEXF
    const matches = content.match(/<node[\s>]/g);
    return matches ? matches.length : 10;
  }

  if (name.endsWith('.gml')) {
    const matches = content.match(/(^|\s)node\s*\[/g);
    return matches ? matches.length : 10;
  }

  if (name.endsWith('.anx')) {
    // Count <Entity EntityId= tags in ANX
    const matches = content.match(/<Entity\s+EntityId=/g);
    return matches ? matches.length : 10;
  }

  if (name.endsWith('.drawio') || (name.endsWith('.xml') && /<(mxfile|mxGraphModel)[\s>]/.test(content.slice(0, 2000)))) {
    // Count vertices (compressed diagrams cannot be counted synchronously)
    const matches = content.match(/vertex="1"/g);
    return matches ? matches.length : 10;
  }

  if (name.endsWith('.graphml') || name.endsWith('.xml')) {
    // Count <node> tags
    const matches = content.match(/<node[\s>]/g);
    return matches ? matches.length : 10;
  }

  if (name.endsWith('.osintracker')) {
    try {
      const data = JSON.parse(content);
      if (data.elements && Array.isArray(data.elements)) return data.elements.length;
    } catch { /* fall through */ }
    return 10;
  }

  // GEDCOM/GeneWeb — can't quick-parse without full parser
  return 20;
}

/**
 * Import modal for importing data into the current dossier.
 * Supports all formats: ZIP, CSV, JSON, GraphML, GEDCOM, etc.
 * All imports go through placement mode so the user can choose where to place elements.
 */
export function ImportIntoCurrentModal({ isOpen, onClose, onOpenJsonMapping, initialFile }: ImportIntoCurrentModalProps) {
  const { t, i18n } = useTranslation('modals');
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A DataLake refused because the dossier is in the former storage: its move offered with the error
  const [moveOffered, setMoveOffered] = useState(false);
  const moveOpen = useMoveOpenDossier();
  // The file being processed: Cancel drops its reading (nothing is written
  // before placement), or stops the DataLake being loaded, which leaves none
  const runRef = useRef<AbortController | null>(null);
  const [loadingDataLake, setLoadingDataLake] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const {
    pendingFEC, setPendingFEC, fecOptions, setFecOptions,
    pendingGeoJSON, setPendingGeoJSON,
    geoJSONLabelField, setGeoJSONLabelField,
    geoJSONFields, setGeoJSONFields,
    geoJSONTag, setGeoJSONTag,
    openOptionStep,
  } = useImportOptionSteps();
  // ZIP with tabs: the analyst picks the tabs to bring in
  const [pendingZip, setPendingZip] = useState<{ file: File; overview: ZipTabsOverview } | null>(null);
  const [zipTabIds, setZipTabIds] = useState<Set<string>>(new Set());
  const [zipUnassigned, setZipUnassigned] = useState(true);
  const [zipLinked, setZipLinked] = useState(true);
  const [zipRecreate, setZipRecreate] = useState(true);
  const [zipReport, setZipReport] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const currentDossier = useDossierStore((s) => s.currentDossier);
  const enterImportPlacementMode = useUIStore((state) => state.enterImportPlacementMode);

  const { toCsv, picker: sheetPicker } = useSpreadsheetToCsv();

  const processFile = useCallback(async (chosen: File) => {
    if (!currentDossier) return;

    const dossierId = currentDossier.id;

    setIsProcessing(true);
    setError(null);
    setMoveOffered(false);
    const run = new AbortController();
    runRef.current = run;
    const stopped = () => run.signal.aborted;

    // A workbook (XLSX, ODS) is imported as the CSV of the sheet chosen
    const converted = await toCsv(chosen);
    if (stopped()) return;
    if (!('file' in converted)) {
      if ('error' in converted) setError(converted.error);
      setIsProcessing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    const file = converted.file;

    try {
      // ANB (binary) → chart read for its exact extent, then placement mode
      if (file.name.toLowerCase().endsWith('.anb')) {
        const buffer = await file.arrayBuffer();
        const boundingBox = isANBFormat(buffer) ? await anbBoundingBox(buffer) : null;
        if (stopped()) return;
        if (!boundingBox) {
          setError(t('import.unknownFormat'));
          setIsProcessing(false);
          if (fileInputRef.current) fileInputRef.current.value = '';
          return;
        }
        enterImportPlacementMode({ boundingBox, file, sourceFile: chosen, dossierId, onComplete: () => setError(null) });
        onClose();
        return;
      }

      // DOT (Graphviz) → built in memory, then placement mode
      if (/\.(dot|gv)$/i.test(file.name)) {
        const content = await importService.readFileAsText(file);
        if (stopped()) return;
        const res = startDotPlacement(content, dossierId, chosen);
        if (res.ok) onClose();
        else setError(res.error);
        return;
      }

      // Mermaid (.mmd / .mermaid, or Markdown with a ```mermaid block) → built in memory, then placement mode
      if (/\.(mmd|mermaid|md|markdown)$/i.test(file.name)) {
        const content = await importService.readFileAsText(file);
        if (stopped()) return;
        const res = startMermaidPlacement(content, dossierId, chosen);
        if (res.ok) onClose();
        else setError(res.error);
        return;
      }

      if (file.name.toLowerCase().endsWith('.zip')) {
        // A DataLake on its own: into the dossier, no placement
        const { openDataLakeFile, isDataLakeZip } = await import('../../services/dataLakeArchive');
        const zip = await openDataLakeFile(file).catch(() => null);
        if (stopped()) return;
        if (zip && isDataLakeZip(zip)) {
          const empty = { success: false, elementsImported: 0, linksImported: 0, assetsImported: 0, reportImported: false, errors: [], warnings: [] };
          setLoadingDataLake(true);
          const res = await withImportProgress(() => importService.importDataLakeZip(zip, file.size, dossierId, empty, run.signal))
            .finally(() => setLoadingDataLake(false));
          if (stopped()) {
            toast.info(t('import.cancelled'));
            return;
          }
          if (!res.success) {
            setError(res.errors.join(' ; '));
            setMoveOffered(await needsMove(dossierId).catch(() => false));
            return;
          }
          useTabStore.getState().setDataLake(DOSSIER_LAKE);
          toast.success(t('importIntoCurrent.dataLakeDone'));
          onClose();
          return;
        }

        // ZIP → parse for exact bounding box, then placement mode
        const parseResult = await importService.parseZipForPlacement(file);
        if (stopped()) return;

        if (parseResult.success && parseResult.boundingBox.elementCount > 0 && parseResult.tabs && parseResult.tabs.tabs.length > 0) {
          setPendingZip({ file, overview: parseResult.tabs });
          setZipTabIds(new Set(parseResult.tabs.tabs.map((tab) => tab.id)));
          setZipUnassigned(true);
          setZipLinked(true);
          setZipRecreate(true);
          setZipReport(true);
          setIsProcessing(false);
          if (fileInputRef.current) fileInputRef.current.value = '';
          return;
        }
        if (parseResult.success && parseResult.boundingBox.elementCount > 0) {
          enterImportPlacementMode({
            boundingBox: parseResult.boundingBox,
            file,
            sourceFile: chosen,
            dossierId,
            onComplete: () => setError(null),
          });
          onClose();
          return;
        } else if (!parseResult.success) {
          setError(parseResult.error || t('import.unknownError'));
          setIsProcessing(false);
          if (fileInputRef.current) fileInputRef.current.value = '';
          return;
        } else {
          setError(t('importIntoCurrent.emptyZip'));
          setIsProcessing(false);
          if (fileInputRef.current) fileInputRef.current.value = '';
          return;
        }
      }

      // CSV without the native columns (label, from/to, type), JSON of no
      // known format → field mapping. A CSV is decided on its header, read
      // alone; the mapping then reads the file itself, never as one text here.
      const isCsv = /\.(csv|tsv)$/i.test(file.name);
      // A Parquet file: always mapped, read by the mapping itself
      if (isParquetName(file.name) && onOpenJsonMapping) {
        setIsProcessing(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
        onClose();
        onOpenJsonMapping({ file, name: file.name });
        return;
      }
      let read: string | null = null;
      const readAll = async () => (read ??= await importService.readFileAsText(file));
      let unmapped: boolean;
      // A GeoJSON offered in mass (counted without parsing it): the mapping reads the file itself
      const massGeo = !isCsv && /\.(geo)?json$/i.test(file.name) && isMassGeoJSON(await readAll());
      if (massGeo) unmapped = true;
      else if (isCsv) {
        const byHeader = isNativeCSVHeader(await file.slice(0, HEADER_BYTES).text());
        unmapped = byHeader === null ? !isNativeCSV(await readAll()) : !byHeader;
      } else unmapped = /\.json$/i.test(file.name) && importService.isUnknownJson(await readAll());
      if (stopped()) return;
      if (unmapped && onOpenJsonMapping) {
        setIsProcessing(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
        onClose();
        onOpenJsonMapping(isCsv || massGeo ? { file, name: file.name, source: chosen } : { content: await readAll(), name: file.name, source: chosen });
        return;
      }

      // Non-ZIP formats → read content, estimate count, enter placement mode
      const content = await readAll();
      if (stopped()) return;

      // FEC and GeoJSON with properties: options step before placement
      if (openOptionStep(file, content)) {
        setIsProcessing(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
      }

      // Validate content is parseable before entering placement mode
      if (file.name.endsWith('.json') || file.name.endsWith('.excalidraw')) {
        try {
          JSON.parse(content);
        } catch {
          setError(t('import.unknownFormat'));
          setIsProcessing(false);
          if (fileInputRef.current) fileInputRef.current.value = '';
          return;
        }
      }

      const elementCount = estimateElementCount(file, content);

      // Estimate bounding box: spread elements in a rough grid
      const gridSize = Math.ceil(Math.sqrt(elementCount));
      const estimatedWidth = gridSize * 200;
      const estimatedHeight = gridSize * 150;

      enterImportPlacementMode({
        boundingBox: {
          minX: 0,
          minY: 0,
          maxX: estimatedWidth,
          maxY: estimatedHeight,
          width: estimatedWidth,
          height: estimatedHeight,
          elementCount,
        },
        file,
        sourceFile: chosen,
        dossierId,
        fileContent: content,
        onComplete: () => setError(null),
      });
      onClose();
    } catch (err) {
      if (!stopped()) setError(err instanceof Error ? err.message : t('import.unknownError'));
    } finally {
      // A cancelled run has already given the modal back (it may be running another file)
      if (runRef.current === run) {
        runRef.current = null;
        setIsProcessing(false);
        setIsCancelling(false);
      }
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }, [currentDossier, enterImportPlacementMode, onClose, onOpenJsonMapping, t, openOptionStep, toCsv]);

  const handleFileSelect = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) processFile(file);
  }, [processFile]);

  // File handed over by the home page: process it once the modal is open.
  const handledInitialFile = useRef<File | null>(null);
  useEffect(() => {
    if (!isOpen || !initialFile || handledInitialFile.current === initialFile) return;
    handledInitialFile.current = initialFile;
    processFile(initialFile);
  }, [isOpen, initialFile, processFile]);

  // FEC options confirmed → placement mode with the chosen options.
  const handleFecConfirm = useCallback(() => {
    if (!pendingFEC || !currentDossier) return;
    const preview = previewFECGraph(pendingFEC.aggregate, fecOptions);
    const gridSize = Math.ceil(Math.sqrt(Math.max(1, preview.elementCount)));
    const estimatedWidth = gridSize * 280;
    const estimatedHeight = gridSize * 140;
    enterImportPlacementMode({
      boundingBox: {
        minX: 0,
        minY: 0,
        maxX: estimatedWidth,
        maxY: estimatedHeight,
        width: estimatedWidth,
        height: estimatedHeight,
        elementCount: preview.elementCount,
      },
      file: pendingFEC.file,
      dossierId: currentDossier.id,
      fileContent: pendingFEC.content,
      importOptions: { fec: fecOptions },
      onComplete: () => setError(null),
    });
    setPendingFEC(null);
    onClose();
  }, [pendingFEC, fecOptions, currentDossier, enterImportPlacementMode, onClose, setPendingFEC]);

  // GeoJSON options confirmed → placement mode with the chosen label and fields.
  const handleGeoJSONConfirm = useCallback(() => {
    if (!pendingGeoJSON || !currentDossier) return;
    const gridSize = Math.ceil(Math.sqrt(Math.max(1, pendingGeoJSON.featureCount)));
    enterImportPlacementMode({
      boundingBox: {
        minX: 0,
        minY: 0,
        maxX: gridSize * 200,
        maxY: gridSize * 150,
        width: gridSize * 200,
        height: gridSize * 150,
        elementCount: pendingGeoJSON.featureCount,
      },
      file: pendingGeoJSON.file,
      dossierId: currentDossier.id,
      fileContent: pendingGeoJSON.content,
      importOptions: { geojson: { labelField: geoJSONLabelField, fields: [...geoJSONFields], tag: geoJSONTag } },
      onComplete: () => setError(null),
    });
    setPendingGeoJSON(null);
    onClose();
  }, [pendingGeoJSON, geoJSONLabelField, geoJSONFields, geoJSONTag, currentDossier, enterImportPlacementMode, onClose, setPendingGeoJSON]);

  // Chosen tabs → placement, framed on what they hold
  const handleZipConfirm = useCallback(async () => {
    if (!pendingZip || !currentDossier) return;
    const selection = { tabIds: [...zipTabIds], includeUnassigned: zipUnassigned, includeLinked: zipLinked, recreateTabs: zipRecreate, includeReport: zipReport };
    setIsProcessing(true);
    const parsed = await importService.parseZipForPlacement(pendingZip.file, selection);
    setIsProcessing(false);
    if (!parsed.success || parsed.boundingBox.elementCount === 0) {
      setError(parsed.error || t('importIntoCurrent.emptyZip'));
      return;
    }
    enterImportPlacementMode({
      boundingBox: parsed.boundingBox,
      file: pendingZip.file,
      dossierId: currentDossier.id,
      importOptions: { zipTabs: selection },
      onComplete: () => setError(null),
    });
    setPendingZip(null);
    onClose();
  }, [pendingZip, zipTabIds, zipUnassigned, zipLinked, zipRecreate, zipReport, currentDossier, enterImportPlacementMode, onClose, t]);

  const triggerFileSelect = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  // DataLake: waits for what was loaded to be removed; otherwise the reading is dropped at once
  const handleCancel = useCallback(() => {
    const run = runRef.current;
    if (!run) return;
    run.abort();
    if (loadingDataLake) {
      setIsCancelling(true);
      return;
    }
    runRef.current = null;
    setIsProcessing(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
    toast.info(t('import.cancelled'));
  }, [loadingDataLake, t]);

  const handleClose = useCallback(() => {
    // While importing, only Cancel stops it
    if (isProcessing) return;
    setError(null);
    setPendingFEC(null);
    setPendingGeoJSON(null);
    setPendingZip(null);
    onClose();
  }, [isProcessing, onClose, setPendingFEC, setPendingGeoJSON]);

  const downloadCSVTemplate = useCallback(() => {
    const template = exportService.generateCSVTemplate();
    const filename = i18n.language === 'fr' ? 'modele_csv.csv' : 'csv_template.csv';
    exportService.download(template, filename, 'text/csv');
  }, [i18n.language]);

  const titleId = useId();
  // Import started from the drop zone (not an option step, which has its own buttons)
  const importRunning = isProcessing && !pendingFEC && !pendingGeoJSON && !pendingZip;

  if (!isOpen) return null;

  return (
    <>
      <DialogFrame
        onClose={handleClose}
        layer="z-[1000]"
        labelledBy={titleId}
        className="w-full max-w-md bg-bg-primary sketchy-border-soft modal-shadow flex flex-col max-h-[calc(100dvh-2rem)]"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-default">
          <h2 id={titleId} className="text-sm font-semibold text-text-primary">
            {t('importIntoCurrent.title')}
          </h2>
          <button
            onClick={handleClose}
            disabled={isProcessing}
            aria-label={t('common:actions.close')}
            className="p-1 text-text-tertiary hover:text-text-primary rounded disabled:opacity-40 disabled:pointer-events-none"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-4 overflow-y-auto min-h-0 space-y-4">
          <p className="text-xs text-text-secondary">
            {t('importIntoCurrent.description')}
          </p>

          {/* Hidden file input */}
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,.json,.csv,.parquet,.xlsx,.xlsm,.ods,.osintracker,.graphml,.gexf,.gml,.dot,.gv,.xml,.drawio,.anx,.anb,.excalidraw,.ged,.gw,.geojson,.txt,.fec,.mmd,.mermaid,.md"
            onChange={handleFileSelect}
            className="hidden"
          />

          {/* FEC options step */}
          {pendingFEC && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-text-primary">{t('import.fec.optionsTitle')}</p>
              <FECOptionsPanel
                fileName={pendingFEC.file.name}
                aggregate={pendingFEC.aggregate}
                options={fecOptions}
                onChange={setFecOptions}
              />
              <div className="flex gap-2">
                <button
                  onClick={() => setPendingFEC(null)}
                  className="flex-1 text-xs text-text-secondary border border-border-default rounded py-1.5 hover:bg-bg-tertiary"
                >
                  {t('common:actions.cancel')}
                </button>
                <button
                  onClick={handleFecConfirm}
                  disabled={isProcessing}
                  className="flex-1 text-xs font-medium bg-accent text-white rounded py-1.5 hover:bg-accent-hover disabled:opacity-40"
                >
                  {t('import.fec.confirm')}
                </button>
              </div>
            </div>
          )}

          {/* GeoJSON options step */}
          {pendingGeoJSON && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-text-primary">{t('import.geojson.optionsTitle')}</p>
              <GeoJSONOptionsPanel
                pending={pendingGeoJSON}
                labelField={geoJSONLabelField}
                onLabelFieldChange={setGeoJSONLabelField}
                fields={geoJSONFields}
                onFieldsChange={setGeoJSONFields}
                tag={geoJSONTag}
                onTagChange={setGeoJSONTag}
              />
              <div className="flex gap-2">
                <button
                  onClick={() => setPendingGeoJSON(null)}
                  className="flex-1 text-xs text-text-secondary border border-border-default rounded py-1.5 hover:bg-bg-tertiary"
                >
                  {t('common:actions.cancel')}
                </button>
                <button
                  onClick={handleGeoJSONConfirm}
                  disabled={isProcessing}
                  data-testid="geojson-import-confirm"
                  className="flex-1 text-xs font-medium bg-accent text-white rounded py-1.5 hover:bg-accent-hover disabled:opacity-40"
                >
                  {t('import.geojson.confirm')}
                </button>
              </div>
            </div>
          )}

          {/* Archive tabs to bring in */}
          {pendingZip && (
            <div className="space-y-2" data-testid="zip-tabs-step">
              <p className="text-xs font-medium text-text-primary">{t('importIntoCurrent.tabsTitle')}</p>
              <div className="max-h-60 overflow-y-auto space-y-1">
                {pendingZip.overview.tabs.map((tab) => (
                  <label key={tab.id} className="flex items-center gap-2 text-xs text-text-secondary">
                    <input
                      type="checkbox"
                      checked={zipTabIds.has(tab.id)}
                      onChange={(e) => setZipTabIds((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(tab.id); else next.delete(tab.id);
                        return next;
                      })}
                      className="rounded border-border-default"
                    />
                    <span className="flex-1 truncate text-text-primary">{tab.name || t('importIntoCurrent.untitledTab')}</span>
                    <span className="text-text-tertiary">{tab.count}</span>
                  </label>
                ))}
                {pendingZip.overview.unassignedCount > 0 && (
                  <label className="flex items-center gap-2 text-xs text-text-secondary">
                    <input
                      type="checkbox"
                      checked={zipUnassigned}
                      onChange={(e) => setZipUnassigned(e.target.checked)}
                      className="rounded border-border-default"
                    />
                    <span className="flex-1 truncate italic">{t('importIntoCurrent.unassigned')}</span>
                    <span className="text-text-tertiary">{pendingZip.overview.unassignedCount}</span>
                  </label>
                )}
              </div>
              <label className="flex items-center gap-2 text-xs text-text-secondary pt-1 border-t border-border-default">
                <input
                  type="checkbox"
                  checked={zipLinked}
                  onChange={(e) => setZipLinked(e.target.checked)}
                  data-testid="zip-tabs-linked"
                  className="rounded border-border-default"
                />
                {t('importIntoCurrent.includeLinked')}
              </label>
              {pendingZip.overview.reportSections > 0 && (
                <label className="flex items-center gap-2 text-xs text-text-secondary">
                  <input
                    type="checkbox"
                    checked={zipReport}
                    onChange={(e) => setZipReport(e.target.checked)}
                    data-testid="zip-tabs-report"
                    className="rounded border-border-default"
                  />
                  <span className="flex-1">{t('importIntoCurrent.includeReport')}</span>
                  <span className="text-text-tertiary">{pendingZip.overview.reportSections}</span>
                </label>
              )}
              <div className="flex flex-col gap-1 pt-1 border-t border-border-default" role="radiogroup" aria-label={t('importIntoCurrent.tabsTarget')}>
                {([true, false] as const).map((recreate) => (
                  <label key={String(recreate)} className="flex items-center gap-2 text-xs text-text-secondary">
                    <input
                      type="radio"
                      name="zip-tabs-target"
                      checked={zipRecreate === recreate}
                      onChange={() => setZipRecreate(recreate)}
                      data-testid={recreate ? 'zip-tabs-recreate' : 'zip-tabs-open-tab'}
                      className="border-border-default"
                    />
                    {t(recreate ? 'importIntoCurrent.recreateTabs' : 'importIntoCurrent.intoOpenTab')}
                  </label>
                ))}
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setPendingZip(null)}
                  className="flex-1 text-xs text-text-secondary border border-border-default rounded py-1.5 hover:bg-bg-tertiary"
                >
                  {t('common:actions.cancel')}
                </button>
                <button
                  onClick={handleZipConfirm}
                  disabled={isProcessing || (zipTabIds.size === 0 && !(zipUnassigned && pendingZip.overview.unassignedCount > 0))}
                  data-testid="zip-tabs-confirm"
                  className="flex-1 text-xs font-medium bg-accent text-white rounded py-1.5 hover:bg-accent-hover disabled:opacity-40"
                >
                  {t('importIntoCurrent.tabsConfirm')}
                </button>
              </div>
            </div>
          )}

          {/* Same zones as the import into a new dossier: file, mapping, CSV template */}
          {/* Import running: zone replaced by status and Cancel */}
          {importRunning && (
            <div className="w-full flex flex-col items-center gap-2 p-6 rounded border-2 border-dashed border-border-default bg-bg-secondary" data-testid="import-running">
              <Loader2 size={24} className="animate-spin text-text-tertiary" />
              <div className="text-sm font-medium text-text-primary">{t('import.importing')}</div>
              <ImportProgressLine className="text-xs text-text-secondary" />
              <div className="text-xs text-text-tertiary">{t('import.keepOpen')}</div>
              <button
                onClick={handleCancel}
                disabled={isCancelling}
                className="mt-1 px-3 py-1.5 text-sm font-medium rounded border border-border-default text-text-primary bg-bg-primary hover:bg-bg-tertiary disabled:opacity-50"
              >
                {isCancelling ? t('import.cancelling') : t('common:actions.cancel')}
              </button>
            </div>
          )}

          {!pendingFEC && !pendingGeoJSON && !pendingZip && !importRunning && (
            <>
              <ImportDropZone onClick={triggerFileSelect} busy={isProcessing} />
              {onOpenJsonMapping && <ImportMappingEntry onClick={() => { onClose(); onOpenJsonMapping(); }} />}
              <CsvTemplateCard onDownload={downloadCSVTemplate} />
            </>
          )}

          {error && (
            <div className="p-3 rounded bg-error/10 border border-error/30">
              <div className="flex items-center gap-2">
                <AlertCircle size={16} className="text-error" />
                <span className="text-sm text-error">{error}</span>
              </div>
              {moveOffered && moveOpen.available && (
                <button
                  type="button"
                  onClick={() => moveOpen.move(onClose)}
                  data-testid="import-current-move-storage"
                  className="mt-2 text-xs text-accent hover:underline"
                >
                  {t('importJsonMapping.moveDossier')}
                </button>
              )}
            </div>
          )}
        </div>
      </DialogFrame>
      {sheetPicker}
    </>
  );
}
