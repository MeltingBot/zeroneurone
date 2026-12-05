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

      // NEAR: value is "lat,lng,radiusKm" → serialize as "field NEAR lat,lng radiusKm"
      if (node.operator === 'near' && typeof node.value === 'string') {
        const parts = node.value.split(',');
        const lat = parts[0];
        const lng = parts[1];
        const radiusKm = parseFloat(parts[2]);
        const radiusStr = radiusKm < 1
          ? `${Math.round(radiusKm * 1000)}m`
          : `${radiusKm}km`;
        return `${field} NEAR ${lat},${lng} ${radiusStr}`;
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
      // Target is parsed as a single clause; wrap compound targets in parens so
      // the query round-trips (WITHIN 2 HOPS OF (a AND b)).
      const needsParens = node.target.type === 'and' || node.target.type === 'or';
      const inner = serializeNode(node.target, needsParens ? 'root' : 'not');
      const targetStr = needsParens ? `(${inner})` : inner;
      return `WITHIN ${node.hops} HOPS OF ${targetStr}`;
    }
  }
}

// ── Public API ──

export function serializeQuery(ast: QueryNode): string {
  return serializeNode(ast, 'root');
}
