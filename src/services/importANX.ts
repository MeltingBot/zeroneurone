/*
 * This project is not affiliated with IBM, i2 Group, N. Harris Computer
 * Corporation, or any other vendor. "i2", "i2 Analyst's Notebook", and "ANB"
 * are trademarks of their respective owners (nominative use).
 *
 * Ce projet n'est affilié ni à IBM, ni à i2 Group, ni à N. Harris Computer
 * Corporation, ni à aucun autre éditeur. « i2 », « i2 Analyst's Notebook » et
 * « ANB » sont des marques de leurs propriétaires respectifs (usage nominatif).
 */
import { db } from '../db/database';
import { generateUUID } from '../utils';
import type {
  DossierId,
  Element,
  ElementId,
  Link,
  Property,
  PropertyType,
  ElementSize,
  LinkStyle,
  LinkDirection,
  Confidence,
  ElementEvent,
  Evaluation,
  EvaluationScale,
  EvaluationModel,
} from '../types';
import { DEFAULT_ELEMENT_VISUAL, DEFAULT_LINK_VISUAL } from '../types';
import { emptyImportResult, importedElement, importedLink, importT } from './importCommon';
import type { ImportResult } from './importService';
import { ImportedRows } from './importedRows';
import { parseDateValue } from '../utils/dates';
import { EVALUATION_GRIDS, getEvaluationModel, getModelScale, sanitizeEvaluation } from '../utils/evaluation';
import { darkenColor } from './importGephi';
import { stripBom } from '../utils/csv';
import { chartTransform, normalizeChartPositions } from '../utils/chartScale';
import { computeNodeLayout } from './svgExportService';

// ============================================================================
// i18n
// ============================================================================

const t = importT('anx');

// ============================================================================
// FORMAT DETECTION
// ============================================================================

/** Detect i2 Analyst's Notebook XML format */
export function isANXFormat(content: string): boolean {
  return content.includes('<Chart') && content.includes('<ChartItemCollection');
}

// ============================================================================
// XML SANITIZATION
// ============================================================================

/** Fix common malformed XML in i2 ANX exports */
function sanitizeANXContent(content: string): string {
  let s = stripBom(content);
  // Strip XML declaration (browser already decoded the string, avoids encoding mismatch)
  s = s.replace(/<\?xml[^?]*\?>\s*/, '');
  // Fix double-double-quotes in attributes: attr="value"" → attr="value"
  s = s.replace(/="([^"]*)""(\s|>|\/)/g, '="$1"$2');
  return s;
}

// ============================================================================
// HELPERS
// ============================================================================

