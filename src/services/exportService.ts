import JSZip from 'jszip';
import { reportExportProgress, yieldForPaint } from './exportProgress';
import type { Dossier, Element, Link, Asset, Report, CanvasTab, View, SavedQuery, Comment, TagSetDefaultVisual, SuggestedProperty, Property, Evaluation, EvaluationModel, GeoData } from '../types';
import { isCustomIconName, customIconIdFromName } from '../types';
import { useTagSetStore, useCustomIconStore } from '../stores';
import { getPlugins } from '../plugins/pluginRegistry';
import { fileService } from './fileService';
import { generateUUID, getExtension, stripLocalOnlyDossierFields } from '../utils';
import { isGeoPolygon, getGeoCenter } from '../utils/geo';
import { formatEvaluation, getEvaluationModel, gradingCode, GRADING_COLUMN_SUFFIX } from '../utils/evaluation';
import { encryptZip } from './encryption/zipEncryption';
import { buildANXExport, type ANXExportOptions } from './exportANX';
import type { AnxImage } from './anxImages';
import { formatDateForExport, formatPreciseDateKey, parsePropertyDate, toLocalDateKey } from '../utils/dates';
import { buildObsidianVault, toVaultBasename, type ObsidianLabels } from './exportObsidian';
import { emitExport } from '../plugins/pluginEventBus';
import { replaceReportRefs } from '../utils/reportRefs';
import { referencedAssets } from '../utils/assetReferences';
import { downloadBlob } from '../utils/download';
import { addIntegrityManifest, sha256Hex } from './archiveIntegrity';
import { escapeXml } from '../utils/escapeHtml';
import { escapeCsvField } from '../utils/csv';
import { hexToRgb } from '../utils/themeColors';
import { linkDirectionOf } from '../utils/graphFormat';
import { redactExport, REDACTED_FILE_BASE } from '../utils/redactExport';
import { referentialsOf, type NamedReferential } from './referentialCopies';

/** CSV text of a property value: dates as local `YYYY-MM-DD[ HH:mm]` (not `Date.toString()`). */
function propertyValueToCSV(prop: Property): string {
  const { value } = prop;
  if (value instanceof Date || prop.type === 'date' || prop.type === 'datetime') {
    const d = parsePropertyDate(value);
    if (d) return formatDateForExport(d);
  }
  return String(value);
}


/** CSV export: which rows, which separator, and a BOM for Excel. */
export interface CSVExportOptions {
  /** Elements (with their events), links, or both — only both re-imports as a graph. */
  content?: 'all' | 'elements' | 'links';
  delimiter?: ',' | ';' | '\t';
  /** UTF-8 byte order mark: Excel then reads accents right. */
  excel?: boolean;
  /** Model the gradings of properties are written in ("<key> (cotation)" columns) */
  evaluationModel?: EvaluationModel;
}

/** A file downloaded by an export and its SHA-256, as `sha256sum` gives it. */
/** What a dossier ZIP holds besides the graph */
export interface ZipExportOptions {
  /** false: no plugin data (a redacted export: plugins add their data unredacted) */
  pluginHooks?: boolean;
  /** false: the dossier's imported mass (DataLake) left out */
  imported?: boolean;
  /** false: no SHA256SUMS */
  integrity?: boolean;
  /** The hooks with a box in the export window, ticked or not; absent: all of them run */
  optionalHooks?: Readonly<Record<string, boolean>>;
}

export interface ExportedFile {
  filename: string;
  sha256: string;
}

/** The SHA-256 of a file already downloaded: none if it cannot be computed (the file is there anyway). */
async function fingerprint(filename: string, data: Blob | Uint8Array): Promise<ExportedFile | undefined> {
  try {
    return { filename, sha256: await sha256Hex(data) };
  } catch (error) {
    console.warn('SHA-256 of the export failed:', error);
    return undefined;
  }
}

export type ExportFormat = 'json' | 'csv' | 'graphml' | 'gexf' | 'gml' | 'dot' | 'geojson' | 'anx' | 'obsidian' | 'zip';

/** Asset metadata for export (without binary data) */
export interface ExportedAssetMeta {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  /** Path within the ZIP archive (uses UUID) */
  archivePath: string;
}

/** User-imported custom icon embedded in the export (SVG inline, ~1 KB each) */
export interface ExportedCustomIcon {
  id: string;
  name: string;
  svg: string;
}

/** TagSet (tag family) used by the exported elements */
export interface ExportedTagSetData {
  name: string;
  description: string;
  defaultVisual: TagSetDefaultVisual;
  suggestedProperties: SuggestedProperty[];
}

export interface ExportData {
  version: string;
  exportedAt: string;
  /** IANA time zone of the exporting system: hours were entered and shown in it */
  timeZone?: string;
  dossier: Dossier;
  elements: Element[];
  links: Link[];
  /** Asset metadata (files are stored separately in ZIP) */
  assets?: ExportedAssetMeta[];
  /** Report with sections */
  report?: Report | null;
  /** Canvas tabs (shared dossier structure) */
  tabs?: CanvasTab[];
  /** Saved views (filters, hidden elements, saved layout) */
  views?: View[];
  /** Saved ZNQuery queries (per dossier) */
  queries?: SavedQuery[];
  /** Recent ZNQuery history (query text strings, session-level) */
  queryHistory?: string[];
  /** Comments on elements/links */
  comments?: Comment[];
  /** TagSets (tag families) referenced by the exported elements */
  tagSets?: ExportedTagSetData[];
  /** Custom icons referenced by exported TagSets or element visuals */
  customIcons?: ExportedCustomIcon[];
  /**
   * The referentials the elements are copies of (a ZIP only): not in the archive, named for the warning
   * of an import that lacks them (docs/datalake-commun-v1.md §6)
   */
  referentials?: NamedReferential[];
}

