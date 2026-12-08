// ZNQuery Serializer — AST → ZNQuery text
// Wraps every nested group in parentheses (the groups of the visual
// builder stay visible in the text), dates as ISO, quoted strings.

import type { QueryNode, QueryCondition } from './types';
import { OPERATOR_SYMBOLS, REGEX_LITERAL } from './types';

// ── Field serialization ──

function serializeField(field: string): string {
  // Quote if contains spaces or special chars
  if (/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(field)) {
    return field;
  }
  return `"${field.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

// ── Value serialization ──

function serializeValue(value: QueryCondition['value'], operator: QueryCondition['operator']): string {
  if (value === null) return '';

  if (value instanceof Date) {
    // ISO date: YYYY-MM-DD
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  if (typeof value === 'number') {
    return String(value);
  }

  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  // String: check if it's a regex pattern (stored as /pattern/ or /pattern/i)
  if (typeof value === 'string' && operator === 'matches' && REGEX_LITERAL.test(value)) {
    return value; // Already in /pattern/ format
  }

  // Regular string: quote it
  const str = typeof value === 'string' ? value : String(value);
  return `"${str.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

// ── Node serialization ──

type ParentContext = 'root' | 'and' | 'or' | 'not';

function serializeNode(node: QueryNode, parent: ParentContext): string {
  switch (node.type) {
    case 'condition': {
      const field = serializeField(node.field);

      // IN: value is string[] → serialize as "field IN ("a", "b")"
      if (node.operator === 'in' && Array.isArray(node.value)) {
        const items = node.value.map(v => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
        return `${field} IN (${items.join(', ')})`;
      }

      // INSIDE: value is "lat lng;lat lng;…[|marginMin]" → "field INSIDE (lat lng, lat lng, …) [marginMin]min"
      if (node.operator === 'inside' && typeof node.value === 'string') {
        const [ring, margin] = node.value.split('|');
        return `${field} INSIDE (${ring.split(';').join(', ')})${margin !== undefined ? ` ${parseFloat(margin)}min` : ''}`;
      }

      // NEAR: value is "lat,lng,radiusKm" → serialize as "field NEAR lat,lng radiusKm"
      if (node.operator === 'near' && typeof node.value === 'string') {
        const parts = node.value.split(',');
        const lat = parts[0];
        const lng = parts[1];
        const radiusKm = parseFloat(parts[2]);
        const radiusStr = radiusKm < 1
          ? `${Math.round(radiusKm * 1000)}m`
          : `${radiusKm}km`;
        const margin = parts[3] !== undefined ? ` ${parseFloat(parts[3])}min` : '';
        return `${field} NEAR ${lat},${lng} ${radiusStr}${margin}`;
      }

      const op = OPERATOR_SYMBOLS[node.operator];
      if (node.operator === 'exists' || node.operator === 'not_exists') {
        return `${field} ${op}`;
      }
      const val = serializeValue(node.value, node.operator);
      return `${field} ${op} ${val}`;
    }

    case 'and': {
      const parts = node.children.map(c => serializeNode(c, 'and'));
      const text = parts.join(' AND ');
      // A nested group keeps its parentheses even where precedence makes them
      // optional (AND inside OR): the text shows the structure that was built
      if (parent !== 'root') {
        return `(${text})`;
      }
      return text;
    }

    case 'or': {
      const parts = node.children.map(c => serializeNode(c, 'or'));
      const text = parts.join(' OR ');
      // A nested group keeps its parentheses, needed or not (see AND)
      if (parent !== 'root') {
        return `(${text})`;
      }
      return text;
    }

    case 'not': {
      const inner = serializeNode(node.child, 'not');
      return `NOT ${inner}`;
    }

    case 'within': {
      const hops = node.minHops ? `${node.minHops}..${node.hops}` : `${node.hops}`;
      const way = node.direction === 'from' ? 'FROM' : node.direction === 'to' ? 'TO' : 'OF';
      return `WITHIN ${hops} HOPS ${way} ${clauseOf(node.target)}${viaOf(node.via)}`;
    }

    case 'path': {
      const ends = node.directed ? `FROM ${clauseOf(node.from)} TO ${clauseOf(node.to)}` : `BETWEEN ${clauseOf(node.from)} AND ${clauseOf(node.to)}`;
      const max = node.maxHops !== undefined ? ` MAX ${node.maxHops} HOPS` : '';
      return `PATH ${ends}${max}${viaOf(node.via)}`;
    }

    case 'shares': {
      const way = node.direction === 'from' ? 'FROM' : node.direction === 'to' ? 'TO' : 'WITH';
      return `SHARES CONTACT ${way} ${clauseOf(node.target)} WITHIN ${durationOf(node.marginMs)}`;
    }
  }
}

/**
 * A sub-query read as a single clause (a graph predicate's target, its VIA):
 * a compound one in parentheses, so that the query round-trips
 * (WITHIN 2 HOPS OF (a AND b)).
 */
function clauseOf(node: QueryNode): string {
  const needsParens = node.type === 'and' || node.type === 'or';
  const inner = serializeNode(node, needsParens ? 'root' : 'not');
  return needsParens ? `(${inner})` : inner;
}

function viaOf(via: QueryNode | undefined): string {
  return via === undefined ? '' : ` VIA ${clauseOf(via)}`;
}

/** A duration in the largest whole unit: 2d, 1h, 30min. */
function durationOf(ms: number): string {
  if (ms > 0 && ms % 86_400_000 === 0) return `${ms / 86_400_000}d`;
  if (ms > 0 && ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  return `${ms / 60_000}min`;
}

// ── Public API ──

export function serializeQuery(ast: QueryNode): string {
  return serializeNode(ast, 'root');
}
