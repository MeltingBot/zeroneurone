/**
 * Element <-> Y.Map mapper for Yjs collaboration
 *
 * IMPORTANT: Yjs nested types (Y.Text, Y.Array, Y.Map) can only be read/written
 * AFTER they are added to a Y.Doc. For initial creation (migration), we use
 * primitive values. For updates to existing maps, we use Y types.
 */

import * as Y from 'yjs';
import type { Element, ElementVisual, ElementEvent, GeoData, GeoPoint, GeoPolygon, Property, Position } from '../../types';
import { normalizeGeo } from '../../utils/geo';
import { sanitizeEvaluation } from '../../utils/evaluation';
import { DEFAULT_ELEMENT_VISUAL } from '../../types';
import { dateToYjs, dateFromYjs, dateRangeToYjs, dateRangeFromYjs, isDatePrecision, yFields, type YMeta, type YStored } from '../../types/yjs';

/** Fields of a point or polygon geo, as found in legacy Y.Map / plain objects */
type GeoFields = Omit<GeoPoint, 'type'> & Omit<GeoPolygon, 'type'> & { type: GeoData['type'] };

/**
 * Thrown by yMapToElement when no valid position can be read from the Y.Map.
 * Callers must catch this and decide: skip the update (preserve existing state)
 * or fall back to a known-good position. NEVER silently default to (0, 0):
 * doing so would silently overwrite a correct local position with junk during
 * a partial-sync window, which is exactly what caused the "all elements
 * pile up at origin during collab" bug.
 */
export class MissingPositionError extends Error {
  elementId: string;
  constructor(elementId: string) {
    super(`Element ${elementId} has no valid position in Y.Map`);
    this.name = 'MissingPositionError';
    this.elementId = elementId;
  }
}

// ============================================================================
// ELEMENT -> Y.MAP (FOR MIGRATION - uses primitive values)
// ============================================================================

/**
 * Convert an Element to a Y.Map for initial insertion into Y.Doc.
 * Uses primitive values that can be set before the map is added to a document.
 * After the map is in the document, nested Y types will be converted on first update.
 */