class ExportService {
  private readonly VERSION = '1.2.0'; // 1.2.0: dossier evaluationModel + element/link evaluation

  /**
   * Collect the TagSets (tag families) used by the exported elements, plus
   * every custom icon they or the element visuals reference. Reads the global
   * stores synchronously (loaded at app startup).
   */
  private collectTagSetsAndCustomIcons(elements: Element[]): {
    tagSets: ExportedTagSetData[];
    customIcons: ExportedCustomIcon[];
  } {
    const usedTagNames = new Set<string>();
    for (const el of elements) {
      for (const tag of el.tags || []) usedTagNames.add(tag.toLowerCase());
    }

    const tagSets: ExportedTagSetData[] = [];
    const customIconIds = new Set<string>();

    for (const ts of useTagSetStore.getState().tagSets.values()) {
      if (!usedTagNames.has(ts.name.toLowerCase())) continue;
      tagSets.push({
        name: ts.name,
        description: ts.description,
        defaultVisual: ts.defaultVisual,
        suggestedProperties: ts.suggestedProperties,
      });
      if (isCustomIconName(ts.defaultVisual.icon)) {
        customIconIds.add(customIconIdFromName(ts.defaultVisual.icon));
      }
    }

    // Element visuals can also carry a custom icon (inherited from a TagSet)
    for (const el of elements) {
      if (isCustomIconName(el.visual?.icon)) {
        customIconIds.add(customIconIdFromName(el.visual.icon!));
      }
    }

    const customIcons: ExportedCustomIcon[] = [];
    const iconStore = useCustomIconStore.getState();
    for (const id of customIconIds) {
      const icon = iconStore.icons.get(id);
      if (icon) {
        customIcons.push({ id: icon.id, name: icon.name, svg: icon.svg });
      }
    }

    return { tagSets, customIcons };
  }