/** Windows COLORREF (BGR integer) → CSS hex (#RRGGBB) */
function colorrefToHex(colorref: number): string {
  const r = colorref & 0xFF;
  const g = (colorref >> 8) & 0xFF;
  const b = (colorref >> 16) & 0xFF;
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

/** The Date & Time i2 shows for an item: ChartItem/@DateTime, set only when DateSet is true. */
function readChartItemDate(ci: globalThis.Element): { date: Date; hasTime: boolean } | null {
  if (ci.getAttribute('DateSet') !== 'true') return null;
  const date = parseDateValue(ci.getAttribute('DateTime'));
  return date ? { date, hasTime: ci.getAttribute('TimeSet') === 'true' } : null;
}

function mapEnlargementToSize(enlargement: string | null): ElementSize {
  switch (enlargement) {
    // i2's default (Single) is ZN's default (medium); see exportANX's inverse.
    case 'ICEnlargeSingle': return 'medium';
    case 'ICEnlargeDouble': return 'large';
    case 'ICEnlargeTriple': return 96;
    default: return 'medium';
  }
}

function mapArrowDirection(arrowStyle: string | null): LinkDirection {
  switch (arrowStyle) {
    case 'ArrowOnHead': return 'forward';
    case 'ArrowOnTail': return 'backward';
    case 'ArrowOnBoth': return 'both';
    case 'ArrowNone':
    default: return 'none';
  }
}

function mapDotStyleToLinkStyle(dotStyle: string | null): LinkStyle {
  switch (dotStyle) {
    case 'DotStyleDashed': return 'dashed';
    case 'DotStyleDotted': return 'dotted';
    case 'DotStyleSolid':
    default: return 'solid';
  }
}

function mapGradeToConfidence(grade: number): Confidence | null {
  if (grade <= 0 || grade > 5) return null;
  return (grade * 20) as Confidence;
}

/** Companion attribute of a graded property, as written by exportANX */
const GRADING_SUFFIX = ' (cotation)';

/** The dossier's grid as the chart's grades read in it: the code of each grade index (0 = not graded) */
interface GradeGrid {
  scale: EvaluationScale;
  one: readonly (string | null)[];
  two: readonly (string | null)[];
}

/**
 * Codes of the grid for each index of a chart grade (GradeOne, GradeTwo), or
 * null when the chart grades on another grid. A chart without grade labels
 * (as exportANX writes it) counts in grid positions, A = 1. With labels, each
 * one must start with a code of the grid ("B", "B - Usually reliable"): an
 * i2 chart only stores positions, and a position in another grid means
 * something else.
 */
function chartGradeCodes(chart: globalThis.Element, grade: 'GradeOne' | 'GradeTwo', codes: readonly string[]): (string | null)[] | null {
  const declared = Array.from(chart.children).find((c) => c.localName === grade);
  const labels = declared ? Array.from(declared.querySelectorAll('String')).map((el) => (el.getAttribute('Text') ?? '').trim()) : [];
  if (labels.length === 0) return [null, ...codes];
  const mapped: (string | null)[] = [];
  for (const label of labels) {
    if (label === '' || label === '-') { mapped.push(null); continue; }
    const code = /^([A-Za-z0-9])(?![A-Za-z0-9])/.exec(label)?.[1].toUpperCase();
    if (!code || !codes.includes(code)) return null;
    mapped.push(code);
  }
  return mapped;
}

/** How the chart's grades read in the dossier's grid; null reads them as a 1-5 confidence */
function chartGradeGrid(chart: globalThis.Element, model: EvaluationModel): GradeGrid | null {
  const scale = getModelScale(model);
  if (!scale) return null;
  const grid = EVALUATION_GRIDS[scale];
  const one = chartGradeCodes(chart, 'GradeOne', grid.sources);
  const two = chartGradeCodes(chart, 'GradeTwo', grid.infos);
  return one && two ? { scale, one, two } : null;
}

/** Grades of a card or a chart item: codes of the dossier's grid, else a 1-5 confidence */
function gradesToGrading(
  one: number,
  two: number,
  gradeGrid: GradeGrid | null,
): { confidence?: number; evaluation?: Evaluation } {
  if (!gradeGrid) {
    const confidence = mapGradeToConfidence(one);
    return confidence === null ? {} : { confidence };
  }
  const evaluation = sanitizeEvaluation({ scale: gradeGrid.scale, source: gradeGrid.one[one], info: gradeGrid.two[two] });
  return evaluation ? { evaluation } : {};
}

/** "NN%" or a code of the model's grid ("B2", "B-", "-2") back to a grading, null when it is neither */
function parseGradingCode(
  text: string,
  model: EvaluationModel,
): { confidence?: number; evaluation?: Evaluation } | null {
  const value = text.trim();
  const pct = /^(\d{1,3})%$/.exec(value);
  if (pct) {
    const n = parseInt(pct[1], 10);
    return n <= 100 ? { confidence: n } : null;
  }
  const scale = getModelScale(model);
  if (!scale || value.length !== 2) return null;
  const grid = EVALUATION_GRIDS[scale];
  const source = value[0] === '-' ? null : value[0].toUpperCase();
  const info = value[1] === '-' ? null : value[1];
  if (source === null && info === null) return null;
  if ((source !== null && !grid.sources.includes(source)) || (info !== null && !grid.infos.includes(info))) return null;
  return { evaluation: { scale, source, info } };
}

function mapDataType(dataType: string): PropertyType {
  switch (dataType) {
    case 'AttNumber': return 'number';
    case 'AttTime': return 'date';
    case 'AttFlag': return 'boolean';
    case 'AttText':
    default: return 'text';
  }
}

const ICON_MAP: Record<string, string> = {
  'person': 'user',
  'prisoff': 'user',
  'prisoff us': 'user',
  'person (faceless)': 'user',
  'woman': 'user',
  'car': 'car',
  'motor vehicle': 'car',
  'van': 'truck',
  'minibus': 'truck',
  'train': 'train-front',
  'terminal': 'plane',
  'place': 'map-pin',
};

function mapIconFile(iconFile: string | null): string | null {
  if (!iconFile) return null;
  return ICON_MAP[iconFile.toLowerCase().replace(/\.png$/i, '')] ?? null;
}

// ============================================================================
// LOOKUP BUILDERS
// ============================================================================

function buildStrengthLookup(doc: Document): Map<string, { name: string; dotStyle: string }> {
  const map = new Map<string, { name: string; dotStyle: string }>();
  for (const el of Array.from(doc.querySelectorAll('StrengthCollection > Strength'))) {
    const id = el.getAttribute('Id') || '';
    const name = el.getAttribute('Name') || '';
    const dotStyle = el.getAttribute('DotStyle') || 'DotStyleSolid';
    if (id) map.set(id, { name, dotStyle });
    if (name && name !== id) map.set(name, { name, dotStyle });
  }
  return map;
}

function buildEntityTypeLookup(doc: Document): Map<string, { colour: number; iconFile: string }> {
  const map = new Map<string, { colour: number; iconFile: string }>();
  for (const el of Array.from(doc.querySelectorAll('EntityTypeCollection > EntityType'))) {
    const name = el.getAttribute('Name') || '';
    const colour = parseInt(el.getAttribute('Colour') || '0', 10);
    const iconFile = el.getAttribute('IconFile') || '';
    if (name) map.set(name, { colour, iconFile });
  }
  return map;
}

function buildLinkTypeLookup(doc: Document): Map<string, { colour: number }> {
  const map = new Map<string, { colour: number }>();
  for (const el of Array.from(doc.querySelectorAll('LinkTypeCollection > LinkType'))) {
    const name = el.getAttribute('Name') || '';
    const colour = parseInt(el.getAttribute('Colour') || '0', 10);
    if (name) map.set(name, { colour });
  }
  return map;
}

function buildDbPropertyTypeLookup(doc: Document): Map<string, { name: string; dataType: string }> {
  const map = new Map<string, { name: string; dataType: string }>();
  for (const el of Array.from(doc.querySelectorAll('DatabasePropertyType'))) {
    const id = el.getAttribute('Id') || '';
    const name = el.getAttribute('Name') || '';
    const dataType = el.getAttribute('DataType') || 'AttText';
    if (id) map.set(id, { name, dataType });
  }
  return map;
}

/** Attribute classes by id; `shown`: ticked "Show on chart" in i2 (Visible) */
function buildAttributeClassLookup(doc: Document): Map<string, { name: string; type: string; shown: boolean }> {
  const map = new Map<string, { name: string; type: string; shown: boolean }>();
  for (const el of Array.from(doc.querySelectorAll('AttributeClassCollection > AttributeClass'))) {
    const id = el.getAttribute('Id') || '';
    const name = el.getAttribute('Name') || '';
    const type = el.getAttribute('Type') || 'AttText';
    if (id) map.set(id, { name, type, shown: el.getAttribute('Visible') === 'true' });
  }
  return map;
}

/** Most properties shown on the canvas (Views panel) */
const MAX_DISPLAYED_PROPERTIES = 3;

/** Parse lcx:LibraryCatalogue type hierarchy → Map<TypeName, non-abstract ancestor names[]> */
function parseTypeHierarchy(doc: Document): Map<string, string[]> {
  interface TypeEntry {
    guid: string;
    name: string;
    parentGuid: string | null;
    isAbstract: boolean;
  }

  const types: TypeEntry[] = [];
  // lcx:Type elements live inside lcx:LibraryCatalogue
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    if (el.localName !== 'Type' || !el.getAttribute('tGUID')) continue;
    const guid = el.getAttribute('tGUID')!;
    const name = el.querySelector('TypeName')?.textContent?.trim() || '';
    const parentGuid = el.getAttribute('kindOf') || null;
    const isAbstract = el.getAttribute('abstract') === 'true';
    types.push({ guid, name, parentGuid, isAbstract });
  }

  if (types.length === 0) return new Map();

  const guidToEntry = new Map(types.map(te => [te.guid, te]));
  const result = new Map<string, string[]>();

  for (const entry of types) {
    if (entry.isAbstract) continue;
    const ancestors: string[] = [];
    let current = entry.parentGuid ? guidToEntry.get(entry.parentGuid) : undefined;
    while (current) {
      if (!current.isAbstract && current.name) {
        ancestors.push(current.name);
      }
      current = current.parentGuid ? guidToEntry.get(current.parentGuid) : undefined;
    }
    result.set(entry.name, ancestors);
  }
  return result;
}