export function elementToYMap(element: Element): Y.Map<unknown> {
  const map = new Y.Map();

  // Simple fields (primitives)
  map.set('id', element.id);
  map.set('dossierId', element.dossierId);
  map.set('label', element.label);
  map.set('confidence', element.confidence);
  map.set('evaluation', element.evaluation ?? null);
  map.set('source', element.source);
  map.set('date', dateToYjs(element.date));
  map.set('parentGroupId', element.parentGroupId);
  map.set('isGroup', element.isGroup);
  map.set('isAnnotation', element.isAnnotation);
  map.set('isPositionLocked', element.isPositionLocked ?? false);

  // Notes as plain string (will be converted to Y.Text on first update)
  map.set('notes', element.notes || '');

  // Tags as plain array (will be converted to Y.Array on first update)
  map.set('tags', Array.isArray(element.tags) ? element.tags : []);

  // Properties as plain array of objects
  const props = Array.isArray(element.properties) ? element.properties : [];
  map.set('properties', props.map(prop => ({
    key: prop.key,
    value: serializePropertyValue(prop.value),
    type: prop.type || 'text',
    ...(prop.timeZone ? { timeZone: prop.timeZone } : {}),
  })));

  // Position as separate fields for better CRDT conflict resolution
  // Each coordinate is a separate field so Y.js can merge them independently
  map.set('positionX', element.position.x);
  map.set('positionY', element.position.y);
  // Keep legacy field for backwards compatibility during migration
  map.set('position', { x: element.position.x, y: element.position.y });

  // DateRange as plain object or null
  map.set('dateRange', dateRangeToYjs(element.dateRange));

  // Geo as plain object or null (serialized as-is, includes type discriminator)
  map.set('geo', element.geo ?? null);

  // Events as plain array of objects
  const events = Array.isArray(element.events) ? element.events : [];
  map.set('events', events.map(eventToPlainObject));

  // Visual as plain object
  map.set('visual', {
    color: element.visual.color,
    borderColor: element.visual.borderColor,
    borderWidth: element.visual.borderWidth,
    borderStyle: element.visual.borderStyle,
    shape: element.visual.shape,
    size: element.visual.size,
    icon: element.visual.icon,
    iconColor: element.visual.iconColor,
    image: element.visual.image,
    hideMedia: element.visual.hideMedia,
    customWidth: element.visual.customWidth,
    customHeight: element.visual.customHeight,
    fontSize: element.visual.fontSize,
  });

  // AssetIds as plain array
  map.set('assetIds', Array.isArray(element.assetIds) ? element.assetIds : []);

  // ChildIds as plain array
  map.set('childIds', Array.isArray(element.childIds) ? element.childIds : []);

  // Metadata
  map.set('_meta', {
    createdAt: dateToYjs(element.createdAt) || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  return map;
}

// ============================================================================
// Y.MAP -> ELEMENT
// ============================================================================

/**
 * Convert a Y.Map to an Element.
 * Handles both Y types and primitive values (for backward compatibility).
 */
export function yMapToElement(ymap: Y.Map<unknown>): Element {
  const notesRaw = ymap.get('notes');
  const tagsRaw = ymap.get('tags');
  const propsRaw = ymap.get('properties');
  const posRaw = ymap.get('position');
  const dateRangeRaw = ymap.get('dateRange');
  const geoRaw = ymap.get('geo');
  const eventsRaw = ymap.get('events');
  const visualRaw = ymap.get('visual');
  const assetIdsRaw = ymap.get('assetIds');
  const childIdsRaw = ymap.get('childIds');
  const metaRaw = ymap.get('_meta');

  // Handle notes - can be Y.Text, plain string, or undefined
  const notes = notesRaw instanceof Y.Text
    ? notesRaw.toString()
    : (typeof notesRaw === 'string' ? notesRaw : '');

  // Handle tags - can be Y.Array or plain array
  const tags = tagsRaw instanceof Y.Array
    ? tagsRaw.toArray()
    : (Array.isArray(tagsRaw) ? tagsRaw : []);

  // Handle properties - can be Y.Array of Y.Map or plain array
  let properties: Property[] = [];
  if (propsRaw instanceof Y.Array) {
    properties = propsRaw.toArray().map((item) => {
      if (item instanceof Y.Map) {
        return parsePropertyFromYMap(item);
      }
      return parsePropertyFromPlain(item);
    });
  } else if (Array.isArray(propsRaw)) {
    properties = propsRaw.map(parsePropertyFromPlain);
  }

  // Handle position - prefer separate fields for CRDT, fallback to nested object.
  // If none yields a valid (finite numeric) pair, throw MissingPositionError so
  // callers can decide how to recover. Returning {0,0} silently is what made
  // the collab race destructive (see MissingPositionError docstring).
  const posX = ymap.get('positionX');
  const posY = ymap.get('positionY');
  let position: Position | null = null;

  if (typeof posX === 'number' && typeof posY === 'number' &&
      Number.isFinite(posX) && Number.isFinite(posY)) {
    position = { x: posX, y: posY };
  } else if (posRaw instanceof Y.Map) {
    const x = posRaw.get('x');
    const y = posRaw.get('y');
    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) {
      position = { x, y };
    }
  } else if (posRaw && typeof posRaw === 'object') {
    const x = (posRaw as { x?: unknown }).x;
    const y = (posRaw as { y?: unknown }).y;
    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) {
      position = { x, y };
    }
  }

  if (position === null) {
    const id = (ymap.get('id') as string | undefined) ?? 'unknown';
    throw new MissingPositionError(id);
  }

  // Handle dateRange - can be Y.Map, plain object, or null
  const dateRange = dateRangeFromYjs(dateRangeRaw);

  // Handle geo - can be Y.Map, plain object (GeoData), or null
  let geo: GeoData | null = null;
  if (geoRaw instanceof Y.Map) {
    // Legacy Y.Map format: extract and normalize
    const g = yFields<GeoFields>(geoRaw);
    const type = g.get('type');
    if (type === 'polygon') {
      geo = {
        type: 'polygon',
        coordinates: g.get('coordinates') ?? [],
        center: g.get('center') ?? { lat: 0, lng: 0 },
        ...(g.get('shapeOrigin') ? { shapeOrigin: g.get('shapeOrigin') } : {}),
        ...(g.get('radius') != null ? { radius: g.get('radius') } : {}),
        ...(g.get('altitude') != null ? { altitude: g.get('altitude') } : {}),
        ...(g.get('extrude') != null ? { extrude: g.get('extrude') } : {}),
      };
    } else {
      geo = { type: 'point', lat: g.get('lat') ?? 0, lng: g.get('lng') ?? 0 };
    }
  } else if (geoRaw && typeof geoRaw === 'object') {
    // Plain object — normalize legacy format
    const g = geoRaw as Partial<GeoFields>;
    if (g.type === 'point' || g.type === 'polygon') {
      geo = geoRaw as GeoData;
    } else {
      geo = { type: 'point', lat: g.lat ?? 0, lng: g.lng ?? 0 };
    }
  }

  // Handle events - can be Y.Array or plain array
  let events: ElementEvent[] = [];
  if (eventsRaw instanceof Y.Array) {
    events = eventsRaw.toArray().map((item) => {
      if (item instanceof Y.Map) {
        return yMapToEvent(item);
      }
      return plainObjectToEvent(item);
    });
  } else if (Array.isArray(eventsRaw)) {
    events = eventsRaw.map(plainObjectToEvent);
  }

  // Handle visual - can be Y.Map or plain object
  const normalizeShape = (shape: string | undefined): string => {
    return shape ?? DEFAULT_ELEMENT_VISUAL.shape;
  };

  let visual = { ...DEFAULT_ELEMENT_VISUAL };
  if (visualRaw instanceof Y.Map) {
    const v = yFields<ElementVisual>(visualRaw);
    visual = {
      color: v.get('color') ?? DEFAULT_ELEMENT_VISUAL.color,
      borderColor: v.get('borderColor') ?? DEFAULT_ELEMENT_VISUAL.borderColor,
      borderWidth: v.get('borderWidth') ?? DEFAULT_ELEMENT_VISUAL.borderWidth,
      borderStyle: v.get('borderStyle') ?? DEFAULT_ELEMENT_VISUAL.borderStyle,
      shape: normalizeShape(v.get('shape')) as typeof DEFAULT_ELEMENT_VISUAL.shape,
      size: v.get('size') ?? DEFAULT_ELEMENT_VISUAL.size,
      icon: v.get('icon') ?? null,
      iconColor: v.get('iconColor'),
      image: v.get('image') ?? null,
      hideMedia: v.get('hideMedia'),
      customWidth: v.get('customWidth'),
      customHeight: v.get('customHeight'),
      fontSize: v.get('fontSize'),
    };
  } else if (visualRaw && typeof visualRaw === 'object') {
    const v = visualRaw as Partial<ElementVisual>;
    visual = {
      color: v.color ?? DEFAULT_ELEMENT_VISUAL.color,
      borderColor: v.borderColor ?? DEFAULT_ELEMENT_VISUAL.borderColor,
      borderWidth: v.borderWidth ?? DEFAULT_ELEMENT_VISUAL.borderWidth,
      borderStyle: v.borderStyle ?? DEFAULT_ELEMENT_VISUAL.borderStyle,
      shape: normalizeShape(v.shape) as typeof DEFAULT_ELEMENT_VISUAL.shape,
      size: v.size ?? DEFAULT_ELEMENT_VISUAL.size,
      icon: v.icon ?? null,
      iconColor: v.iconColor,
      image: v.image ?? null,
      hideMedia: v.hideMedia,
      customWidth: v.customWidth,
      customHeight: v.customHeight,
      fontSize: v.fontSize,
    };
  }

  // Handle assetIds - can be Y.Array or plain array
  const assetIds = assetIdsRaw instanceof Y.Array
    ? assetIdsRaw.toArray()
    : (Array.isArray(assetIdsRaw) ? assetIdsRaw : []);

  // Handle childIds - can be Y.Array or plain array
  const childIds = childIdsRaw instanceof Y.Array
    ? childIdsRaw.toArray()
    : (Array.isArray(childIdsRaw) ? childIdsRaw : []);

  // Handle metadata - can be Y.Map or plain object
  let createdAt = new Date();
  let updatedAt = new Date();
  if (metaRaw instanceof Y.Map) {
    const m = yFields<YMeta>(metaRaw);
    createdAt = dateFromYjs(m.get('createdAt')) || new Date();
    updatedAt = dateFromYjs(m.get('updatedAt')) || new Date();
  } else if (metaRaw && typeof metaRaw === 'object') {
    const m = metaRaw as Partial<YMeta>;
    createdAt = dateFromYjs(m.createdAt) || new Date();
    updatedAt = dateFromYjs(m.updatedAt) || new Date();
  }

  const fields = yFields<YStored<Element>>(ymap);
  return {
    id: fields.get('id') || '',
    dossierId: fields.get('dossierId') || '',
    label: fields.get('label') || '',
    notes,
    tags,
    properties,
    confidence: fields.get('confidence') ?? null,
    evaluation: readEvaluation(fields.get('evaluation')),
    source: fields.get('source') || '',
    date: dateFromYjs(fields.get('date')),
    dateRange,
    position,
    isPositionLocked: fields.get('isPositionLocked') ?? false,
    geo,
    events,
    visual,
    assetIds,
    parentGroupId: fields.get('parentGroupId') ?? null,
    isGroup: fields.get('isGroup') ?? false,
    isAnnotation: fields.get('isAnnotation') ?? false,
    childIds,
    createdAt,
    updatedAt,
  };
}