  /**
   * Export dossier data to JSON string
   */
  exportToJSON(
    dossier: Dossier,
    elements: Element[],
    links: Link[],
    assetsMeta?: ExportedAssetMeta[],
    report?: Report | null,
    tabs?: CanvasTab[],
    views?: View[],
    queries?: SavedQuery[],
    queryHistory?: string[],
    comments?: Comment[],
    /** One line, no indentation: a smaller file (the ZIP compresses it anyway) */
    compact = false,
    /** The referentials the elements are copies of (a ZIP's) */
    referentials: NamedReferential[] = [],
  ): string {
    // Strip local-only viewport from tabs before export
    const exportTabs = tabs?.map(({ viewport: _v, ...rest }) => rest);
    const { tagSets, customIcons } = this.collectTagSetsAndCustomIcons(elements);
    const data: ExportData = {
      version: this.VERSION,
      exportedAt: new Date().toISOString(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      dossier: stripLocalOnlyDossierFields(dossier),
      elements,
      links,
      assets: assetsMeta,
      report: report || null,
      tabs: exportTabs && exportTabs.length > 0 ? exportTabs as CanvasTab[] : undefined,
      views: views && views.length > 0 ? views : undefined,
      queries: queries && queries.length > 0 ? queries : undefined,
      queryHistory: queryHistory && queryHistory.length > 0 ? queryHistory : undefined,
      comments: comments && comments.length > 0 ? comments : undefined,
      tagSets: tagSets.length > 0 ? tagSets : undefined,
      customIcons: customIcons.length > 0 ? customIcons : undefined,
      referentials: referentials.length > 0 ? referentials : undefined,
    };
    return JSON.stringify(data, null, compact ? undefined : 2);
  }

  /**
   * Export dossier as ZIP archive with assets and optional report
   */
  async exportToZip(
    dossier: Dossier,
    elements: Element[],
    links: Link[],
    assets: Asset[],
    report?: Report | null,
    tabs?: CanvasTab[],
    views?: View[],
    queries?: SavedQuery[],
    queryHistory?: string[],
    comments?: Comment[],
    /** `imported: false` leaves the dossier's imported mass out (a redacted export: the mass is not redacted). */
    options: ZipExportOptions = {}
  ): Promise<Blob> {
    const zip = new JSZip();
    // Only the files still in use: those left behind by a deleted element or
    // link stay stored (an undo brings them back) but do not leave with the dossier
    assets = referencedAssets(assets, elements, links);

    // Prepare asset metadata and add files to ZIP
    const assetsMeta: ExportedAssetMeta[] = [];

    let read = 0;
    if (assets.length > 0) {
      reportExportProgress('files', 0, assets.length);
      await yieldForPaint();
    }
    for (const asset of assets) {
      reportExportProgress('files', read++, assets.length);
      try {
        const file = await fileService.getAssetFile(asset);
        const arrayBuffer = await file.arrayBuffer();

        // Create archive path: assets/{uuid}.{ext}
        const ext = getExtension(asset.filename);
        const archivePath = `assets/${generateUUID()}.${ext}`;

        zip.file(archivePath, arrayBuffer);

        assetsMeta.push({
          id: asset.id,
          filename: asset.filename,
          mimeType: asset.mimeType,
          size: asset.size,
          archivePath,
        });
      } catch (error) {
        console.warn(`Failed to export asset ${asset.filename}:`, error);
      }
    }

    // Add JSON metadata (includes report data for import)
    reportExportProgress('data', 0, 1);
    await yieldForPaint();
    const jsonContent = this.exportToJSON(dossier, elements, links, assetsMeta, report, tabs, views, queries, queryHistory, comments, false, await referentialsOf(elements));
    zip.file('dossier.json', jsonContent);

    // Add report Markdown if present (human-readable version)
    if (report && report.sections.length > 0) {
      const reportMarkdown = this.reportToMarkdown(report, elements, links);
      zip.file('report.md', reportMarkdown);
    }

    // Plugin export hooks (left out of a redacted export: they add their data unredacted)
    // A hook with a box in the export window runs only when ticked there (all of them when no choice is given)
    const exportHooks = options.pluginHooks === false ? [] : getPlugins('export:hooks')
      .filter((hook) => !hook.option || !options.optionalHooks || options.optionalHooks[hook.name] === true);
    for (const hook of exportHooks) {
      try {
        await hook.onExport(zip, dossier.id);
      } catch (e) {
        console.warn(`Plugin export hook "${hook.name}" failed:`, e);
      }
    }

    // The imported mass, in its own folder, read from the dossier's base (none for a dossier still in Dexie)
    if (options.imported !== false) {
      const [{ withExistingDossierBase }, { addMassToZip, massDocCount }] = await Promise.all([import('../db/storageSelect'), import('./massArchive')]);
      await withExistingDossierBase(dossier.id, async (base) => {
        const total = await massDocCount(base);
        await addMassToZip(zip, base, (docs) => {
          reportExportProgress('data', docs, total);
          return yieldForPaint();
        });
      });
    }

    reportExportProgress('compress', 0, 100);
    await yieldForPaint();
    // Last, so the list covers every file, those of the plugins included
    if (options.integrity !== false) await addIntegrityManifest(zip);
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }, ({ percent }) => reportExportProgress('compress', percent, 100));
  }

  /**
   * Export dossier as encrypted ZIP (.znzip) with a user password.
   * Generates a standard ZIP then encrypts the whole blob with PBKDF2+AES-256-GCM.
   */
  async exportToEncryptedZip(
    password: string,
    dossier: Dossier,
    elements: Element[],
    links: Link[],
    assets: Asset[],
    report?: Report | null,
    tabs?: CanvasTab[],
    views?: View[],
    queries?: SavedQuery[],
    queryHistory?: string[],
    comments?: Comment[],
    /** `imported: false` leaves the dossier's imported mass out (a redacted export: the mass is not redacted). */
    options: ZipExportOptions = {}
  ): Promise<Blob> {
    const zipBlob = await this.exportToZip(dossier, elements, links, assets, report, tabs, views, queries, queryHistory, comments, options);
    reportExportProgress('encrypt', 0, 1);
    await yieldForPaint();
    const encBuf = await encryptZip(zipBlob, password);
    return new Blob([encBuf], { type: 'application/octet-stream' });
  }

  /**
   * Export dossier as an Obsidian vault (notes, JSON Canvas, report, attachments)
   */
  async exportToObsidian(
    dossier: Dossier,
    elements: Element[],
    links: Link[],
    assets: Asset[],
    labels: ObsidianLabels,
    report?: Report | null,
    tabs?: CanvasTab[],
    folderByTag = false
  ): Promise<Blob> {
    // The vault is a folder inside the ZIP: unzipping gives one folder to open as a vault
    const zip = new JSZip();
    const vault = zip.folder(toVaultBasename(dossier.name, labels.untitled))!;
    assets = referencedAssets(assets, elements, links); // as for a ZIP: files still in use only
    const { files, assetPaths } = buildObsidianVault({ dossier, elements, links, tabs, report, assets, labels, folderByTag });

    for (const file of files) {
      vault.file(file.path, file.content);
    }

    let read = 0;
    for (const asset of assets) {
      reportExportProgress('files', read++, assets.length);
      const path = assetPaths.get(asset.id);
      if (!path) continue;
      try {
        const file = await fileService.getAssetFile(asset);
        vault.file(path, await file.arrayBuffer());
      } catch (error) {
        console.warn(`Failed to export asset ${asset.filename}:`, error);
      }
    }

    reportExportProgress('compress', 0, 100);
    await yieldForPaint();
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }, ({ percent }) => reportExportProgress('compress', percent, 100));
  }

  /**
   * Convert a Report to Markdown format
   */
  private reportToMarkdown(report: Report, elements: Element[], links: Link[]): string {
    // Build lookup for resolving [[Label|id]] references (includes both elements and links)
    const referenceMap = new Map<string, { exists: true }>();
    elements.forEach(el => referenceMap.set(el.id, { exists: true }));
    links.forEach(link => referenceMap.set(link.id, { exists: true }));

    let md = `# ${report.title || 'Rapport'}\n\n`;

    const sortedSections = [...report.sections].sort((a, b) => a.order - b.order);

    for (const section of sortedSections) {
      if (section.title) {
        md += `## ${section.title}\n\n`;
      }

      // Process content: resolve [[Label|id]] references
      let content = section.content || '';
      content = replaceReportRefs(content, (label, id) => {
        if (referenceMap.has(id)) {
          return `**${label}**`;
        }
        // Element/link was deleted - show strikethrough
        return `~~${label}~~`;
      });

      md += content;
      if (!content.endsWith('\n')) {
        md += '\n';
      }
      md += '\n';
    }

    return md;
  }

  /**
   * Export elements and links to unified CSV format with type column
   */
  exportToCSV(elements: Element[], links: Link[], options: CSVExportOptions = {}): string {
    const delimiter = options.delimiter ?? ',';
    const content = options.content ?? 'all';
    const esc = (value: string): string => escapeCsvField(value, delimiter);
    // Elements carry their events; links alone keep the element labels in de/vers
    const rowElements = content === 'links' ? [] : elements;
    const rowLinks = content === 'elements' ? [] : links;

    // Build a map of element IDs to labels for resolving links
    const elementLabels = new Map<string, string>();
    elements.forEach((el) => elementLabels.set(el.id, el.label));

    // Collect all unique property keys from elements, links and element events
    const propertyKeys = new Set<string>();
    rowElements.forEach((el) => el.properties?.forEach((p) => propertyKeys.add(p.key)));
    rowLinks.forEach((link) => link.properties?.forEach((p) => propertyKeys.add(p.key)));
    rowElements.forEach((el) => el.events?.forEach((ev) => ev.properties?.forEach((p) => propertyKeys.add(p.key))));
    const sortedPropertyKeys = Array.from(propertyKeys).sort((a, b) => a.localeCompare(b, 'fr'));
    // A graded property gets a "<key> (cotation)" column right after its own
    const model = options.evaluationModel ?? 'zeroneurone';
    const gradedKeys = new Set<string>();
    for (const item of [...rowElements, ...rowLinks]) {
      for (const p of item.properties ?? []) if (gradingCode(p, model)) gradedKeys.add(p.key);
    }
    const propertyColumns = sortedPropertyKeys.flatMap((key) =>
      gradedKeys.has(key) ? [key, `${key}${GRADING_COLUMN_SUFFIX}`] : [key]
    );
    const propertyCells = (props: Property[] | undefined, graded: boolean): string[] => {
      const byKey = new Map(props?.map((p) => [p.key, p]) ?? []);
      return sortedPropertyKeys.flatMap((key) => {
        const prop = byKey.get(key);
        const value = esc(prop ? propertyValueToCSV(prop) : '');
        if (!gradedKeys.has(key)) return [value];
        return [value, graded && prop ? esc(gradingCode(prop, model)) : ''];
      });
    };

    const baseHeaders = [
      'type',
      'label',
      'de',
      'vers',
      'notes',
      'tags',
      'confiance',
      'source',
      'date',
      'date_debut',
      'date_fin',
      'latitude',
      'longitude',
      'position_x',
      'position_y',
      'dirige',
      'couleur',
      'forme',
      'style',
      'est_groupe',
      'groupe_parent',
      'cotation_echelle',
      'cotation_source',
      'cotation_info',
      'fuseau',
    ];
    const headers = [...baseHeaders, ...propertyColumns];

    const rows: string[][] = [];

    for (const el of rowElements) {
      const baseRow = [
        'element',
        esc(el.label),
        '', // de
        '', // vers
        esc(el.notes),
        esc(el.tags.join(';')),
        el.confidence?.toString() ?? '',
        esc(el.source),
        el.date ? toLocalDateKey(new Date(el.date)) : '',
        '', // date_debut
        '', // date_fin
        el.geo ? getGeoCenter(el.geo).lat.toString() : '',
        el.geo ? getGeoCenter(el.geo).lng.toString() : '',
        el.position?.x?.toString() ?? '',
        el.position?.y?.toString() ?? '',
        '', // dirige
        el.visual.color,
        el.visual.shape,
        '', // style
        el.isGroup ? 'oui' : 'non',
        el.parentGroupId ?? '',
        ...this.evaluationCSV(el),
        '', // fuseau (no dated bounds on element rows)
      ];
      baseRow.push(...propertyCells(el.properties, true));
      rows.push(baseRow);
    }

    for (const link of rowLinks) {
      const baseRow = [
        'lien',
        esc(link.label),
        esc(elementLabels.get(link.fromId) || link.fromId),
        esc(elementLabels.get(link.toId) || link.toId),
        esc(link.notes),
        '', // tags
        link.confidence?.toString() ?? '',
        esc(link.source),
        '', // date
        link.dateRange?.start ? formatPreciseDateKey(new Date(link.dateRange.start), link.dateRange.precision, link.dateRange.approximate, link.dateRange.timeZone) : '',
        link.dateRange?.end ? formatPreciseDateKey(new Date(link.dateRange.end), link.dateRange.precision, link.dateRange.approximate, link.dateRange.timeZone) : '',
        '', // latitude
        '', // longitude
        '', // position_x
        '', // position_y
        link.directed ? 'oui' : 'non',
        link.visual.color,
        '', // forme
        link.visual.style,
        '', // est_groupe
        '', // groupe_parent
        ...this.evaluationCSV(link),
        link.dateRange?.timeZone ?? '', // fuseau
      ];
      baseRow.push(...propertyCells(link.properties, true));
      rows.push(baseRow);
    }

    // Add events (one row per event, attached to its parent element via "de")
    for (const el of rowElements) {
      for (const ev of el.events ?? []) {
        const baseRow = [
          'event',
          esc(ev.label),
          esc(el.label), // de = parent element
          '', // vers
          esc(ev.description ?? ''),
          '', // tags
          ev.confidence?.toString() ?? '', // confiance
          esc(ev.source ?? ''),
          ev.date ? formatPreciseDateKey(new Date(ev.date), ev.precision, ev.approximate, ev.timeZone) : '',
          '', // date_debut
          ev.dateEnd ? formatPreciseDateKey(new Date(ev.dateEnd), ev.precision, ev.approximate, ev.timeZone) : '',
          ev.geo ? getGeoCenter(ev.geo).lat.toString() : '',
          ev.geo ? getGeoCenter(ev.geo).lng.toString() : '',
          '', // position_x
          '', // position_y
          '', // dirige
          '', // couleur
          '', // forme
          '', // style
          '', // est_groupe
          '', // groupe_parent
          ...this.evaluationCSV(ev),
          ev.timeZone ?? '', // fuseau
        ];
        baseRow.push(...propertyCells(ev.properties, false));
        rows.push(baseRow);
      }
    }

    const bom = options.excel ? '﻿' : '';
    return bom + [headers.map(esc).join(delimiter), ...rows.map((row) => row.join(delimiter))].join('\n');
  }

  /** GEXF attvalues of a grading ("B2" + its scale), empty when not graded */
  private evaluationGEXF(item: Element | Link): string {
    const text = formatEvaluation(item.evaluation);
    if (!text || !item.evaluation) return '';
    return `
          <attvalue for="evaluation" value="${escapeXml(text)}"/>
          <attvalue for="evaluation_scale" value="${item.evaluation.scale}"/>`;
  }

  /** Grading columns of a CSV row: scale, source code, information code */
  private evaluationCSV(item: { evaluation?: Evaluation | null }): string[] {
    const evaluation = item.evaluation;
    if (!evaluation) return ['', '', ''];
    return [evaluation.scale, evaluation.source ?? '', evaluation.info ?? ''];
  }

  /**
   * Generate unified CSV template with examples
   * Includes custom property columns to show how they work
   */
  generateCSVTemplate(): string {
    // Base headers + example custom properties
    const headers = ['type', 'label', 'de', 'vers', 'notes', 'tags', 'confiance', 'source', 'date', 'date_debut', 'date_fin', 'latitude', 'longitude', 'position_x', 'position_y', 'dirige', 'couleur', 'forme', 'style', 'est_groupe', 'groupe_parent', 'prenom', 'nom', 'telephone'];
    const examples = [
      ['element', 'Jean Dupont', '', '', 'Suspect principal ; alias "Le Chat"', 'personne;suspect', '80', 'Enquete', '2024-01-15', '', '', '48.8566', '2.3522', '100', '200', '', '#fef3c7', 'circle', '', 'non', '', 'Jean', 'Dupont', '06 11 22 33 44'],
      ['element', 'Marie Martin', '', '', 'Temoin', 'personne;temoin', '60', '', '', '', '', '', '', '300', '200', '', '#dbeafe', 'circle', '', 'non', '', 'Marie', 'Martin', ''],
      ['element', '06 12 34 56 78', '', '', 'Telephone prepaye', 'telephone', '', '', '', '', '', '', '', '200', '400', '', '#dcfce7', 'square', '', 'non', '', '', '', ''],
      ['lien', 'Appel', 'Jean Dupont', 'Marie Martin', 'Duree 5 min', '', '90', '', '', '2024-01-15', '2024-01-15', '', '', '', '', 'oui', '#d4cec4', '', 'solid', '', '', '', '', ''],
      ['lien', 'Proprietaire', 'Jean Dupont', '06 12 34 56 78', '', '', '100', '', '', '', '', '', '', '', '', 'oui', '#d4cec4', '', 'solid', '', '', '', '', ''],
      ['event', 'Escale Marseille', 'Jean Dupont', '', 'Vu au port', '', '', 'Filature', '2024-01-20', '', '2024-01-21', '43.2965', '5.3698', '', '', '', '', '', '', '', '', '', '', ''],
      ['event', 'Changement de vehicule', 'Jean Dupont', '', '', '', '', 'Enquete', '2024-02-03', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
    ];
    // Excel-style CSV: ';' delimiter, every field quoted ("" to escape), CRLF line endings
    const quote = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const formatRow = (row: string[]) => row.map(quote).join(';');
    return [formatRow(headers), ...examples.map(formatRow)].join('\r\n') + '\r\n';
  }

  /**
   * Export to GraphML format for use in other graph tools
   */
  exportToGraphML(
    dossier: Dossier,
    elements: Element[],
    links: Link[]
  ): string {
    const xmlHeader = '<?xml version="1.0" encoding="UTF-8"?>';
    const graphmlOpen = `<graphml xmlns="http://graphml.graphdrawing.org/xmlns">`;

    // Define keys for node/edge attributes
    const keys = `
  <key id="label" for="node" attr.name="label" attr.type="string"/>
  <key id="color" for="node" attr.name="color" attr.type="string"/>
  <key id="notes" for="node" attr.name="notes" attr.type="string"/>
  <key id="edgeLabel" for="edge" attr.name="label" attr.type="string"/>
  <key id="edgeColor" for="edge" attr.name="color" attr.type="string"/>`;

    const graphOpen = `  <graph id="${dossier.id}" edgedefault="undirected">`;

    // Nodes
    const nodes = elements.map((el) => `
    <node id="${el.id}">
      <data key="label">${escapeXml(el.label)}</data>
      <data key="color">${el.visual.color}</data>
      <data key="notes">${escapeXml(el.notes)}</data>
    </node>`).join('');

    // Edges
    const edges = links.map((link) => `
    <edge id="${link.id}" source="${link.fromId}" target="${link.toId}">
      <data key="edgeLabel">${escapeXml(link.label)}</data>
      <data key="edgeColor">${link.visual.color}</data>
    </edge>`).join('');

    const graphClose = `
  </graph>`;
    const graphmlClose = `</graphml>`;

    return [xmlHeader, graphmlOpen, keys, graphOpen, nodes, edges, graphClose, graphmlClose].join('\n');
  }

  /**
   * Export to GEXF 1.3 format (Gephi native), including visual attributes
   * (position, color, size) via the viz namespace so the graph opens in Gephi
   * with the same layout and colors as on the canvas.
   */
  exportToGEXF(
    dossier: Dossier,
    elements: Element[],
    links: Link[]
  ): string {
    const xmlHeader = '<?xml version="1.0" encoding="UTF-8"?>';
    const gexfOpen =
      '<gexf xmlns="http://gexf.net/1.3" xmlns:viz="http://gexf.net/1.3/viz" version="1.3">';

    const meta = `  <meta>
    <creator>ZeroNeurone</creator>
    <description>${escapeXml(dossier.name ?? '')}</description>
  </meta>`;

    const graphOpen = `  <graph defaultedgetype="directed" mode="static">`;

    const nodeAttrs = `    <attributes class="node">
      <attribute id="notes" title="notes" type="string"/>
      <attribute id="tags" title="tags" type="string"/>
      <attribute id="evaluation" title="evaluation" type="string"/>
      <attribute id="evaluation_scale" title="evaluation_scale" type="string"/>
    </attributes>`;
    const edgeAttrs = `    <attributes class="edge">
      <attribute id="confidence" title="confidence" type="integer"/>
      <attribute id="evaluation" title="evaluation" type="string"/>
      <attribute id="evaluation_scale" title="evaluation_scale" type="string"/>
    </attributes>`;

    const nodes = elements
      .map((el) => {
        const rgb = hexToRgb(el.visual?.color);
        const size = this.sizeToNumber(el.visual?.size, el.visual?.customWidth);
        const tags = Array.isArray(el.tags) ? el.tags.join(', ') : '';
        return `      <node id="${el.id}" label="${escapeXml(el.label)}">
        <attvalues>
          <attvalue for="notes" value="${escapeXml(el.notes ?? '')}"/>
          <attvalue for="tags" value="${escapeXml(tags)}"/>${this.evaluationGEXF(el)}
        </attvalues>
        <viz:color r="${rgb.r}" g="${rgb.g}" b="${rgb.b}"/>
        <viz:position x="${el.position.x}" y="${-el.position.y}" z="0"/>
        <viz:size value="${size}"/>
      </node>`;
      })
      .join('\n');

    const edges = links
      .map((link) => {
        // Map ZN direction to GEXF edge type; 'backward' swaps endpoints.
        const dir = linkDirectionOf(link);
        let source = link.fromId;
        let target = link.toId;
        let type = 'directed';
        if (dir === 'none') type = 'undirected';
        else if (dir === 'both') type = 'mutual';
        else if (dir === 'backward') {
          source = link.toId;
          target = link.fromId;
        }
        const label = link.label ? ` label="${escapeXml(link.label)}"` : '';
        const confidenceValue =
          typeof link.confidence === 'number'
            ? `<attvalue for="confidence" value="${Math.round(link.confidence)}"/>`
            : '';
        const evaluationValues = this.evaluationGEXF(link).trim();
        const confidence =
          confidenceValue || evaluationValues
            ? `
        <attvalues>${confidenceValue}${evaluationValues}</attvalues>`
            : '';
        return `      <edge id="${link.id}" source="${source}" target="${target}" type="${type}"${label}>${confidence}
      </edge>`;
      })
      .join('\n');

    const body = `${graphOpen}
${nodeAttrs}
${edgeAttrs}
    <nodes>
${nodes}
    </nodes>
    <edges>
${edges}
    </edges>
  </graph>`;

    return [xmlHeader, gexfOpen, meta, body, '</gexf>'].join('\n');
  }

  /** Map an ElementSize (preset or number) to a numeric GEXF viz:size. */
  private sizeToNumber(size: unknown, customWidth?: number): number {
    if (typeof customWidth === 'number' && customWidth > 0) return customWidth / 4;
    if (typeof size === 'number' && size > 0) return size;
    if (size === 'small') return 10;
    if (size === 'large') return 30;
    return 20; // medium / default
  }

  /**
   * Export to GeoJSON format for GIS tools
   * Only includes elements with valid geo coordinates
   * Links are exported as LineStrings if both endpoints have geo
   * Located events are exported as features of type "event", tied to their element
   * A graded property gets a "prop_<key> (cotation)" field, as the CSV columns
   */
  exportToGeoJSON(
    dossier: Dossier,
    elements: Element[],
    links: Link[]
  ): string {
    const elementMap = new Map(elements.map(el => [el.id, el]));
    const model = getEvaluationModel(dossier);
    const hasGeo = (geo: GeoData | null | undefined): geo is GeoData => {
      if (!geo) return false;
      const c = getGeoCenter(geo);
      return c.lat !== 0 || c.lng !== 0;
    };
    const toGeometry = (geo: GeoData): GeoJSON.Geometry => {
      if (isGeoPolygon(geo)) {
        return { type: 'Polygon', coordinates: [[...geo.coordinates, geo.coordinates[0]]] };
      }
      const c = getGeoCenter(geo);
      return { type: 'Point', coordinates: [c.lng, c.lat] };
    };
    const customProperties = (props: Property[] | undefined): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      // A repeated key keeps its last value, and that value's grading only
      for (const p of props ?? []) {
        const gradingKey = `prop_${p.key}${GRADING_COLUMN_SUFFIX}`;
        out[`prop_${p.key}`] = p.value;
        const grading = gradingCode(p, model);
        if (grading) out[gradingKey] = grading;
        else delete out[gradingKey];
      }
      return out;
    };

    const geoElements = elements.filter(el => hasGeo(el.geo));

    const elementFeatures = geoElements.map(el => {
      const geometry = toGeometry(el.geo!);
      return {
        type: 'Feature' as const,
        id: el.id,
        geometry,
        properties: {
          name: el.label,
          type: 'element',
          notes: el.notes || null,
          tags: el.tags.length > 0 ? el.tags : null,
          confidence: el.confidence,
          evaluation: el.evaluation ?? null,
          source: el.source || null,
          date: el.date ? new Date(el.date).toISOString() : null,
          color: el.visual.color,
          shape: el.visual.shape,
          ...customProperties(el.properties),
        },
      };
    });

    const eventFeatures = elements.flatMap(el => (el.events ?? [])
      .filter(ev => hasGeo(ev.geo))
      .map(ev => ({
        type: 'Feature' as const,
        id: ev.id,
        geometry: toGeometry(ev.geo!),
        properties: {
          name: ev.label,
          type: 'event',
          element: el.label,
          elementId: el.id,
          notes: ev.description || null,
          confidence: ev.confidence ?? null,
          evaluation: ev.evaluation ?? null,
          source: ev.source || null,
          date: ev.date ? new Date(ev.date).toISOString() : null,
          dateEnd: ev.dateEnd ? new Date(ev.dateEnd).toISOString() : null,
          // Zone the hours were given in at the source (IANA), if any
          timeZone: ev.timeZone ?? null,
          ...customProperties(ev.properties),
        },
      })));

    // Build features from links (as LineStrings if both endpoints have geo)
    const linkFeatures = links
      .map(link => {
        const fromEl = elementMap.get(link.fromId);
        const toEl = elementMap.get(link.toId);

        // Skip if either endpoint doesn't have geo
        if (!fromEl?.geo || !toEl?.geo) return null;
        const fromCenter = getGeoCenter(fromEl.geo);
        const toCenter = getGeoCenter(toEl.geo);
        if (fromCenter.lat === 0 && fromCenter.lng === 0) return null;
        if (toCenter.lat === 0 && toCenter.lng === 0) return null;

        return {
          type: 'Feature' as const,
          id: link.id,
          geometry: {
            type: 'LineString' as const,
            coordinates: [
              [fromCenter.lng, fromCenter.lat],
              [toCenter.lng, toCenter.lat],
            ],
          },
          properties: {
            name: link.label || `${fromEl.label} → ${toEl.label}`,
            type: 'link',
            from: fromEl.label,
            to: toEl.label,
            fromId: link.fromId,
            toId: link.toId,
            notes: link.notes || null,
            tags: link.tags?.length > 0 ? link.tags : null,
            confidence: link.confidence,
            evaluation: link.evaluation ?? null,
            source: link.source || null,
            directed: link.directed,
            dateStart: link.dateRange?.start ? new Date(link.dateRange.start).toISOString() : null,
            dateEnd: link.dateRange?.end ? new Date(link.dateRange.end).toISOString() : null,
            // Zone the period's hours were given in at the source (IANA), if any
            timeZone: link.dateRange?.timeZone ?? null,
            color: link.visual.color,
            style: link.visual.style,
            // Include custom properties
            ...customProperties(link.properties),
          },
        };
      })
      .filter((f): f is NonNullable<typeof f> => f !== null);

    const geojson = {
      type: 'FeatureCollection' as const,
      name: dossier.name,
      metadata: {
        exportedAt: new Date().toISOString(),
        source: 'zeroneurone',
        version: this.VERSION,
        dossier: {
          id: dossier.id,
          name: dossier.name,
          description: dossier.description,
        },
        stats: {
          totalElements: elements.length,
          elementsWithGeo: geoElements.length,
          eventsWithGeo: eventFeatures.length,
          totalLinks: links.length,
          linksWithGeo: linkFeatures.length,
        },
      },
      features: [...elementFeatures, ...eventFeatures, ...linkFeatures],
    };

    return JSON.stringify(geojson, null, 2);
  }

  /**
   * Download string data as a file
   */

  /**
   * Image of each element — that of its appearance, else its first attached
   * image — embedded as the icon of its entity in an .anx; an image the
   * browser cannot read is left out. Converted once per
   * file, however many elements share it.
   */
  private async anxImages(elements: Element[], assets: Asset[]): Promise<Map<string, AnxImage>> {
    const { imageToAnxImage } = await import('./anxImages');
    const byId = new Map(assets.map((a) => [a.id, a]));
    const converted = new Map<string, Promise<AnxImage | null>>();
    const images = new Map<string, AnxImage>();
    for (const el of elements) {
      // The element's own image (its appearance) first, then its first attached image
      const asset = [el.visual?.image, ...(el.assetIds ?? [])]
        .map((id) => (id ? byId.get(id) : undefined))
        .find((a) => a?.mimeType?.startsWith('image/'));
      if (!asset) continue;
      let pending = converted.get(asset.id);
      if (!pending) {
        pending = fileService.getAssetFile(asset).then(imageToAnxImage).catch(() => null);
        converted.set(asset.id, pending);
      }
      const image = await pending;
      if (image) images.set(el.id, image);
    }
    return images;
  }
  download(content: string, filename: string, mimeType: string): void {
    const blob = new Blob([content], { type: mimeType });
    downloadBlob(blob, filename);
  }


  /**
   * Export and download dossier in specified format
   * @param assets - For ZIP format, the raw assets to include
   * @param report - For ZIP format, the optional report to include
   */
  async exportDossier(
    format: ExportFormat,
    dossier: Dossier,
    elements: Element[],
    links: Link[],
    assets?: Asset[],
    report?: Report | null,
    tabs?: CanvasTab[],
    views?: View[],
    queries?: SavedQuery[],
    queryHistory?: string[],
    comments?: Comment[],
    obsidianLabels?: ObsidianLabels,
    obsidianFolderByTag?: boolean,
    csvOptions?: CSVExportOptions,
    anxOptions?: ANXExportOptions,
    redact = false,
    jsonCompact = false,
    /** ZIP: SHA256SUMS, the fingerprint of each file, in the archive */
    zipIntegrity = true,
    /** ZIP: with the dossier's DataLake (never in a redacted export) */
    withDataLake = true,
    /** ZIP: the plugin hooks with a box, ticked or not in the export window */
    optionalHooks?: Readonly<Record<string, boolean>>,
  ): Promise<ExportedFile | undefined> {
    if (redact) {
      ({ dossier, elements, links, assets, report, tabs, views, queries, queryHistory, comments } =
        redactExport({ dossier, elements, links, assets, report, tabs, views, queries, queryHistory, comments }));
    }
    const now = new Date();
    const timestamp = `${toLocalDateKey(now)}_${now.toTimeString().slice(0, 8).replace(/:/g, '-')}`;
    const baseName = `${redact ? REDACTED_FILE_BASE : dossier.name.replace(/[^a-z0-9]/gi, '_')}_${timestamp}`;

    // Fingerprint of the archive downloaded (ZIP, JSON), to be kept apart from it
    let exported: ExportedFile | undefined;
    switch (format) {
      case 'zip': {
        const zipBlob = await this.exportToZip(dossier, elements, links, assets || [], report, tabs, views, queries, queryHistory, comments, { pluginHooks: !redact, imported: withDataLake && !redact, integrity: zipIntegrity, optionalHooks });
        downloadBlob(zipBlob, `${baseName}.zip`);
        exported = await fingerprint(`${baseName}.zip`, zipBlob);
        break;
      }
      case 'json': {
        const json = this.exportToJSON(dossier, elements, links, undefined, undefined, tabs, views, queries, queryHistory, comments, jsonCompact);
        this.download(json, `${baseName}.json`, 'application/json');
        exported = await fingerprint(`${baseName}.json`, new TextEncoder().encode(json));
        break;
      }
      case 'csv': {
        // Export unified CSV with elements and links
        const csv = this.exportToCSV(elements, links, { evaluationModel: getEvaluationModel(dossier), ...csvOptions });
        this.download(csv, `${baseName}.csv`, 'text/csv;charset=utf-8');
        break;
      }
      case 'graphml': {
        const graphml = this.exportToGraphML(dossier, elements, links);
        this.download(graphml, `${baseName}.graphml`, 'application/xml');
        break;
      }
      case 'gexf': {
        const gexf = this.exportToGEXF(dossier, elements, links);
        this.download(gexf, `${baseName}.gexf`, 'application/xml');
        break;
      }
      case 'gml': {
        const { buildGMLExport } = await import('./exportGML');
        this.download(buildGMLExport(dossier, elements, links), `${baseName}.gml`, 'text/plain');
        break;
      }
      case 'dot': {
        const { buildDOTExport } = await import('./exportDOT');
        this.download(buildDOTExport(dossier.name ?? '', elements, links), `${baseName}.dot`, 'text/vnd.graphviz');
        break;
      }
      case 'geojson': {
        const geojson = this.exportToGeoJSON(dossier, elements, links);
        this.download(geojson, `${baseName}.geojson`, 'application/geo+json');
        break;
      }
      case 'anx': {
        const images = anxOptions?.images === false ? undefined : await this.anxImages(elements, assets ?? []);
        const anx = buildANXExport(dossier, elements, links, images, { shownProperties: anxOptions?.shownProperties !== false, routes: anxOptions?.routes !== false });
        this.download(anx, `${baseName}.anx`, 'application/xml');
        break;
      }
      case 'obsidian': {
        if (!obsidianLabels) throw new Error('Obsidian export requires labels');
        const vault = await this.exportToObsidian(dossier, elements, links, assets || [], obsidianLabels, report, tabs, obsidianFolderByTag);
        downloadBlob(vault, `${baseName}_obsidian.zip`);
        break;
      }
    }
    emitExport(format, redact ? { redacted: true } : undefined, dossier.id);
    return exported;
  }
}

export const exportService = new ExportService();
