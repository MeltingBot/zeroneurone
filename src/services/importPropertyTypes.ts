/**
 * Dates and URLs among imported properties. Formats that carry free
 * attributes (GraphML, GEXF, GML, DOT, GeoJSON, CSV) give them as text; a key
 * whose values are all dates becomes a date (or date-time) property, one whose
 * values are all URLs a link property. Decided per key over the whole import,
 * so that one key gets one type on every element; the day-month order of
 * `NN/NN/YYYY` dates too (see utils/textColumnType).
 */

import type { Property } from '../types';
import { dateFromText, textColumnType, urlsOf, type TextColumnType } from '../utils/textColumnType';
import { importMessage } from './importMessages';

export { textColumnType, type TextColumnType };

/** Property of a recognised column: its text as a date, or its URLs, one per line. */
export function typedTextValue(text: string, column: TextColumnType): Pick<Property, 'value' | 'type'> {
  if (column.type === 'link') return { value: urlsOf(text)?.join('\n') ?? text.trim(), type: 'link' };
  return { value: dateFromText(text, column.order) ?? text, type: column.type };
}

const isTextProperty = (p: Property): boolean =>
  (p.type === undefined || p.type === 'text') && typeof p.value === 'string';

/**
 * Types, in place, the text properties of imported elements or links: per
 * key, when every text value of that key is a date (or a URL). A key that also
 * holds values of another type somewhere is left as it is. Returns the keys
 * whose dates were read day first by default (see {@link dayMonthWarning}).
 * Keys in `keep` (the source file's own ids) stay as they are.
 */
export function typeTextProperties(items: Iterable<{ properties?: Property[] }>, keep: string[] = []): string[] {
  const assumed: string[] = [];
  const byKey = new Map<string, Property[]>();
  const mixed = new Set<string>();
  for (const item of items) {
    for (const p of item.properties ?? []) {
      if (!isTextProperty(p)) { mixed.add(p.key); continue; }
      const group = byKey.get(p.key);
      if (group) group.push(p);
      else byKey.set(p.key, [p]);
    }
  }
  for (const [key, props] of byKey) {
    if (mixed.has(key) || keep.includes(key)) continue;
    const column = textColumnType(props.map((p) => p.value));
    if (!column) continue;
    if (column.assumedOrder) assumed.push(key);
    for (const p of props) {
      if (typeof p.value !== 'string' || !p.value.trim()) continue;
      Object.assign(p, typedTextValue(p.value, column));
    }
  }
  return assumed;
}

/** Warning naming the keys whose dates were read day first by default; null when none. */
export function dayMonthWarning(keys: Iterable<string>): string | null {
  const list = [...new Set(keys)];
  return list.length > 0 ? importMessage('common.ambiguousDayMonth', { keys: list.join(', ') }) : null;
}