// ============================================================================
// PARTIAL UPDATE HELPERS
// ============================================================================

/**
 * Apply partial changes to an existing element Y.Map.
 * The map must already be part of a Y.Doc for this to work.
 */
export function updateElementYMap(
  ymap: Y.Map<unknown>,
  changes: Omit<Partial<Element>, 'visual'> & { visual?: Partial<ElementVisual> },
  ydoc: Y.Doc
): void {
  ydoc.transact(() => {
    if (changes.label !== undefined) {
      ymap.set('label', changes.label);
    }

    if (changes.notes !== undefined) {
      // Store as plain string - collaborative text editing would need different approach
      ymap.set('notes', changes.notes);
    }

    if (changes.tags !== undefined) {
      ymap.set('tags', changes.tags);
    }

    if (changes.properties !== undefined) {
      const cp = Array.isArray(changes.properties) ? changes.properties : [];
      ymap.set('properties', cp.map(prop => ({
        key: prop.key,
        value: serializePropertyValue(prop.value),
        type: prop.type || 'text',
        ...(prop.timeZone ? { timeZone: prop.timeZone } : {}),
      })));
    }

    if (changes.position !== undefined && changes.position !== null) {
      // Guard against partial / malformed position payloads. Writing NaN or
      // undefined to positionX/Y would propagate via CRDT and later read back
      // as MissingPositionError on every peer.
      const px = changes.position.x;
      const py = changes.position.y;
      if (typeof px === 'number' && typeof py === 'number' &&
          Number.isFinite(px) && Number.isFinite(py)) {
        ymap.set('positionX', px);
        ymap.set('positionY', py);
        ymap.set('position', { x: px, y: py });
      }
    }

    if (changes.geo !== undefined) {
      ymap.set('geo', changes.geo ?? null);
    }

    if (changes.visual !== undefined) {
      const currentVisual = ymap.get('visual') || {};
      const newVisual = typeof currentVisual === 'object' && !(currentVisual instanceof Y.Map)
        ? { ...currentVisual, ...changes.visual }
        : { ...changes.visual };
      ymap.set('visual', newVisual);
    }

    if (changes.events !== undefined) {
      const ev = Array.isArray(changes.events) ? changes.events : [];
      ymap.set('events', ev.map(eventToPlainObject));
    }

    if (changes.confidence !== undefined) {
      ymap.set('confidence', changes.confidence);
    }

    if (changes.evaluation !== undefined) {
      ymap.set('evaluation', changes.evaluation ?? null);
    }

    if (changes.source !== undefined) {
      ymap.set('source', changes.source);
    }

    if (changes.date !== undefined) {
      ymap.set('date', dateToYjs(changes.date));
    }

    if (changes.dateRange !== undefined) {
      ymap.set('dateRange', dateRangeToYjs(changes.dateRange));
    }

    if (changes.assetIds !== undefined) {
      ymap.set('assetIds', changes.assetIds);
    }

    if (changes.parentGroupId !== undefined) {
      ymap.set('parentGroupId', changes.parentGroupId);
    }

    if (changes.isGroup !== undefined) {
      ymap.set('isGroup', changes.isGroup);
    }

    if (changes.isAnnotation !== undefined) {
      ymap.set('isAnnotation', changes.isAnnotation);
    }

    if (changes.isPositionLocked !== undefined) {
      ymap.set('isPositionLocked', changes.isPositionLocked);
    }

    if (changes.childIds !== undefined) {
      ymap.set('childIds', changes.childIds);
    }

    // Always update updatedAt
    const currentMeta = ymap.get('_meta') || {};
    const newMeta = typeof currentMeta === 'object' && !(currentMeta instanceof Y.Map)
      ? { ...currentMeta, updatedAt: new Date().toISOString() }
      : { updatedAt: new Date().toISOString() };
    ymap.set('_meta', newMeta);
  });
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

function eventToPlainObject(event: ElementEvent): Record<string, unknown> {
  return {
    id: event.id,
    date: dateToYjs(event.date),
    dateEnd: dateToYjs(event.dateEnd),
    label: event.label,
    description: event.description || null,
    source: event.source || null,
    geo: event.geo || null,
    // Date values must go through the property serializer: Y.js would encode
    // a Date as an empty object for the other peers
    properties: event.properties
      ? event.properties.map((p) => ({ ...p, value: serializePropertyValue(p.value) }))
      : null,
    // Optional: only written when set, so older peers see the same shape
    ...(event.precision ? { precision: event.precision } : {}),
    ...(event.approximate ? { approximate: true } : {}),
    ...(event.timeZone ? { timeZone: event.timeZone } : {}),
  };
}

function eventPrecisionFromYjs(read: (key: string) => unknown): Pick<ElementEvent, 'precision' | 'approximate' | 'timeZone'> {
  const precision = read('precision');
  const timeZone = read('timeZone');
  return {
    ...(isDatePrecision(precision) ? { precision } : {}),
    ...(read('approximate') === true ? { approximate: true } : {}),
    ...(typeof timeZone === 'string' && timeZone ? { timeZone } : {}),
  };
}

function eventPropertiesFromYjs(raw: unknown): ElementEvent['properties'] {
  const list = raw instanceof Y.Array ? raw.toJSON() : raw;
  if (!Array.isArray(list)) return undefined;
  return list.map((p) => ({ ...p, value: deserializePropertyValue(p?.value) }));
}

function plainObjectToEvent(raw: unknown): ElementEvent {
  const obj = raw as Partial<YStored<ElementEvent>> & Record<string, unknown>;
  return {
    id: obj.id || '',
    date: dateFromYjs(obj.date) || new Date(),
    dateEnd: dateFromYjs(obj.dateEnd) || undefined,
    label: obj.label || '',
    description: obj.description || undefined,
    geo: normalizeGeo(obj.geo) || undefined,
    properties: eventPropertiesFromYjs(obj.properties),
    source: obj.source || undefined,
    ...eventPrecisionFromYjs((key) => obj[key]),
  };
}

function yMapToEvent(ymap: Y.Map<unknown>): ElementEvent {
  const geoMap = ymap.get('geo');
  let geoRaw: unknown = undefined;
  if (geoMap instanceof Y.Map) {
    geoRaw = geoMap.toJSON();
  } else if (geoMap && typeof geoMap === 'object') {
    geoRaw = geoMap;
  }
  const geo = normalizeGeo(geoRaw) || undefined;

  const fields = yFields<YStored<ElementEvent>>(ymap);
  return {
    id: fields.get('id') || '',
    date: dateFromYjs(fields.get('date')) || new Date(),
    dateEnd: dateFromYjs(fields.get('dateEnd')) || undefined,
    label: fields.get('label') || '',
    description: fields.get('description') || undefined,
    geo,
    properties: eventPropertiesFromYjs(fields.get('properties')),
    source: fields.get('source') || undefined,
    ...eventPrecisionFromYjs((key) => ymap.get(key)),
  };
}

/** A property as stored: value serialized (dates as { _type: 'date', value }) */
interface YProperty {
  key: string;
  value: unknown;
  type: Property['type'];
  timeZone?: string;
}

function parsePropertyFromYMap(map: Y.Map<unknown>): Property {
  const ymap = yFields<YProperty>(map);
  return {
    key: ymap.get('key') || '',
    value: deserializePropertyValue(ymap.get('value')),
    type: ymap.get('type') || 'text',
    ...propertyTimeZone(ymap.get('timeZone')),
  };
}

function parsePropertyFromPlain(raw: unknown): Property {
  const obj = raw as Partial<YProperty>;
  return {
    key: obj.key || '',
    value: deserializePropertyValue(obj.value),
    type: obj.type || 'text',
    ...propertyTimeZone(obj.timeZone),
  };
}

/** Source zone of a property, only written when set so older peers see the same shape */
function propertyTimeZone(raw: unknown): Pick<Property, 'timeZone'> {
  return typeof raw === 'string' && raw ? { timeZone: raw } : {};
}

function serializePropertyValue(value: Property['value']): unknown {
  if (value instanceof Date) {
    return { _type: 'date', value: value.toISOString() };
  }
  return value;
}

function deserializePropertyValue(value: unknown): Property['value'] {
  if (value && typeof value === 'object' && (value as { _type?: unknown })._type === 'date') {
    return new Date((value as { value: string }).value);
  }
  return value as Property['value'];
}

/** Evaluation stored as a plain object (or a Y.Map, should a peer write one) */
function readEvaluation(raw: unknown) {
  return sanitizeEvaluation(raw instanceof Y.Map ? raw.toJSON() : raw);
}
