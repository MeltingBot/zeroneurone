/**
 * What every importer starts from: an empty result, an element and a link
 * with the defaults of an imported item, and the messages of its format.
 *
 * Imported items take the neutral look of the dossier (DEFAULT_ELEMENT_VISUAL,
 * DEFAULT_LINK_VISUAL), unlike items created on the canvas (yjs/factories).
 */

import { DEFAULT_ELEMENT_VISUAL, DEFAULT_LINK_VISUAL } from '../types';
import type { DossierId, Element, ElementId, Link } from '../types';
import { generateUUID } from '../utils';
import { importMessage } from './importMessages';
import type { ImportResult } from './importService';

/** A result with nothing imported yet */
export function emptyImportResult(): ImportResult {
  return {
    success: false,
    elementsImported: 0,
    linksImported: 0,
    assetsImported: 0,
    reportImported: false,
    errors: [],
    warnings: [],
  };
}

/** An imported element: a new id, the defaults, then `fields` */
export function importedElement(dossierId: DossierId, fields: Partial<Element>): Element {
  const now = new Date();
  return {
    id: generateUUID(),
    dossierId,
    label: '',
    notes: '',
    tags: [],
    properties: [],
    confidence: null,
    source: '',
    date: null,
    dateRange: null,
    position: { x: 0, y: 0 },
    isPositionLocked: false,
    geo: null,
    events: [],
    visual: { ...DEFAULT_ELEMENT_VISUAL },
    assetIds: [],
    parentGroupId: null,
    isGroup: false,
    isAnnotation: false,
    childIds: [],
    createdAt: now,
    updatedAt: now,
    ...fields,
  };
}

/** An imported link: a new id, the defaults (undirected, automatic handles), then `fields` */
export function importedLink(dossierId: DossierId, fromId: ElementId, toId: ElementId, fields: Partial<Link> = {}): Link {
  const now = new Date();
  return {
    id: generateUUID(),
    dossierId,
    fromId,
    toId,
    sourceHandle: null,
    targetHandle: null,
    label: '',
    notes: '',
    tags: [],
    properties: [],
    directed: false,
    direction: 'none',
    confidence: null,
    source: '',
    date: null,
    dateRange: null,
    visual: { ...DEFAULT_LINK_VISUAL },
    curveOffset: { x: 0, y: 0 },
    createdAt: now,
    updatedAt: now,
    ...fields,
  };
}

/** Messages of a format, `importData:<format>.<key>` (French before i18next starts) */
export function importT(format: string): (key: string, options?: Record<string, unknown>) => string {
  return (key, options) => importMessage(`${format}.${key}`, options);
}
