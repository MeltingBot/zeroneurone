import { useState, useCallback, useRef, useId } from 'react';
import { reportExportProgress, withExportProgress, yieldForPaint } from '../../services/exportProgress';
import { useDossierMass } from '../../hooks/useDossierMass';
import { useTranslation } from 'react-i18next';
import { X, FileSpreadsheet, FileArchive, Image, Eye, EyeOff, Network, NotebookText, Copy, Check } from 'lucide-react';
import { exportService, type CSVExportOptions, type ExportFormat, type ExportedFile } from '../../services/exportService';
import { sha256Hex } from '../../services/archiveIntegrity';
import type { ANXExportOptions } from '../../services/exportANX';
import { buildSVGExport, computeNodeLayout, firstFileDrawn, mediaImageHeight } from '../../services/svgExportService';
import { buildPrintHtml, pageSize, printHtml, printImageDataUrl, printPixelsPerUnit, svgSize, PAPER_SIZES, type PaperOrientation, type PaperSize } from '../../services/printExportService';
import { scaleElementsByDegree } from '../../utils/degreeSize';
import { fileService } from '../../services/fileService';
import { reportRepository, tabRepository } from '../../db/repositories';
import { storage } from '../../db/storage';
import { useDossierStore, useQueryStore, useUIStore, toast } from '../../stores';
import { redactExport, REDACTED_FILE_BASE } from '../../utils/redactExport';
import { useDialogA11y } from '../../hooks/useDialogA11y';
import { DialogFrame } from '../common/DialogFrame';
import { isExportedNode, isExportedRedactedNode, withLayersAt } from '../canvas/overview/exportLayers';
import { emitExport } from '../../plugins/pluginEventBus';
import { usePlugins } from '../../plugins/usePlugins';
import { useEncryptionStore } from '../../stores/encryptionStore';
import { downloadBlob } from '../../utils/download';
import { useShallow } from 'zustand/react/shallow';
import { displayedIcon, elementIconColor, iconSvgMarkup } from '../../utils/elementIcon';
import type { Element } from '../../types';

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type CategoryId = 'backup' | 'graph' | 'data' | 'notes' | 'image';
type FormatId = ExportFormat | 'png' | 'svg' | 'pdf' | 'datalake' | 'datalakeParquet';

/** The formats of the DataLake alone: offered only when the dossier has one */
const isDataLakeFormat = (id: FormatId) => id === 'datalake' || id === 'datalakeParquet';

/** Formats by use, in the order of the user documentation. */
const CATEGORIES: { id: CategoryId; icon: typeof FileArchive; formats: { id: FormatId; ext: string }[] }[] = [
  { id: 'backup', icon: FileArchive, formats: [
    { id: 'zip', ext: '.zip' },
    { id: 'datalake', ext: '.zip' },
    { id: 'json', ext: '.json' },
  ] },
  { id: 'graph', icon: Network, formats: [
    { id: 'graphml', ext: '.graphml' },
    { id: 'gexf', ext: '.gexf' },
    { id: 'gml', ext: '.gml' },
    { id: 'dot', ext: '.dot' },
    { id: 'anx', ext: '.anx' },
  ] },
  { id: 'data', icon: FileSpreadsheet, formats: [
    { id: 'csv', ext: '.csv' },
    { id: 'geojson', ext: '.geojson' },
    { id: 'datalakeParquet', ext: '.zip' },
  ] },
  { id: 'notes', icon: NotebookText, formats: [
    { id: 'obsidian', ext: '.zip' },
  ] },
  { id: 'image', icon: Image, formats: [
    { id: 'png', ext: '.png' },
    { id: 'svg', ext: '.svg' },
    { id: 'pdf', ext: '.pdf' },
  ] },
];

const PNG_SCALES = [1, 2, 3, 4] as const;
const PNG_SCALE_KEYS: Record<number, string> = { 1: '1x', 2: '2x', 3: '3x', 4: '4x' };
/** Last format chosen, per viewer: the modal reopens on it. */
const LAST_FORMAT_KEY = 'zn.export.lastFormat';
/** Last sheet size chosen for the PDF, per viewer. */
const LAST_PAPER_KEY = 'zn.export.lastPaper';
const PAPER_ORIENTATIONS: PaperOrientation[] = ['auto', 'portrait', 'landscape'];

function readLastPaper(): PaperSize {
  try {
    const saved = localStorage.getItem(LAST_PAPER_KEY);
    if (saved && (PAPER_SIZES as string[]).includes(saved)) return saved as PaperSize;
  } catch {
    // Storage unavailable: default size
  }
  return 'A4';
}

function readLastFormat(): { category: CategoryId; format: FormatId } {
  try {
    const saved = localStorage.getItem(LAST_FORMAT_KEY);
    const category = CATEGORIES.find((c) => c.formats.some((f) => f.id === saved));
    if (category && saved) return { category: category.id, format: saved as FormatId };
  } catch {
    // Storage unavailable: start on the first format
  }
  return { category: 'backup', format: 'zip' };
}

