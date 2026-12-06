/**
 * Properties as the Y.Doc stores them, shared by elements, links and events.
 *
 * A property is stored as a plain object: its value serialized (a Date as
 * { _type: 'date', value }, which Y.js would otherwise encode as an empty
 * object), optional fields only written when set so that ungraded values keep
 * the shape older peers write.
 */
import * as Y from 'yjs';
import type { Property } from '../../types';
import { sanitizeGrading } from '../../utils/evaluation';

export function serializePropertyValue(value: Property['value']): unknown {
  if (value instanceof Date) {
    return { _type: 'date', value: value.toISOString() };
  }
  return value;
}

export function deserializePropertyValue(value: unknown): Property['value'] {
  if (value && typeof value === 'object' && (value as { _type?: unknown })._type === 'date') {
    return new Date((value as { value: string }).value);
  }
  return value as Property['value'];
}

/** A property as written into the Y.Doc */
export function propertyToYjs(prop: Property): Record<string, unknown> {
  return {
    key: prop.key,
    value: serializePropertyValue(prop.value),
    type: prop.type || 'text',
    ...(prop.timeZone ? { timeZone: prop.timeZone } : {}),
    ...sanitizeGrading(prop),
  };
}

/** A property read from the Y.Doc: a plain object, or a Y.Map should a peer write one */
export function propertyFromYjs(raw: unknown): Property {
  const obj = (raw instanceof Y.Map ? raw.toJSON() : raw ?? {}) as Record<string, unknown>;
  const timeZone = obj.timeZone;
  return {
    key: (obj.key as string) || '',
    value: deserializePropertyValue(obj.value),
    type: (obj.type as Property['type']) || 'text',
    ...(typeof timeZone === 'string' && timeZone ? { timeZone } : {}),
    ...sanitizeGrading(obj),
  };
}

/** The properties of an entity: a Y.Array or a plain array, anything else is none */
export function propertiesFromYjs(raw: unknown): Property[] {
  if (raw instanceof Y.Array) return raw.toArray().map(propertyFromYjs);
  return Array.isArray(raw) ? raw.map(propertyFromYjs) : [];
}