// Fields to skip when importing DatabaseProperties
const SKIP_DB_PROPERTIES = new Set([
  'Icon', 'Grade', 'TextChart Source Reference', 'TextChart Source Type',
  'TextChart Source Link', 'TextChart Occurrences',
]);

// ============================================================================
// MAIN IMPORT
// ============================================================================

export async function importANX(
  content: string,
  targetDossierId: DossierId,
): Promise<ImportResult> {
  const result: ImportResult = emptyImportResult();

  try {
    const rows = new ImportedRows();
    const parser = new DOMParser();
    const sanitized = sanitizeANXContent(content);
    const doc = parser.parseFromString(sanitized, 'application/xml');

    const parseError = doc.querySelector('parsererror');
    if (parseError) {
      result.errors.push(t('errors.parseError'));
      return result;
    }

    const chart = doc.documentElement;
    if (!chart || chart.localName !== 'Chart') {
      result.errors.push(t('errors.invalidChart'));
      return result;
    }

    // Grading model of the target dossier, which tells how grades are read
    const evalModel = getEvaluationModel(await db.dossiers.get(targetDossierId));
    const gradeGrid = chartGradeGrid(chart, evalModel);
    const strengthLookup = buildStrengthLookup(doc);
    const entityTypeLookup = buildEntityTypeLookup(doc);
    const linkTypeLookup = buildLinkTypeLookup(doc);
    const dbPropTypeLookup = buildDbPropertyTypeLookup(doc);
    const attrClassLookup = buildAttributeClassLookup(doc);
    const typeHierarchy = parseTypeHierarchy(doc);
    // Attributes shown on the chart in i2, in order of first use: shown on the canvas too
    const shownKeys: string[] = [];
    // Images embedded in the chart (custom icons), by "<name>,Screen,Icon"
    const customImages = new Map<string, string>();
    for (const ci of Array.from(doc.querySelectorAll('CustomImageCollection > CustomImage'))) {
      const id = ci.getAttribute('Id');
      const data = ci.getAttribute('Data');
      if (id && data) customImages.set(id, data);
    }
    // Entities showing an embedded image of their own: it becomes their media
    const entityImages: { element: Element; data: string }[] = [];

    /** Properties of the attributes of a chart item, entity or link */
    const attributeProperties = (ci: globalThis.Element): Property[] => {
      const props: Property[] = [];
      for (const attr of Array.from(ci.querySelectorAll('AttributeCollection > Attribute'))) {
        const refId = attr.getAttribute('AttributeClassReference') || '';
        const className = attr.getAttribute('AttributeClass') || '';
        const value = attr.getAttribute('Value') || '';
        if (!value) continue;

        const acDef = attrClassLookup.get(refId);
        const key = className || acDef?.name || refId;
        props.push({ key, value, type: mapDataType(acDef?.type || 'AttText') });
        if (acDef?.shown && !shownKeys.includes(key)) shownKeys.push(key);
      }
      // "<X> (cotation)" is the grading of the property X of the same item
      const graded = new Set<Property>();
      return props.filter((prop) => {
        if (!prop.key.endsWith(GRADING_SUFFIX)) return true;
        const key = prop.key.slice(0, -GRADING_SUFFIX.length);
        const target = props.find((p) => p.key === key && !graded.has(p));
        const grading = target ? parseGradingCode(String(prop.value), evalModel) : null;
        if (!target || !grading) return true;
        Object.assign(target, grading);
        graded.add(target);
        return false;
      });
    };

    // EntityId → ElementId mapping
    const entityIdMap = new Map<string, ElementId>();

    const chartItems = Array.from(doc.querySelectorAll('ChartItemCollection > ChartItem'));
    // Raw i2 coordinates, rescaled once every entity is read
    const placements: Array<{ element: Element; x: number | null; y: number | null }> = [];

    // ================================================================
    // PASS 1: ENTITIES
    // ================================================================
    for (const ci of chartItems) {
      const endEl = ci.querySelector('End');
      const entityEl = endEl?.querySelector('Entity');
      if (!endEl || !entityEl) continue;

      // EntityId is present in iBase exports; ChartItem.Id is used in standard exports
      const entityId = entityEl.getAttribute('EntityId') || ci.getAttribute('Id');
      if (!entityId) {
        result.warnings.push(t('warnings.entityNoId'));
        continue;
      }

      const newId = generateUUID() as ElementId;
      entityIdMap.set(entityId, newId);

      // ── Label ──
      const labelIsIdentity = entityEl.getAttribute('LabelIsIdentity') === 'true';
      const identity = entityEl.getAttribute('Identity') || '';
      const chartLabel = ci.getAttribute('Label') || '';
      const label = (labelIsIdentity && identity ? identity : chartLabel) || identity || chartLabel || `Entity ${entityId}`;

      // ── Notes (Description + Card[0].Text) ──
      const description = ci.getAttribute('Description') || '';
      const cards = Array.from(entityEl.querySelectorAll('CardCollection > Card'));
      const card0Text = cards.length > 0 ? (cards[0].getAttribute('Text') || '') : '';
      const notes = [description, card0Text].filter(Boolean).join('\n').trim();

      // ── Position ──
      const x = parseFloat(endEl.getAttribute('X') || '0');
      const y = parseFloat(endEl.getAttribute('Y') || '0');

      // ── IconStyle ──
      const iconStyle = entityEl.querySelector('IconStyle');
      const enlargement = iconStyle?.getAttribute('Enlargement') || null;
      const typeName = iconStyle?.getAttribute('Type') || '';
      const ownIcon = iconStyle?.getAttribute('OverrideTypeIcon') === 'true' ? iconStyle.getAttribute('TypeIconName') : null;
      const imageData = ownIcon ? customImages.get(`${ownIcon},Screen,Icon`) : undefined;

      // ── EntityType lookup ──
      const entityType = entityTypeLookup.get(typeName);
      const iconFile = entityType?.iconFile ?? '';

      // ── Color ──
      let color = DEFAULT_ELEMENT_VISUAL.color;
      if (entityType && entityType.colour !== 0) {
        color = colorrefToHex(entityType.colour);
      }

      // ── Border color (FrameStyle) ──
      const frameStyle = iconStyle?.querySelector('FrameStyle');
      let borderColor = darkenColor(color);
      if (frameStyle) {
        const frameColour = parseInt(frameStyle.getAttribute('Colour') || '0', 10);
        if (frameColour !== 0) {
          borderColor = colorrefToHex(frameColour);
        }
      }

      // ── Tags ──
      const tags: string[] = ['i2'];
      if (typeName) tags.push(typeName);
      const ancestors = typeHierarchy.get(typeName);
      if (ancestors) {
        for (const a of ancestors) {
          if (!tags.includes(a)) tags.push(a);
        }
      }

      // ── Grading ── confidence in the confidence model, the grid's grading in the others
      const gradeOne = parseInt(ci.getAttribute('GradeOneIndex') || '0', 10);
      const gradeTwo = parseInt(ci.getAttribute('GradeTwoIndex') || '0', 10);
      const grading = gradesToGrading(gradeOne, gradeTwo, gradeGrid);
      const confidence = (grading.confidence ?? null) as Confidence | null;

      // ── Properties ──
      const properties: Property[] = [];

      // Grade 2 (read into the grading in the grid models) & 3
      const gradeThree = parseInt(ci.getAttribute('GradeThreeIndex') || '0', 10);
      if (gradeTwo > 0 && !gradeGrid) properties.push({ key: 'i2_info_reliability', value: gradeTwo, type: 'number' });
      if (gradeThree > 0) properties.push({ key: 'i2_handling_code', value: gradeThree, type: 'number' });

      // DatabaseProperties
      for (const dbProp of Array.from(entityEl.querySelectorAll('DatabaseProperty'))) {
        const refId = dbProp.getAttribute('DatabasePropertyTypeReference') || '';
        const propName = dbProp.getAttribute('DatabasePropertyType') || '';
        const value = dbProp.getAttribute('Value') || '';
        if (!value) continue;

        const dbDef = dbPropTypeLookup.get(refId);
        const key = propName || dbDef?.name || refId;
        if (SKIP_DB_PROPERTIES.has(key)) continue;

        const propType = mapDataType(dbDef?.dataType || 'AttText');
        properties.push({ key, value, type: propType });
      }

      // AttributeCollection
      properties.push(...attributeProperties(ci));

      // i2 entity ID for traceability
      properties.push({ key: 'i2_entity_id', value: entityId, type: 'text' });

      // ── Source & Date from Card[0] ──
      let source = 'i2 ANB';
      let date: Date | null = null;
      if (cards.length > 0) {
        const card0 = cards[0];
        const dateStr = card0.getAttribute('DateTime');
        if (dateStr && card0.getAttribute('DateSet') === 'true') {
          const parsed = parseDateValue(dateStr);
          if (parsed) date = parsed;
        }
        const srcRef = card0.getAttribute('SourceReference') || '';
        const srcType = card0.getAttribute('SourceType') || '';
        if (srcRef || srcType) {
          source = [srcType, srcRef].filter(Boolean).join(' — ');
        }
      }

      // i2's own item date lives on the ChartItem; cards only carry their own
      const ciDate = readChartItemDate(ci);
      if (ciDate) date = ciDate.date;

      // Also check ChartItem-level source
      const ciSrcRef = ci.getAttribute('SourceReference') || '';
      const ciSrcType = ci.getAttribute('SourceType') || '';
      if (source === 'i2 ANB' && (ciSrcRef || ciSrcType)) {
        source = [ciSrcType, ciSrcRef].filter(Boolean).join(' — ');
      }

      // ── Events from all Cards ──
      const events: ElementEvent[] = [];
      for (let c = 0; c < cards.length; c++) {
        const card = cards[c];
        const eDateStr = card.getAttribute('DateTime');
        if (!eDateStr) continue;
        const eDate = parseDateValue(eDateStr);
        if (!eDate) continue;

        const eSrcRef = card.getAttribute('SourceReference') || '';
        const eSrcType = card.getAttribute('SourceType') || '';

        const eventGrading = gradesToGrading(
          parseInt(card.getAttribute('GradeOneIndex') || '0', 10),
          parseInt(card.getAttribute('GradeTwoIndex') || '0', 10),
          gradeGrid,
        );

        events.push({
          id: generateUUID(),
          date: eDate,
          // A card date is an instant; an empty end would mean "ongoing" in ZN
          dateEnd: eDate,
          label: card.getAttribute('Summary') || `Event ${c}`,
          description: card.getAttribute('Text') || undefined,
          source: [eSrcType, eSrcRef].filter(Boolean).join(' — ') || undefined,
          ...eventGrading,
        });
      }

      // ── Build Element ──
      const element: Element = importedElement(targetDossierId, {
        id: newId,
        label,
        notes,
        tags,
        properties,
        confidence,
        ...(grading.evaluation ? { evaluation: grading.evaluation } : {}),
        source,
        date,
        events,
        visual: {
          ...DEFAULT_ELEMENT_VISUAL,
          color,
          borderColor,
          size: mapEnlargementToSize(enlargement),
          icon: mapIconFile(iconFile),
        },
      });

      rows.addElement(element);
      placements.push({ element, x: isNaN(x) ? null : x, y: isNaN(y) ? null : y });
      if (imageData) entityImages.push({ element, data: imageData });
      result.elementsImported++;
    }

    // Same density as an .anb import, whatever wrote the chart: i2, or ZN at
    // any export scale (ANX_COORD_SCALE has changed once already).
    const positions = normalizeChartPositions(placements);
    placements.forEach((p, i) => { p.element.position = positions[i]; });
    // i2 places an entity by its centre: the node is drawn around that point
    const { dimensions } = computeNodeLayout(placements.map((p) => p.element));
    for (const p of placements) {
      const dims = dimensions.get(p.element.id);
      if (!dims || p.x === null || p.y === null) continue;
      p.element.position = { x: p.element.position.x - dims.width / 2, y: p.element.position.y - dims.height / 2 };
    }
    // Corners of links go through the same conversion as the entities
    const toCanvas = chartTransform(placements);

    // ================================================================
    // PASS 2: LINKS
    // ================================================================
    for (const ci of chartItems) {
      const linkEl = ci.querySelector('Link');
      if (!linkEl) continue;

      // iBase: End1Id/End2Id (Entity.EntityId); Standard: End1Reference/End2Reference (ChartItem.Id)
      const end1Id = linkEl.getAttribute('End1Id') || linkEl.getAttribute('End1Reference');
      const end2Id = linkEl.getAttribute('End2Id') || linkEl.getAttribute('End2Reference');
      if (!end1Id || !end2Id) {
        result.warnings.push(t('warnings.linkNoEndpoints'));
        continue;
      }

      const fromId = entityIdMap.get(end1Id);
      const toId = entityIdMap.get(end2Id);
      if (!fromId || !toId) {
        result.warnings.push(t('warnings.linkMissingEntity'));
        continue;
      }

      const linkLabel = ci.getAttribute('Label') || '';
      const linkNotes = ci.getAttribute('Description') || '';

      // ── Corners: bend points of a straight line ──
      const bendPoints = Array.from(linkEl.querySelectorAll(':scope > CornerCollection > Corner'))
        .map((c) => ({ x: parseFloat(c.getAttribute('X') || ''), y: parseFloat(c.getAttribute('Y') || '') }))
        .filter((c) => Number.isFinite(c.x) && Number.isFinite(c.y))
        .map(toCanvas);

      // ── LinkStyle ──
      const linkStyleEl = linkEl.querySelector('LinkStyle');
      const arrowStyle = linkStyleEl?.getAttribute('ArrowStyle') || 'ArrowNone';
      const lineWidth = parseInt(linkStyleEl?.getAttribute('LineWidth') || '1', 10);
      const strengthName = linkStyleEl?.getAttribute('Strength') || '';
      const typeName = linkStyleEl?.getAttribute('Type') || '';

      const direction = mapArrowDirection(arrowStyle);

      // ── Color: LineColour > LinkType.Colour ──
      let linkColor = DEFAULT_LINK_VISUAL.color;
      const lineColourAttr = linkStyleEl?.getAttribute('LineColour');
      if (lineColourAttr != null) {
        const lineColour = parseInt(lineColourAttr, 10);
        if (lineColour !== 0) linkColor = colorrefToHex(lineColour);
      }
      if (linkColor === DEFAULT_LINK_VISUAL.color && typeName) {
        const lt = linkTypeLookup.get(typeName);
        if (lt && lt.colour !== 0) linkColor = colorrefToHex(lt.colour);
      }

      // ── Style from Strength ──
      let style: LinkStyle = 'solid';
      if (strengthName) {
        const strength = strengthLookup.get(strengthName);
        if (strength) style = mapDotStyleToLinkStyle(strength.dotStyle);
      }

      // ── Tags ──
      const linkTags: string[] = ['i2'];
      if (typeName) linkTags.push(typeName);
      if (strengthName) linkTags.push(strengthName);

      // ── Grading ── as for entities
      const linkGrading = gradesToGrading(
        parseInt(ci.getAttribute('GradeOneIndex') || '0', 10),
        parseInt(ci.getAttribute('GradeTwoIndex') || '0', 10),
        gradeGrid,
      );

      // ── Link properties ──
      const linkProperties: Property[] = [];
      for (const dbProp of Array.from(linkEl.querySelectorAll('DatabaseProperty'))) {
        const refId = dbProp.getAttribute('DatabasePropertyTypeReference') || '';
        const propName = dbProp.getAttribute('DatabasePropertyType') || '';
        const value = dbProp.getAttribute('Value') || '';
        if (!value) continue;

        const dbDef = dbPropTypeLookup.get(refId);
        const key = propName || dbDef?.name || refId;
        if (SKIP_DB_PROPERTIES.has(key)) continue;

        linkProperties.push({ key, value, type: mapDataType(dbDef?.dataType || 'AttText') });
      }
      // Attributes of the link (i2, and ZN's own export, write them as for entities)
      linkProperties.push(...attributeProperties(ci));

      // ── Source & Date from Card[0] ──
      let linkSource = 'i2 ANB';
      let linkDate: Date | null = null;
      let linkHasTime = false;
      const linkCards = Array.from(linkEl.querySelectorAll('CardCollection > Card'));
      if (linkCards.length > 0) {
        const card0 = linkCards[0];
        const dateStr = card0.getAttribute('DateTime');
        if (dateStr && card0.getAttribute('DateSet') === 'true') {
          const parsed = parseDateValue(dateStr);
          if (parsed) linkDate = parsed;
          linkHasTime = card0.getAttribute('TimeSet') === 'true';
        }
        const srcRef = card0.getAttribute('SourceReference') || '';
        const srcType = card0.getAttribute('SourceType') || '';
        if (srcRef || srcType) linkSource = [srcType, srcRef].filter(Boolean).join(' — ');
      }
      // The item date shown by i2 is on the ChartItem, and wins over the first card
      const linkCiDate = readChartItemDate(ci);
      if (linkCiDate) {
        linkDate = linkCiDate.date;
        linkHasTime = linkCiDate.hasTime;
      }

      // ── Build Link ──
      const link: Link = importedLink(targetDossierId, fromId, toId, {
        label: linkLabel,
        notes: linkNotes,
        tags: linkTags,
        properties: linkProperties,
        confidence: (linkGrading.confidence ?? null) as Confidence | null,
        ...(linkGrading.evaluation ? { evaluation: linkGrading.evaluation } : {}),
        source: linkSource,
        date: linkDate,
        // The timeline reads dateRange, not `date`. A card date is an instant: end = start, since
        // an empty end means "ongoing" in ZN
        dateRange: linkDate
          ? { start: linkDate, end: linkDate, precision: linkHasTime ? 'minute' : 'day' }
          : null,
        directed: direction !== 'none',
        direction,
        visual: {
          ...DEFAULT_LINK_VISUAL,
          color: linkColor,
          style,
          thickness: Math.max(1, Math.min(10, lineWidth)),
        },
        ...(bendPoints.length > 0 ? { bendPoints } : {}),
      });

      rows.addLink(link);
      result.linksImported++;
    }

    // Embedded images → media of their elements (PNG, magenta transparent);
    // one file per image, however many entities show it
    if (entityImages.length > 0) {
      const { anxImageToPng } = await import('./anxImages');
      const { fileService } = await import('./fileService');
      const saved = new Map<string, Promise<string | null>>();
      for (const { element, data } of entityImages) {
        let assetId = saved.get(data);
        if (!assetId) {
          const name = `${(element.label || 'image').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60)}.png`;
          assetId = anxImageToPng(data)
            .then((png) => (png ? fileService.saveAsset(targetDossierId, new File([png], name, { type: 'image/png' })) : null))
            .then((asset) => asset?.id ?? null)
            .catch(() => null);
          saved.set(data, assetId);
        }
        const id = await assetId;
        if (id && !element.assetIds.includes(id)) {
          element.assetIds.push(id);
          result.assetsImported++;
        }
      }
    }

    await rows.write();

    // ── Dossier metadata ──
    const defaultDate = chart.getAttribute('DefaultDate');
    if (defaultDate) {
      const dossier = await db.dossiers.get(targetDossierId);
      if (dossier) {
        const metaText = `[i2 ANB] Default date: ${defaultDate}`;
        const existing = dossier.description?.trim();
        await db.dossiers.update(targetDossierId, {
          description: existing ? `${existing}\n${metaText}` : metaText,
          updatedAt: new Date(),
        });
      }
    }

    // Attributes shown on the chart in i2: shown on the canvas, after those the
    // dossier already shows, up to the limit
    if (shownKeys.length > 0) {
      const dossier = await db.dossiers.get(targetDossierId);
      if (dossier) {
        const displayed = dossier.settings.displayedProperties ?? [];
        const next = [...displayed, ...shownKeys.filter((k) => !displayed.includes(k))].slice(0, Math.max(MAX_DISPLAYED_PROPERTIES, displayed.length));
        if (next.length !== displayed.length) {
          await db.dossiers.update(targetDossierId, { settings: { ...dossier.settings, displayedProperties: next } });
        }
      }
    }

    await db.dossiers.update(targetDossierId, { updatedAt: new Date() });
    result.success = result.elementsImported > 0;
  } catch (error) {
    result.errors.push(t('errors.importError', {
      message: error instanceof Error ? error.message : t('errors.unknownError'),
    }));
  }

  return result;
}