export function ExportModal({ isOpen, onClose }: ExportModalProps) {
  const { t, i18n } = useTranslation('modals');
  const [isProcessing, setIsProcessing] = useState(false);
  const [category, setCategory] = useState<CategoryId>(() => readLastFormat().category);
  const [format, setFormat] = useState<FormatId>(() => readLastFormat().format);
  // Encrypted from the start for the DataLake in Parquet when ZN's storage is (its rows leave it in clear otherwise)
  const [zipEncrypted, setZipEncrypted] = useState(() => readLastFormat().format === 'datalakeParquet' && useEncryptionStore.getState().isEnabled);
  const [zipIntegrity, setZipIntegrity] = useState(true);
  const [obsidianByTag, setObsidianByTag] = useState(true);
  const [jsonCompact, setJsonCompact] = useState(false);
  const [pngScale, setPngScale] = useState(2);
  const [pngTransparent, setPngTransparent] = useState(false);
  const [paper, setPaper] = useState<PaperSize>(readLastPaper);
  const [orientation, setOrientation] = useState<PaperOrientation>('auto');
  const [csvContent, setCsvContent] = useState<NonNullable<CSVExportOptions['content']>>('all');
  const [csvDelimiter, setCsvDelimiter] = useState<NonNullable<CSVExportOptions['delimiter']>>(',');
  const [csvExcel, setCsvExcel] = useState(false);
  // ANX: the images of the elements, and "Show on chart" for the properties shown
  const [anxImages, setAnxImages] = useState(true);
  const [anxShownProperties, setAnxShownProperties] = useState(true);
  const [anxRoutes, setAnxRoutes] = useState(true);
  const [zipPassword, setZipPassword] = useState('');
  const [zipPasswordConfirm, setZipPasswordConfirm] = useState('');
  const [showZipPassword, setShowZipPassword] = useState(false);
  // Redacted export: on by default while the dossier is shown anonymised
  const [redact, setRedact] = useState(() => useUIStore.getState().anonymousMode);
  const [confirmRedact, setConfirmRedact] = useState(false);
  // Above the graph (SVG, PDF): its title (the dossier's name, none when redacted), the date, a note; the legend under it
  const [headTitleOn, setHeadTitleOn] = useState(() => !useUIStore.getState().anonymousMode);
  const [headTitle, setHeadTitle] = useState(() => useDossierStore.getState().currentDossier?.name ?? '');
  const [headDateOn, setHeadDateOn] = useState(true);
  const [headNote, setHeadNote] = useState('');
  const [legendOn, setLegendOn] = useState(() => !!useDossierStore.getState().currentDossier?.options?.showLegend);
  // Fingerprint of the archive just downloaded, shown until closed
  const [exportedFile, setExportedFile] = useState<ExportedFile | null>(null);
  const [fingerprintCopied, setFingerprintCopied] = useState(false);

  const { currentDossier, elements, links, comments } = useDossierStore(useShallow((s) => ({ currentDossier: s.currentDossier, elements: s.elements, links: s.links, comments: s.comments })));
  // The dossier's DataLake: its own export, and left out of the dossier ZIP unless asked
  const hasDataLake = !!useDossierMass(currentDossier?.id);
  const [withDataLake, setWithDataLake] = useState(false);
  // Plugin data with a box of its own (ZIP): as ticked here, else as the plugin says
  const optionHooks = usePlugins('export:hooks').filter((hook) => hook.option);
  const [hookTicks, setHookTicks] = useState<Record<string, boolean>>({});
  const optionalHooks = Object.fromEntries(optionHooks.map((hook) => [hook.name, hookTicks[hook.name] ?? hook.option?.checked ?? false]));

  const handleExport = useCallback(async (format: ExportFormat, obsidianFolderByTag?: boolean, csvOptions?: CSVExportOptions, anxOptions?: ANXExportOptions) => {
    if (!currentDossier) return;

    setIsProcessing(true);
    try {
      // Fetch assets, report and tabs for ZIP/JSON export
      // The archive formats carry the files and the report (progress shown meanwhile)
      let assets: Awaited<ReturnType<typeof fileService.getAssetsByDossier>> | undefined;
      let report: Awaited<ReturnType<typeof reportRepository.getByDossierWithYDoc>> | undefined;
      if (format === 'zip' || format === 'obsidian') {
        assets = await fileService.getAssetsByDossier(currentDossier.id);
        // Use getByDossierWithYDoc to check both Dexie and Y.Doc storage
        report = await reportRepository.getByDossierWithYDoc(currentDossier.id);
      } else if (format === 'anx' && anxOptions?.images !== false) {
        // ANX carries the image of each element as the icon of its entity
        assets = await fileService.getAssetsByDossier(currentDossier.id);
      }
      const includeStructure = format === 'zip' || format === 'json';
      const tabs = includeStructure || format === 'obsidian'
        ? await tabRepository.getByDossier(currentDossier.id)
        : undefined;
      const views = includeStructure
        ? await storage().dossier(currentDossier.id).views.all()
        : undefined;
      const queries = includeStructure
        ? await storage().dossier(currentDossier.id).savedQueries.all()
        : undefined;
      const queryHistory = includeStructure
        ? useQueryStore.getState().recentQueries
        : undefined;
      const exportComments = includeStructure ? comments : undefined;

      const obsidianLabels = format === 'obsidian'
        ? {
            elementsFolder: t('export.obsidian.elementsFolder'),
            canvasFolder: t('export.obsidian.canvasFolder'),
            reportFolder: t('export.obsidian.reportFolder'),
            relations: t('export.obsidian.relations'),
            events: t('export.obsidian.events'),
            members: t('export.obsidian.members'),
            attachments: t('export.obsidian.attachments'),
            canvases: t('export.obsidian.canvases'),
            elements: t('export.obsidian.elements'),
            report: t('export.obsidian.report'),
            related: t('export.obsidian.related'),
            untitled: t('export.obsidian.untitled'),
          }
        : undefined;

      const build = () => exportService.exportDossier(format, currentDossier, elements, links, assets, report, tabs, views, queries, queryHistory, exportComments, obsidianLabels, obsidianFolderByTag, csvOptions, anxOptions, redact, jsonCompact, zipIntegrity, withDataLake && hasDataLake, optionalHooks);
      const exported = await (format === 'zip' || format === 'obsidian' ? withExportProgress(build) : build());
      toast.success(t('export.successFormat', { format: format.toUpperCase() }));
      if (exported) setExportedFile(exported);
      else onClose();
    } catch {
      toast.error(t('export.error'));
    } finally {
      setIsProcessing(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- optionalHooks: a new object each render, read when exporting
  }, [currentDossier, elements, links, comments, redact, jsonCompact, zipIntegrity, withDataLake, hasDataLake, hookTicks, onClose, t]);

  const handleExportEncryptedZip = useCallback(async () => {
    if (!currentDossier || zipPassword.length < 1) return;
    setIsProcessing(true);
    try {
      const assets = await fileService.getAssetsByDossier(currentDossier.id);
      const report = await reportRepository.getByDossierWithYDoc(currentDossier.id);
      const tabs = await tabRepository.getByDossier(currentDossier.id);
      const views = await storage().dossier(currentDossier.id).views.all();
      const queries = await storage().dossier(currentDossier.id).savedQueries.all();
      const queryHistory = useQueryStore.getState().recentQueries;
      const input = { dossier: currentDossier, elements, links, assets, report, tabs, views, queries, queryHistory, comments };
      const data = redact ? redactExport(input) : input;

      const encBlob = await withExportProgress(() => exportService.exportToEncryptedZip(
        zipPassword,
        data.dossier,
        data.elements,
        data.links,
        data.assets ?? [],
        data.report,
        data.tabs,
        data.views,
        data.queries,
        data.queryHistory,
        data.comments,
        { pluginHooks: !redact, imported: withDataLake && hasDataLake && !redact, integrity: zipIntegrity, optionalHooks },
      ));

      const now = new Date();
      const timestamp = `${now.toISOString().slice(0, 10)}_${now.toTimeString().slice(0, 8).replace(/:/g, '-')}`;
      const baseName = `${redact ? REDACTED_FILE_BASE : currentDossier.name.replace(/[^a-z0-9]/gi, '_')}_${timestamp}`;
      downloadBlob(encBlob, `${baseName}.znzip`);
      emitExport('znzip', redact ? { redacted: true } : undefined, currentDossier.id);

      toast.success(t('export.zip.success'));
      setZipPassword('');
      setZipPasswordConfirm('');
      const sha256 = await sha256Hex(encBlob).catch(() => null);
      if (sha256) setExportedFile({ filename: `${baseName}.znzip`, sha256 });
      else onClose();
    } catch {
      toast.error(t('export.error'));
    } finally {
      setIsProcessing(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- optionalHooks: a new object each render, read when exporting
  }, [currentDossier, elements, links, comments, zipPassword, redact, zipIntegrity, withDataLake, hasDataLake, hookTicks, onClose, t]);

  /** The DataLake as Parquet (its elements, its links) in a ZIP, encrypted with the password when asked (never redacted) */
  const handleExportDataLakeParquet = useCallback(async () => {
    if (!currentDossier) return;
    setIsProcessing(true);
    try {
      const [{ withExistingDossierBase }, { dataLakeToParquet }, { standardZip }] = await Promise.all([
        import('../../db/storageSelect'), import('../../services/dataLakeParquet'), import('../../services/encryption/standardZip'),
      ]);
      const blob = await withExportProgress(async () => {
        const files = await withExistingDossierBase(currentDossier.id, (base) => dataLakeToParquet(base, async (done, total) => {
          reportExportProgress('data', done, total);
          await yieldForPaint();
        }));
        if (!files || (!files.elements && !files.links)) return null;
        // A standard ZIP, AES-256 with the password: opened outside ZN (7-Zip…), for DuckDB or pandas
        if (zipEncrypted) reportExportProgress('encrypt', 0, 1);
        await yieldForPaint();
        return standardZip([
          ...(files.elements ? [{ name: 'elements.parquet', blob: files.elements }] : []),
          ...(files.links ? [{ name: 'links.parquet', blob: files.links }] : []),
        ], zipEncrypted ? zipPassword : undefined);
      });
      if (!blob) {
        toast.error(t('export.error'));
        return;
      }
      const now = new Date();
      const timestamp = `${now.toISOString().slice(0, 10)}_${now.toTimeString().slice(0, 8).replace(/:/g, '-')}`;
      downloadBlob(blob, `${currentDossier.name.replace(/[^a-z0-9]/gi, '_')}_datalake_parquet_${timestamp}.zip`);
      emitExport('datalakeParquet', zipEncrypted ? { encrypted: true } : undefined, currentDossier.id);
      toast.success(t('export.successFormat', { format: 'Parquet' }));
      setZipPassword('');
      setZipPasswordConfirm('');
      onClose();
    } catch (err) {
      console.error('[ExportModal] DataLake to Parquet:', err);
      toast.error(t('export.error'));
    } finally {
      setIsProcessing(false);
    }
  }, [currentDossier, zipEncrypted, zipPassword, onClose, t]);

  /** The DataLake alone, encrypted with the password when asked (never redacted: the export is blocked then) */
  const handleExportDataLake = useCallback(async () => {
    if (!currentDossier) return;
    setIsProcessing(true);
    try {
      const [{ withExistingDossierBase }, { exportDataLake }, { massDocCount }] = await Promise.all([import('../../db/storageSelect'), import('../../services/dataLakeArchive'), import('../../services/massArchive')]);
      const blob = await withExportProgress(async () => {
        const zip = await withExistingDossierBase(currentDossier.id, async (base) => {
          const total = await massDocCount(base);
          return exportDataLake(base, currentDossier.name, async (docs) => {
            reportExportProgress('data', docs, total);
            await yieldForPaint();
          });
        });
        if (!zip || !zipEncrypted) return zip;
        reportExportProgress('encrypt', 0, 1);
        await yieldForPaint();
        const { encryptZip } = await import('../../services/encryption/zipEncryption');
        return new Blob([await encryptZip(zip, zipPassword)], { type: 'application/octet-stream' });
      });
      if (!blob) {
        toast.error(t('export.error'));
        return;
      }
      const now = new Date();
      const timestamp = `${now.toISOString().slice(0, 10)}_${now.toTimeString().slice(0, 8).replace(/:/g, '-')}`;
      downloadBlob(blob, `${currentDossier.name.replace(/[^a-z0-9]/gi, '_')}_datalake_${timestamp}.${zipEncrypted ? 'znzip' : 'zip'}`);
      emitExport('datalake', zipEncrypted ? { encrypted: true } : undefined, currentDossier.id);
      toast.success(t('export.successFormat', { format: 'DataLake' }));
      setZipPassword('');
      setZipPasswordConfirm('');
      onClose();
    } catch {
      toast.error(t('export.error'));
    } finally {
      setIsProcessing(false);
    }
  }, [currentDossier, zipEncrypted, zipPassword, onClose, t]);

  const handleExportPng = useCallback(async (scale: number) => {
    if (!currentDossier) return;

    setIsProcessing(true);
    // Redacted: the canvas drawn anonymised for the time of the capture, media left out
    const ui = useUIStore.getState();
    const shown = { anonymousMode: ui.anonymousMode, hideMedia: ui.hideMedia };
    try {
      const element = document.querySelector('[data-report-capture="canvas"]') as HTMLElement;
      if (!element) {
        toast.error(t('export.canvasNotFound'));
        return;
      }

      // Dynamic import html-to-image (better SVG support than html2canvas)
      const { toPng } = await import('html-to-image');

      if (redact) {
        useUIStore.setState({ anonymousMode: true, hideMedia: true });
        // Two frames: React commits the anonymised nodes, then the browser paints them
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }

      // Canvas layers (overview, links beyond React Flow's cap) redrawn at the output ratio
      // Without grid or minimap: the graph alone, on white or transparent
      const dataUrl = await withLayersAt(scale, () => toPng(element, {
        backgroundColor: pngTransparent ? undefined : '#ffffff',
        filter: redact ? isExportedRedactedNode : isExportedNode,
        pixelRatio: scale, // Higher pixel ratio = higher resolution output
        skipFonts: true, // Skip font embedding to avoid errors
      }));

      // Download the PNG
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = `${redact ? REDACTED_FILE_BASE : currentDossier.name.replace(/[^a-zA-Z0-9]/g, '_')}_canvas_${scale}x.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      emitExport('png', redact ? { scale, redacted: true } : { scale }, currentDossier.id);
      toast.success(t('export.successFormat', { format: `PNG (${scale}x)` }));
      onClose();
    } catch (err) {
      console.error('PNG export failed:', err);
      toast.error(t('export.errorPng'));
    } finally {
      if (redact) useUIStore.setState(shown);
      setIsProcessing(false);
    }
  }, [currentDossier, pngTransparent, redact, onClose, t]);

  /**
   * The graph as vector SVG, drawn as on the canvas (redacted when asked).
   * With `pixelsPerUnit`, the images of the elements come from their original
   * files at that resolution instead of the 200 px thumbnails (print).
   */
  const buildCanvasSvg = useCallback(async (background?: string | null, pixelsPerUnit?: number) => {
    if (!currentDossier) return '';
    // Fetch assets to embed media thumbnails in SVG nodes (none in a redacted export)
    const assets = redact ? [] : await fileService.getAssetsByDossier(currentDossier.id);
    const assetDataUrls = new Map<string, string>();
    for (const asset of assets) {
      if (asset.thumbnailDataUrl) {
        assetDataUrls.set(asset.id, asset.thumbnailDataUrl);
      }
    }

    const data = redact ? redactExport({ dossier: currentDossier, elements, links }) : { elements, links };
    const settings = currentDossier.settings;
    // Drawn as its media or icon: the square footprint of an image, as on the canvas
    const drawnAsImage = (el: Element) => firstFileDrawn(el, assetDataUrls) || displayedIcon(el, settings?.showTagIcons) !== null;
    // Drawn as on the canvas: larger with more links when the option is on
    const shownElements = currentDossier.settings?.sizeByDegree
      ? scaleElementsByDegree(data.elements, data.links, drawnAsImage)
      : data.elements;
    if (pixelsPerUnit) {
      // Largest frame each image is drawn in on the sheet, in print pixels
      const { dimensions } = computeNodeLayout(shownElements, drawnAsImage);
      const frames = new Map<string, { width: number; height: number }>();
      for (const el of shownElements) {
        const assetId = el.assetIds?.[0];
        const dims = dimensions.get(el.id);
        if (!assetId || !dims || !assetDataUrls.has(assetId)) continue;
        const frame = frames.get(assetId);
        frames.set(assetId, {
          width: Math.max(frame?.width ?? 0, Math.ceil(dims.width * pixelsPerUnit)),
          height: Math.max(frame?.height ?? 0, Math.ceil(mediaImageHeight(dims.height) * pixelsPerUnit)),
        });
      }
      const byId = new Map(assets.map((a) => [a.id, a]));
      for (const [assetId, frame] of frames) {
        const asset = byId.get(assetId);
        if (!asset) continue;
        try {
          const url = await printImageDataUrl(await fileService.getAssetFile(asset), frame);
          if (url) assetDataUrls.set(assetId, url);
        } catch (err) {
          // Unreadable file: its thumbnail stays
          console.warn('Print image unavailable:', asset.filename, err);
        }
      }
    }
    return buildSVGExport(shownElements, data.links, {
      // Same default as the canvas
      linkAnchorMode: settings?.linkAnchorMode ?? 'manual',
      linkCurveMode: settings?.linkCurveMode ?? 'curved',
      linkJumps: settings?.linkJumps,
      assetDataUrls: assetDataUrls.size > 0 ? assetDataUrls : undefined,
      drawnAsImage,
      linkLabelWrap: currentDossier.options?.linkLabelWrap,
      linkMultiplicity: settings?.linkMultiplicity,
      // A redacted drawing writes no dates on the links, as the anonymous mode of the canvas
      linkDatesLanguage: settings?.showLinkDates && !redact ? i18n.language : undefined,
      background,
      // The legend when asked (on by default when the canvas shows it)
      legend: legendOn && currentDossier.legend?.length
        ? { title: i18n.t('pages:dossier.legend.title'), entries: currentDossier.legend }
        : undefined,
      header: {
        ...(headTitleOn && !redact && headTitle.trim() ? { title: headTitle.trim() } : {}),
        ...(headDateOn ? { date: new Date().toLocaleString(i18n.language, { dateStyle: 'long', timeStyle: 'short' }) } : {}),
        ...(headNote.trim() ? { note: headNote } : {}),
      },
      // As on the canvas: elements drawn as their icon when the option is on
      iconMarkup: settings?.showTagIcons
        ? (el, size) => {
          const name = displayedIcon(el, true);
          return name ? iconSvgMarkup(name, elementIconColor(el, false), size) : null;
        }
        : undefined,
    });
  }, [currentDossier, elements, links, redact, i18n, legendOn, headTitleOn, headTitle, headDateOn, headNote]);

  const handleExportSvg = useCallback(async () => {
    if (!currentDossier) return;

    setIsProcessing(true);
    try {
      const svgString = await buildCanvasSvg();
      const baseName = redact ? REDACTED_FILE_BASE : currentDossier.name.replace(/[^a-zA-Z0-9]/g, '_');
      exportService.download(svgString, `${baseName}_canvas.svg`, 'image/svg+xml');
      emitExport('svg', redact ? { redacted: true } : undefined, currentDossier.id);
      toast.success(t('export.successFormat', { format: 'SVG' }));
      onClose();
    } catch (err) {
      console.error('SVG export failed:', err);
      toast.error(t('export.error'));
    } finally {
      setIsProcessing(false);
    }
  }, [currentDossier, buildCanvasSvg, redact, onClose, t]);

  // Printed from the browser: "Save as PDF" in its dialog writes the file
  const handleExportPdf = useCallback(async () => {
    if (!currentDossier) return;

    setIsProcessing(true);
    try {
      // On white paper: no canvas-coloured fill over the whole sheet. A first
      // draw gives the scale on the sheet, the images are then sized for it
      const draft = await buildCanvasSvg(null);
      const svgString = await buildCanvasSvg(null, printPixelsPerUnit(draft, { paper, orientation }));
      const baseName = redact ? REDACTED_FILE_BASE : currentDossier.name.replace(/[^a-zA-Z0-9]/g, '_');
      await printHtml(buildPrintHtml(svgString, { paper, orientation, title: `${baseName}_canvas_${paper}` }));
      // Sent once the print window closes, printed or not: the browser does not tell
      const sheet = pageSize(paper, orientation, svgSize(svgString));
      const meta = { paper, orientation: sheet.width > sheet.height ? 'landscape' : 'portrait' };
      emitExport('pdf', redact ? { ...meta, redacted: true } : meta, currentDossier.id);
      onClose();
    } catch (err) {
      console.error('PDF export failed:', err);
      toast.error(t('export.error'));
    } finally {
      setIsProcessing(false);
    }
  }, [currentDossier, buildCanvasSvg, paper, orientation, redact, onClose, t]);

  const titleId = useId();
  const confirmRef = useRef<HTMLDivElement>(null);
  const confirmTitleId = useId();
  const closeConfirm = useCallback(() => setConfirmRedact(false), []);
  useDialogA11y(isOpen && confirmRedact, confirmRef, closeConfirm);
  // The fingerprint shown belongs to this opening of the modal only
  const close = useCallback(() => {
    setExportedFile(null);
    setFingerprintCopied(false);
    onClose();
  }, [onClose]);
  const copyFingerprint = () => {
    if (!exportedFile) return;
    navigator.clipboard.writeText(exportedFile.sha256).then(() => setFingerprintCopied(true), () => {});
  };

  if (!isOpen) return null;

  const formats = (CATEGORIES.find((c) => c.id === category)?.formats ?? []).filter((f) => !isDataLakeFormat(f.id) || hasDataLake);
  // A DataLake format remembered from another dossier: the first of its category in a dossier without one
  const shownFormat: FormatId = isDataLakeFormat(format) && !hasDataLake ? (format === 'datalake' ? 'zip' : 'csv') : format;
  const archive = shownFormat === 'zip' || isDataLakeFormat(shownFormat);
  const passwordsMismatch = zipPasswordConfirm !== '' && zipPassword !== zipPasswordConfirm;
  const needsPassword = archive && zipEncrypted && (!zipPassword || zipPassword !== zipPasswordConfirm);
  // The DataLake is never redacted: its export waits for the box to be unchecked
  const dataLakeRedacted = isDataLakeFormat(shownFormat) && redact;
  const canExport = !isProcessing && !!currentDossier && !needsPassword && !dataLakeRedacted;

  const chooseFormat = (id: FormatId) => {
    setFormat(id);
    if (id === 'datalakeParquet' && useEncryptionStore.getState().isEnabled) setZipEncrypted(true);
    try { localStorage.setItem(LAST_FORMAT_KEY, id); } catch { /* per-viewer convenience only */ }
  };
  const choosePaper = (size: PaperSize) => {
    setPaper(size);
    try { localStorage.setItem(LAST_PAPER_KEY, size); } catch { /* per-viewer convenience only */ }
  };
  const chooseCategory = (id: CategoryId) => {
    setCategory(id);
    const first = CATEGORIES.find((c) => c.id === id)?.formats[0];
    if (first && !CATEGORIES.find((c) => c.id === id)?.formats.some((f) => f.id === format)) chooseFormat(first.id);
  };

  // Excel opens a CSV with the list separator of its locale: comma in
  // English, semicolon in the other interface languages (decimal comma)
  const toggleCsvExcel = (on: boolean) => {
    setCsvExcel(on);
    if (on) setCsvDelimiter(i18n.language.startsWith('en') ? ',' : ';');
  };

  const runExport = (confirmed = false) => {
    if (!canExport) return;
    setExportedFile(null);
    setFingerprintCopied(false);
    // A redacted export is confirmed first: unchecking the box by mistake is easy to miss
    if (redact && !confirmed) {
      setConfirmRedact(true);
      return;
    }
    setConfirmRedact(false);
    switch (shownFormat) {
      case 'datalake': return handleExportDataLake();
      case 'datalakeParquet': return handleExportDataLakeParquet();
      case 'png': return handleExportPng(pngScale);
      case 'svg': return handleExportSvg();
      case 'pdf': return handleExportPdf();
      case 'zip': return zipEncrypted ? handleExportEncryptedZip() : handleExport('zip');
      case 'obsidian': return handleExport('obsidian', obsidianByTag);
      case 'csv': return handleExport('csv', undefined, { content: csvContent, delimiter: csvDelimiter, excel: csvExcel });
      case 'anx': return handleExport('anx', undefined, undefined, { images: anxImages, shownProperties: anxShownProperties, routes: anxRoutes });
      default: return handleExport(shownFormat);
    }
  };

  const sectionTitle = 'text-xs text-text-secondary font-medium uppercase tracking-wider';
  const input = 'w-full px-2 py-1.5 text-sm rounded border bg-bg-primary text-text-primary focus:outline-none sketchy-border';

  /** Small toggle buttons for a short choice (resolution, separator). */
  const segmented = <V extends string | number>(value: V, options: { value: V; label: string; title?: string }[], onChange: (v: V) => void) => (
    <div className="flex gap-1">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          onClick={() => onChange(o.value)}
          aria-pressed={value === o.value}
          title={o.title}
          className={`px-2.5 py-1 text-sm rounded border transition-colors ${
            value === o.value
              ? 'border-accent bg-accent/10 text-accent'
              : 'border-border-default text-text-primary hover:bg-bg-secondary'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
  /** A checkbox row; `ext`: the file extension it gives, shown as on the format rows */
  const checkbox = (checked: boolean, onChange: (v: boolean) => void, label: string, ext?: string) => (
    <label className="flex items-center gap-2 text-sm text-text-primary cursor-pointer">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-[var(--color-accent)]"
      />
      {label}
      {ext ? <span className="text-xs font-mono text-text-tertiary">{ext}</span> : null}
    </label>
  );
  const fieldLabel = 'w-24 shrink-0 text-xs font-medium text-text-primary';

  /** A radio row: label, optional extension, optional hint. */
  const choice = (name: string, checked: boolean, onSelect: () => void, label: string, ext?: string, hint?: string) => (
    <label
      key={label}
      className={`flex items-start gap-3 px-3 py-2 rounded border cursor-pointer transition-colors ${
        checked ? 'border-accent bg-accent/5' : 'border-border-default hover:bg-bg-secondary'
      }`}
    >
      <input type="radio" name={name} checked={checked} onChange={onSelect} className="mt-0.5 accent-[var(--color-accent)]" />
      <span className="flex-1 min-w-0">
        <span className="flex items-baseline justify-between gap-2">
          <span className="text-sm text-text-primary">{label}</span>
          {ext && <span className="text-xs font-mono text-text-tertiary">{ext}</span>}
        </span>
        {hint && <span className="block text-xs text-text-tertiary">{hint}</span>}
      </span>
    </label>
  );

  return (
    <>
      <DialogFrame
        onClose={close}
        layer="z-[1000]"
        labelledBy={titleId}
        className="w-[calc(100vw-2rem)] max-w-3xl h-[min(560px,calc(100dvh-2rem))] bg-bg-primary sketchy-border-soft modal-shadow flex flex-col"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-default">
          <div className="min-w-0">
            <h2 id={titleId} className="text-sm font-semibold text-text-primary">
              {t('export.title')}
            </h2>
            <p className="text-xs text-text-tertiary truncate">
              {t('export.description', {
                name: currentDossier?.name,
                elements: elements.length,
                links: links.length,
              })}
            </p>
          </div>
          <button
            onClick={close}
            aria-label={t('common:actions.close')}
            className="p-1 text-text-tertiary hover:text-text-primary rounded"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex flex-col sm:flex-row flex-1 min-h-0">
          {/* Categories */}
          <nav
            aria-label={t('export.format')}
            className="flex sm:flex-col gap-0.5 p-2 shrink-0 sm:w-44 overflow-x-auto border-b sm:border-b-0 sm:border-r border-border-default bg-bg-secondary"
          >
            {CATEGORIES.map((c) => {
              const Icon = c.icon;
              const active = c.id === category;
              return (
                <button
                  key={c.id}
                  onClick={() => chooseCategory(c.id)}
                  aria-current={active ? 'true' : undefined}
                  className={`flex items-center gap-2 px-2 py-1.5 text-sm rounded whitespace-nowrap text-left transition-colors ${
                    active
                      ? 'bg-bg-primary text-text-primary border border-border-default'
                      : 'text-text-secondary hover:bg-bg-tertiary border border-transparent'
                  }`}
                >
                  <Icon size={16} className="shrink-0" />
                  {t(`export.categories.${c.id}`)}
                </button>
              );
            })}
          </nav>

          {/* Formats and options */}
          <div className="flex-1 min-w-0 overflow-y-auto p-4 space-y-4">
            <div role="radiogroup" aria-label={t(`export.categories.${category}`)} className="space-y-1.5">
              {formats.map((f) => choice(
                'export-format',
                f.id === shownFormat,
                () => chooseFormat(f.id),
                t(`export.formats.${f.id}`),
                (f.id === 'zip' || f.id === 'datalake') && zipEncrypted ? '.znzip' : f.ext,
                t(`export.formats.${f.id}Desc`),
              ))}
            </div>

            {archive && (
              <div className="space-y-2">
                <div className={sectionTitle}>{t('export.optionsTitle')}</div>
                {shownFormat === 'zip' && hasDataLake && !redact ? checkbox(withDataLake, setWithDataLake, t('export.zip.withDataLake')) : null}
                {dataLakeRedacted ? <p className="text-xs text-error" data-testid="export-datalake-redacted">{t('export.dataLakeRedacted')}</p> : null}
                {shownFormat === 'zip' && !redact ? optionHooks.map((hook) => (
                  <div key={hook.name}>
                    {checkbox(optionalHooks[hook.name], (on) => setHookTicks((ticks) => ({ ...ticks, [hook.name]: on })), hook.option!.label())}
                  </div>
                )) : null}
                {checkbox(zipEncrypted, setZipEncrypted, t('export.zip.encrypt'), shownFormat === 'datalakeParquet' ? '.zip AES' : '.znzip')}
                {zipEncrypted && (
                  <div className="space-y-2 pl-6">
                    <div className="relative">
                      <input
                        autoFocus
                        type={showZipPassword ? 'text' : 'password'}
                        value={zipPassword}
                        onChange={(e) => setZipPassword(e.target.value)}
                        placeholder={t('export.zip.password')}
                        aria-label={t('export.zip.password')}
                        className={`${input} pr-8 border-border-default focus:border-accent`}
                        autoComplete="new-password"
                      />
                      <button
                        type="button"
                        onClick={() => setShowZipPassword((v) => !v)}
                        aria-label={t('export.zip.password')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-secondary"
                      >
                        {showZipPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                    <input
                      type={showZipPassword ? 'text' : 'password'}
                      value={zipPasswordConfirm}
                      onChange={(e) => setZipPasswordConfirm(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') runExport(); }}
                      placeholder={t('export.zip.confirm')}
                      aria-label={t('export.zip.confirm')}
                      className={`${input} ${passwordsMismatch ? 'border-error' : 'border-border-default focus:border-accent'}`}
                      autoComplete="new-password"
                    />
                    {passwordsMismatch && <p className="text-xs text-error">{t('export.zip.mismatch')}</p>}
                  </div>
                )}
                {checkbox(zipIntegrity, setZipIntegrity, t('export.zip.integrity'))}
              </div>
            )}

            {format === 'json' && (
              <div className="space-y-2">
                <div className={sectionTitle}>{t('export.optionsTitle')}</div>
                {checkbox(jsonCompact, setJsonCompact, t('export.json.compact'))}
              </div>
            )}

            {format === 'obsidian' && (
              <div className="space-y-2">
                <div className={sectionTitle}>{t('export.optionsTitle')}</div>
                <div role="radiogroup" className="space-y-1.5">
                  {choice('export-obsidian', obsidianByTag, () => setObsidianByTag(true), t('export.obsidian.folderByTag'))}
                  {choice('export-obsidian', !obsidianByTag, () => setObsidianByTag(false), t('export.obsidian.folderFlat'))}
                </div>
              </div>
            )}

            {format === 'csv' && (
              <div className="space-y-3">
                <div className={sectionTitle}>{t('export.optionsTitle')}</div>
                <div className="flex items-center gap-3">
                  <span className={fieldLabel}>{t('export.csv.content')}</span>
                  {segmented(csvContent, [
                    { value: 'all', label: t('export.csv.all') },
                    { value: 'elements', label: t('export.csv.elements') },
                    { value: 'links', label: t('export.csv.links') },
                  ], setCsvContent)}
                </div>
                <div className="flex items-center gap-3">
                  <span className={fieldLabel}>{t('export.csv.separator')}</span>
                  {segmented(csvDelimiter, [
                    { value: ',', label: t('export.csv.comma') },
                    { value: ';', label: t('export.csv.semicolon') },
                    { value: '\t', label: t('export.csv.tab') },
                  ], setCsvDelimiter)}
                </div>
                {checkbox(csvExcel, toggleCsvExcel, t('export.csv.excel'))}
              </div>
            )}

            {format === 'anx' && (
              <div className="space-y-2">
                <div className={sectionTitle}>{t('export.optionsTitle')}</div>
                {checkbox(anxImages, setAnxImages, t('export.anx.images'))}
                {checkbox(anxShownProperties, setAnxShownProperties, t('export.anx.shownProperties'))}
                {checkbox(anxRoutes, setAnxRoutes, t('export.anx.routes'))}
              </div>
            )}

            {format === 'png' && (
              <div className="space-y-3">
                <div className={sectionTitle}>{t('export.optionsTitle')}</div>
                <div className="flex items-center gap-3">
                  <span className={fieldLabel}>{t('export.resolution')}</span>
                  {segmented(pngScale, PNG_SCALES.map((scale) => ({
                    value: scale as number,
                    label: `${scale}x`,
                    title: t(`export.scale.${PNG_SCALE_KEYS[scale]}`),
                  })), setPngScale)}
                </div>
                {checkbox(pngTransparent, setPngTransparent, t('export.png.transparent'))}
              </div>
            )}

            {(format === 'svg' || format === 'pdf') && (
              <div className="space-y-2" data-testid="export-header-options">
                <div className={sectionTitle}>{t('export.header.title')}</div>
                <div className="flex items-center gap-2">
                  {checkbox(headTitleOn, setHeadTitleOn, t('export.header.titleOn'))}
                  <input
                    type="text"
                    value={headTitle}
                    disabled={!headTitleOn}
                    onChange={(e) => setHeadTitle(e.target.value)}
                    aria-label={t('export.header.titleOn')}
                    className="flex-1 min-w-0 px-2 py-1 text-sm bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent disabled:opacity-50"
                    data-testid="export-header-title"
                  />
                </div>
                {checkbox(headDateOn, setHeadDateOn, t('export.header.date'))}
                {currentDossier?.legend?.some((e) => e.label) ? checkbox(legendOn, setLegendOn, t('export.header.legend')) : null}
                <textarea
                  value={headNote}
                  onChange={(e) => setHeadNote(e.target.value)}
                  rows={3}
                  placeholder={t('export.header.note')}
                  aria-label={t('export.header.note')}
                  className="w-full px-2 py-1 text-sm bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent resize-y"
                  data-testid="export-header-note"
                />
              </div>
            )}

            {format === 'pdf' && (
              <div className="space-y-3">
                <div className={sectionTitle}>{t('export.optionsTitle')}</div>
                <div className="flex items-center gap-3">
                  <span className={fieldLabel}>{t('export.pdf.paper')}</span>
                  {segmented(paper, PAPER_SIZES.map((size) => ({ value: size, label: size })), choosePaper)}
                </div>
                <div className="flex items-center gap-3">
                  <span className={fieldLabel}>{t('export.pdf.orientation')}</span>
                  {segmented(orientation, PAPER_ORIENTATIONS.map((o) => ({
                    value: o,
                    label: t(`export.pdf.${o}`),
                  })), setOrientation)}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* SHA-256 of the archive just downloaded (ZIP, JSON), to be noted apart from it */}
        {exportedFile && (
          <div className="px-4 py-2 border-t border-border-default" data-testid="export-fingerprint-panel">
            <div className="flex items-baseline gap-2">
              <span className="text-xs font-medium text-text-secondary">{t('export.fingerprint.title')}</span>
              <span className="text-xs text-text-tertiary truncate">{exportedFile.filename}</span>
            </div>
            <div className="flex items-center gap-2">
              <code data-testid="export-fingerprint" className="flex-1 text-xs font-mono text-text-primary break-all select-all">
                {exportedFile.sha256}
              </code>
              <button
                type="button"
                onClick={copyFingerprint}
                title={t('export.fingerprint.copy')}
                aria-label={t('export.fingerprint.copy')}
                className="p-1 rounded text-text-secondary hover:bg-bg-secondary hover:text-text-primary"
              >
                {fingerprintCopied ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </div>
          </div>
        )}

        <div className="flex items-center gap-2 px-4 py-3 border-t border-border-default bg-bg-secondary">
          {/* Applies to every format, hence here rather than among the format options */}
          <div className="mr-auto">{checkbox(redact, (on) => {
            setRedact(on);
            // Redacted: the dossier's name is not written above the graph
            if (on) setHeadTitleOn(false);
          }, t('export.redact'))}</div>
          <button
            onClick={close}
            className="border border-border-default text-text-primary bg-bg-primary hover:bg-bg-secondary px-3 py-1.5 text-sm font-medium rounded sketchy-border"
          >
            {exportedFile ? t('common:actions.close') : t('common:actions.cancel')}
          </button>
          <button
            onClick={() => runExport()}
            disabled={!canExport}
            className="bg-accent text-white hover:bg-accent-hover px-3 py-1.5 text-sm font-medium rounded sketchy-border disabled:opacity-50"
          >
            {isProcessing ? t('export.exporting') : t('common:actions.export')}
          </button>
        </div>
      </DialogFrame>

      {confirmRedact && (
        <>
          <div className="fixed inset-0 z-[1001] bg-black/40" onClick={closeConfirm} aria-hidden="true" />
          <div
            ref={confirmRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={confirmTitleId}
            className="fixed z-[1001] top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[calc(100vw-2rem)] max-w-sm bg-bg-primary sketchy-border-soft modal-shadow flex flex-col"
          >
            <div className="px-4 py-3 border-b border-border-default">
              <h2 id={confirmTitleId} className="text-sm font-semibold text-text-primary">
                {t('export.redactConfirm.title')}
              </h2>
            </div>
            <p className="px-4 py-3 text-sm text-text-primary">{t('export.redactConfirm.message')}</p>
            <div className="flex justify-end gap-2 px-4 py-3 border-t border-border-default bg-bg-secondary">
              <button
                onClick={closeConfirm}
                className="border border-border-default text-text-primary bg-bg-primary hover:bg-bg-secondary px-3 py-1.5 text-sm font-medium rounded sketchy-border"
              >
                {t('common:actions.cancel')}
              </button>
              <button
                onClick={() => runExport(true)}
                className="bg-accent text-white hover:bg-accent-hover px-3 py-1.5 text-sm font-medium rounded sketchy-border"
              >
                {t('export.redactConfirm.action')}
              </button>
            </div>
          </div>
        </>
      )}

    </>
  );
}
