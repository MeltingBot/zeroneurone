// ZNQuery Parser — Lexer + Recursive Descent Parser
// Text → AST (QueryNode) following grammar in spec §3.1
//
// Grammar:
//   query     := clause (LOGIC clause)*
//   clause    := '(' query ')' | NOT clause | within | path | shares | condition
//   within    := 'WITHIN' (NUMBER | NUMBER '..' NUMBER) ('HOPS'|'HOP') ('OF'|'FROM'|'TO') clause ['VIA' clause]
//   path      := 'PATH' ('BETWEEN' clause 'AND' clause | 'FROM' clause 'TO' clause) ['MAX' NUMBER ('HOPS'|'HOP')] ['VIA' clause]
//   shares    := 'SHARES' 'CONTACT' ('WITH'|'FROM'|'TO') clause 'WITHIN' NUMBER ('min'|'mn'|'h'|'d')
//                (docs/znquery-graphe-v1.md; PATH and SHARES are keywords only so followed, a property may bear their names)
//   LOGIC     := 'AND' | 'OR'
//   NOT       := 'NOT'
//   condition := field OPERATOR value
//              | field 'EXISTS'
//              | field 'NOT EXISTS'
//              | field 'NEAR' NUMBER ',' NUMBER NUMBER ('km'|'m') [NUMBER ('min'|'h')]
//                (the time margin: DataLake links only, near a position of their device)
//              | field 'INSIDE' '(' NUMBER NUMBER (',' NUMBER NUMBER)* ')' [NUMBER ('min'|'h')]
//                (a zone: its vertices, latitude then longitude; the margin as NEAR's)
//   field     := IDENTIFIER | '"' STRING '"'
//   value     := '"' STRING '"' | NUMBER | DATE | BOOLEAN | REGEX

import type { QueryNode, QueryCondition, QueryWithin, QueryPath, QueryShares, QueryOperator, QueryValue, ParseResult, ParseError, HopDirection } from './types';
import { PATH_DEFAULT_HOPS, PATH_MAX_HOPS } from './types';
import { refusedMatches } from './matchesCheck';
import { dateOrderOf, matchLocalDate, uiLanguage, type DateOrder } from '../../utils/localDate';

// ── Token types ──

type TokenType =
  | 'IDENTIFIER'   // unquoted field name or keyword
  | 'STRING'       // "quoted string"
  | 'NUMBER'       // 42, 3.14, -7
  | 'DATE'         // 2024-01-15
  | 'BOOLEAN'      // true, false
  | 'REGEX'        // /pattern/ or /pattern/i
  | 'LPAREN'       // (
  | 'RPAREN'       // )
  | 'COMMA'        // ,
  | 'OP_EQ'        // =
  | 'OP_NEQ'       // !=
  | 'OP_GTE'       // >=
  | 'OP_LTE'       // <=
  | 'OP_GT'        // >
  | 'OP_LT'        // <
  | 'EOF';

interface Token {
  type: TokenType;
  value: string;
  position: number;
  /** Regex flags: 'i' (ignore case) or none */
  flags?: string;
}

// ── Lexer ──

// Date pattern: YYYY-MM-DD
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function tokenize(input: string, order: DateOrder): Token[] | ParseError {
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    // Skip whitespace
    if (/\s/.test(input[i])) {
      i++;
      continue;
    }

    const pos = i;

    // Comment: -- to end of line
    if (input[i] === '-' && input[i + 1] === '-' && (i + 2 >= input.length || input[i + 2] !== ' && false')) {
      // Actually check for -- comments properly
      if (input[i] === '-' && input[i + 1] === '-') {
        while (i < input.length && input[i] !== '\n') i++;
        continue;
      }
    }

    // Parentheses
    if (input[i] === '(') {
      tokens.push({ type: 'LPAREN', value: '(', position: pos });
      i++;
      continue;
    }
    if (input[i] === ')') {
      tokens.push({ type: 'RPAREN', value: ')', position: pos });
      i++;
      continue;
    }
    if (input[i] === ',') {
      tokens.push({ type: 'COMMA', value: ',', position: pos });
      i++;
      continue;
    }

    // Two-char operators: !=, >=, <=
    if (input[i] === '!' && input[i + 1] === '=') {
      tokens.push({ type: 'OP_NEQ', value: '!=', position: pos });
      i += 2;
      continue;
    }
    if (input[i] === '>' && input[i + 1] === '=') {
      tokens.push({ type: 'OP_GTE', value: '>=', position: pos });
      i += 2;
      continue;
    }
    if (input[i] === '<' && input[i + 1] === '=') {
      tokens.push({ type: 'OP_LTE', value: '<=', position: pos });
      i += 2;
      continue;
    }

    // Single-char operators: = > <
    if (input[i] === '=') {
      tokens.push({ type: 'OP_EQ', value: '=', position: pos });
      i++;
      continue;
    }
    if (input[i] === '>') {
      tokens.push({ type: 'OP_GT', value: '>', position: pos });
      i++;
      continue;
    }
    if (input[i] === '<') {
      tokens.push({ type: 'OP_LT', value: '<', position: pos });
      i++;
      continue;
    }

    // Quoted string: "..."
    if (input[i] === '"') {
      i++;
      let str = '';
      while (i < input.length && input[i] !== '"') {
        if (input[i] === '\\' && i + 1 < input.length) {
          // Escape sequences
          i++;
          if (input[i] === '"') str += '"';
          else if (input[i] === '\\') str += '\\';
          else if (input[i] === 'n') str += '\n';
          else str += input[i];
        } else {
          str += input[i];
        }
        i++;
      }
      if (i >= input.length) {
        return { message: 'Unterminated string', position: pos, expected: '"' };
      }
      i++; // skip closing "
      tokens.push({ type: 'STRING', value: str, position: pos });
      continue;
    }

    // Regex: /pattern/
    if (input[i] === '/') {
      i++;
      let pattern = '';
      while (i < input.length && input[i] !== '/') {
        if (input[i] === '\\' && i + 1 < input.length) {
          pattern += input[i] + input[i + 1];
          i += 2;
        } else {
          pattern += input[i];
          i++;
        }
      }
      if (i >= input.length) {
        return { message: 'Unterminated regex', position: pos, expected: '/' };
      }
      i++; // skip closing /
      // Optional i flag: ignore case (a word stuck to the regex is not a flag)
      let flags = '';
      if (input[i] === 'i' && !/[\w]/.test(input[i + 1] ?? '')) {
        flags = 'i';
        i++;
      }
      tokens.push({ type: 'REGEX', value: pattern, position: pos, flags });
      continue;
    }

    // Numbers (including negative): -42, 3.14, etc.
    // Negative numbers: only if '-' is followed by a digit and the previous token
    // is an operator or start of input (to avoid ambiguity with identifiers)
    if (input[i] === '-' && i + 1 < input.length && /\d/.test(input[i + 1])) {
      const prev = tokens[tokens.length - 1];
      const isAfterOperator = !prev || prev.type.startsWith('OP_') || prev.type === 'LPAREN' || prev.type === 'COMMA'
        || (prev.type === 'IDENTIFIER' && ['CONTAINS', 'STARTS', 'ENDS', 'LIKE', 'MATCHES', 'NEAR', 'INSIDE'].includes(prev.value.toUpperCase()))
        // A number after a number and a space (a vertex « lat -lng »): ZNQuery has no subtraction
        || (prev.type === 'NUMBER' && i > 0 && /\s/.test(input[i - 1]));
      if (isAfterOperator) {
        let num = '-';
        i++;
        while (i < input.length && /[\d.]/.test(input[i])) {
          num += input[i];
          i++;
        }
        // Check if it's a date: -YYYY-MM-DD won't happen (dates don't start with -)
        tokens.push({ type: 'NUMBER', value: num, position: pos });
        continue;
      }
    }

    // Number or Date: starts with digit
    if (/\d/.test(input[i])) {
      // A date as the interface language writes it (15/01/1982): the day, as the ISO one
      const local = matchLocalDate(input, i, order);
      if (local) {
        if (local.iso === null) {
          return { message: `Invalid date: '${input.slice(i, i + local.length)}'`, position: pos, expected: order === 'dmy' ? 'DD/MM/YYYY' : order === 'mdy' ? 'MM/DD/YYYY' : 'YYYY/MM/DD' };
        }
        tokens.push({ type: 'DATE', value: local.iso, position: pos });
        i += local.length;
        continue;
      }
      let num = '';
      while (i < input.length && /[\d.-]/.test(input[i])) {
        num += input[i];
        i++;
      }
      if (DATE_RE.test(num)) {
        tokens.push({ type: 'DATE', value: num, position: pos });
      } else {
        tokens.push({ type: 'NUMBER', value: num, position: pos });
      }
      continue;
    }

    // Identifier or keyword: starts with a letter (accented ones included:
    // `Identité`, `Société`) or _, then letters, digits, _ and dots
    if (/[\p{L}_]/u.test(input[i])) {
      let id = '';
      while (i < input.length && /[\p{L}\p{N}_.]/u.test(input[i])) {
        id += input[i];
        i++;
      }
      const upper = id.toUpperCase();
      if (upper === 'TRUE' || upper === 'FALSE') {
        tokens.push({ type: 'BOOLEAN', value: upper === 'TRUE' ? 'true' : 'false', position: pos });
      } else {
        tokens.push({ type: 'IDENTIFIER', value: id, position: pos });
      }
      continue;
    }

    // Unknown character
    return { message: `Unexpected character: '${input[i]}'`, position: pos };
  }

  tokens.push({ type: 'EOF', value: '', position: input.length });
  return tokens;
}

// ── Parser ──

class Parser {
  private tokens: Token[];
  private pos: number;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
    this.pos = 0;
  }

  private peek(): Token {
    return this.tokens[this.pos];
  }

  private advance(): Token {
    const t = this.tokens[this.pos];
    this.pos++;
    return t;
  }

  private expect(type: TokenType): Token {
    const t = this.peek();
    if (t.type !== type) {
      throw this.error(`Expected ${type}, got ${t.type} '${t.value}'`, t.position);
    }
    return this.advance();
  }

  private error(message: string, position: number, expected?: string): ParseError {
    return { message, position, expected };
  }

  // query := clause (LOGIC clause)*
  // Handle operator precedence: AND binds tighter than OR
  parse(): QueryNode {
    const node = this.parseOr();
    const eof = this.peek();
    if (eof.type !== 'EOF') {
      throw this.error(`Unexpected token '${eof.value}'`, eof.position);
    }
    return node;
  }

  // OR level: clause (OR clause)*
  private parseOr(): QueryNode {
    const children: QueryNode[] = [this.parseAnd()];

    while (this.peek().type === 'IDENTIFIER' && this.peek().value.toUpperCase() === 'OR') {
      this.advance(); // consume OR
      children.push(this.parseAnd());
    }

    if (children.length === 1) return children[0];
    return { type: 'or', children };
  }

  // AND level: clause (AND clause)*
  private parseAnd(): QueryNode {
    const children: QueryNode[] = [this.parseClause()];

    while (this.peek().type === 'IDENTIFIER' && this.peek().value.toUpperCase() === 'AND') {
      this.advance(); // consume AND
      children.push(this.parseClause());
    }

    if (children.length === 1) return children[0];
    return { type: 'and', children };
  }

  // clause := '(' query ')' | NOT clause | condition
  private parseClause(): QueryNode {
    const t = this.peek();

    // Parenthesized group
    if (t.type === 'LPAREN') {
      this.advance(); // consume (
      const node = this.parseOr();
      this.expect('RPAREN');
      return node;
    }

    // WITHIN n HOPS OF clause — graph reachability predicate
    if (t.type === 'IDENTIFIER' && t.value.toUpperCase() === 'WITHIN') {
      return this.parseWithin();
    }

    // PATH BETWEEN … AND … / PATH FROM … TO … — shortest paths
    if (t.type === 'IDENTIFIER' && t.value.toUpperCase() === 'PATH' && this.nextIs(['BETWEEN', 'FROM'])) {
      return this.parsePath();
    }

    // SHARES CONTACT WITH … WITHIN duration — a contact in common in time
    if (t.type === 'IDENTIFIER' && t.value.toUpperCase() === 'SHARES' && this.nextIs(['CONTACT'])) {
      return this.parseShares();
    }

    // NOT clause
    if (t.type === 'IDENTIFIER' && t.value.toUpperCase() === 'NOT') {
      // Check if this is "NOT EXISTS" (part of a condition) or standalone NOT
      // Look ahead: NOT followed by EXISTS means it's part of the preceding condition
      // But since we parse conditions starting from the field, and "NOT" at clause level
      // is a logical negation, we just consume NOT and parse the next clause
      // However, "field NOT EXISTS" is handled inside parseCondition.
      // At clause level, "NOT (...)" or "NOT condition" is logical NOT.
      this.advance(); // consume NOT
      const child = this.parseClause();
      return { type: 'not', child };
    }

    // Condition
    return this.parseCondition();
  }

  /** Is the token after the current one an identifier among `words` (upper case)? */
  private nextIs(words: string[]): boolean {
    const n = this.tokens[this.pos + 1];
    return n !== undefined && n.type === 'IDENTIFIER' && words.includes(n.value.toUpperCase());
  }

  /** Consumes an identifier among `words` (upper case) and returns it, or null without consuming. */
  private keyword(words: string[]): string | null {
    const t = this.peek();
    if (t.type !== 'IDENTIFIER' || !words.includes(t.value.toUpperCase())) return null;
    this.advance();
    return t.value.toUpperCase();
  }

  /** An optional `VIA clause`: the condition on the links a graph predicate follows. */
  private parseVia(): QueryNode | undefined {
    return this.keyword(['VIA']) === null ? undefined : this.parseClause();
  }

  // within := 'WITHIN' (n | m..n) ('HOPS'|'HOP') ('OF'|'FROM'|'TO') clause ['VIA' clause]
  private parseWithin(): QueryWithin {
    this.advance(); // consume WITHIN

    // Hops count (non-negative integer), or a range m..n
    const hopsTok = this.peek();
    if (hopsTok.type !== 'NUMBER') {
      throw this.error('Expected a number of hops after WITHIN', hopsTok.position, 'number');
    }
    this.advance();
    const range = hopsTok.value.match(/^(\d+)\.\.(\d+)$/);
    let minHops: number | undefined;
    let hops: number;
    if (range) {
      minHops = parseInt(range[1]!, 10);
      hops = parseInt(range[2]!, 10);
      if (minHops > hops) throw this.error('The smallest number of hops comes first (2..3)', hopsTok.position, 'm..n with m <= n');
    } else {
      hops = parseInt(hopsTok.value, 10);
      if (isNaN(hops) || hops < 0 || !/^\d+$/.test(hopsTok.value)) {
        throw this.error('Hops must be a non-negative integer', hopsTok.position, 'integer >= 0');
      }
    }

    // HOPS keyword (also accept singular HOP)
    const hopsKw = this.peek();
    if (this.keyword(['HOPS', 'HOP']) === null) {
      throw this.error("Expected 'HOPS' after the hop count", hopsKw.position, 'HOPS');
    }

    // OF (both ways), FROM (along the links), TO (against them)
    const ofKw = this.peek();
    const way = this.keyword(['OF', 'FROM', 'TO']);
    if (way === null) {
      throw this.error("Expected 'OF', 'FROM' or 'TO' after HOPS", ofKw.position, 'OF');
    }

    // Target: a single clause (parenthesized group for complex targets)
    const target = this.parseClause();
    const via = this.parseVia();

    const node: QueryWithin = { type: 'within', hops, target };
    if (minHops !== undefined && minHops > 0) node.minHops = minHops;
    if (way !== 'OF') node.direction = way === 'FROM' ? 'from' : 'to';
    if (via !== undefined) node.via = via;
    return node;
  }

  // path := 'PATH' ('BETWEEN' clause 'AND' clause | 'FROM' clause 'TO' clause) ['MAX' n ('HOPS'|'HOP')] ['VIA' clause]
  private parsePath(): QueryPath {
    this.advance(); // consume PATH
    const directed = this.keyword(['BETWEEN', 'FROM']) === 'FROM';
    const from = this.parseClause();
    const sep = this.peek();
    if (this.keyword([directed ? 'TO' : 'AND']) === null) {
      throw this.error(directed ? "Expected 'TO' after PATH FROM …" : "Expected 'AND' after PATH BETWEEN …", sep.position, directed ? 'TO' : 'AND');
    }
    const to = this.parseClause();
    const node: QueryPath = { type: 'path', directed, from, to };
    if (this.keyword(['MAX']) !== null) {
      const n = this.peek();
      if (n.type !== 'NUMBER' || !/^\d+$/.test(n.value) || Number(n.value) < 1 || Number(n.value) > PATH_MAX_HOPS) {
        throw this.error(`Expected a number of hops from 1 to ${PATH_MAX_HOPS} after MAX`, n.position, 'number');
      }
      this.advance();
      const kw = this.peek();
      if (this.keyword(['HOPS', 'HOP']) === null) throw this.error("Expected 'HOPS' after MAX n", kw.position, 'HOPS');
      if (Number(n.value) !== PATH_DEFAULT_HOPS) node.maxHops = Number(n.value);
    }
    const via = this.parseVia();
    if (via !== undefined) node.via = via;
    return node;
  }

  // shares := 'SHARES' 'CONTACT' ('WITH'|'FROM'|'TO') clause 'WITHIN' duration
  private parseShares(): QueryShares {
    this.advance(); // consume SHARES
    this.advance(); // consume CONTACT
    const wayTok = this.peek();
    const way = this.keyword(['WITH', 'FROM', 'TO']);
    if (way === null) throw this.error("Expected 'WITH', 'FROM' or 'TO' after SHARES CONTACT", wayTok.position, 'WITH');
    const target = this.parseClause();
    const kw = this.peek();
    if (this.keyword(['WITHIN']) === null) throw this.error("Expected 'WITHIN' and a duration (1h, 30min, 2d)", kw.position, 'WITHIN');
    const marginMs = this.parseDuration();
    const node: QueryShares = { type: 'shares', target, marginMs };
    if (way !== 'WITH') node.direction = (way === 'FROM' ? 'from' : 'to') as HopDirection;
    return node;
  }

  /** A duration: a number then min (or mn), h or d; in milliseconds. */
  private parseDuration(): number {
    const n = this.peek();
    const unit = this.tokens[this.pos + 1];
    const factor = unit?.type === 'IDENTIFIER' ? ({ min: 60_000, mn: 60_000, h: 3_600_000, d: 86_400_000 } as Record<string, number>)[unit.value.toLowerCase()] : undefined;
    if (n.type !== 'NUMBER' || !/^\d+(\.\d+)?$/.test(n.value) || factor === undefined) {
      throw this.error('Expected a duration: a number then min, h or d (1h, 30min, 2d)', n.position, 'duration');
    }
    this.advance();
    this.advance();
    return Math.round(parseFloat(n.value) * factor);
  }

  // condition := field OPERATOR value | field EXISTS | field NOT EXISTS
  private parseCondition(): QueryNode {
    const field = this.parseField();

    const t = this.peek();

    // Symbol operators: = != > < >= <=
    if (t.type === 'OP_EQ') {
      this.advance();
      return this.buildCondition(field, 'eq');
    }
    if (t.type === 'OP_NEQ') {
      this.advance();
      return this.buildCondition(field, 'neq');
    }
    if (t.type === 'OP_GT') {
      this.advance();
      return this.buildCondition(field, 'gt');
    }
    if (t.type === 'OP_LT') {
      this.advance();
      return this.buildCondition(field, 'lt');
    }
    if (t.type === 'OP_GTE') {
      this.advance();
      return this.buildCondition(field, 'gte');
    }
    if (t.type === 'OP_LTE') {
      this.advance();
      return this.buildCondition(field, 'lte');
    }

    // Keyword operators
    if (t.type === 'IDENTIFIER') {
      const kw = t.value.toUpperCase();

      if (kw === 'CONTAINS') {
        this.advance();
        return this.buildCondition(field, 'contains');
      }
      if (kw === 'STARTS') {
        this.advance();
        return this.buildCondition(field, 'starts');
      }
      if (kw === 'ENDS') {
        this.advance();
        return this.buildCondition(field, 'ends');
      }
      if (kw === 'LIKE') {
        this.advance();
        return this.buildCondition(field, 'like');
      }
      if (kw === 'MATCHES') {
        this.advance();
        return this.buildCondition(field, 'matches');
      }
      if (kw === 'IN') {
        this.advance(); // consume IN
        return this.parseIn(field);
      }
      if (kw === 'NEAR') {
        this.advance(); // consume NEAR
        return this.parseNear(field);
      }
      if (kw === 'INSIDE') {
        this.advance(); // consume INSIDE
        return this.parseInside(field);
      }
      if (kw === 'EXISTS') {
        this.advance();
        return { type: 'condition', field: field.value, operator: 'exists', value: null } as QueryCondition;
      }
      if (kw === 'NOT') {
        // Look ahead for EXISTS
        const next = this.tokens[this.pos + 1];
        if (next && next.type === 'IDENTIFIER' && next.value.toUpperCase() === 'EXISTS') {
          this.advance(); // consume NOT
          this.advance(); // consume EXISTS
          return { type: 'condition', field: field.value, operator: 'not_exists', value: null } as QueryCondition;
        }
      }
    }

    throw this.error(
      `Expected operator after field '${field.value}'`,
      t.position,
      '=, !=, >, <, >=, <=, CONTAINS, STARTS, ENDS, LIKE, MATCHES, EXISTS, NOT EXISTS, IN, NEAR',
    );
  }

  // IN ["a", "b", "c"]  →  value = string[]
  private parseIn(field: { value: string; position: number }): QueryCondition {
    // Expect [ as IDENTIFIER "[" or LPAREN — we use "[" which lexes as unknown char
    // Since '[' is not in our lexer, we'll accept parentheses or just a list of strings
    // Syntax: field IN ["a", "b"] or field IN ("a", "b")
    const opener = this.peek();
    const useParen = opener.type === 'LPAREN';
    // For bracket syntax, we consume the IDENTIFIER that starts with "["
    // Actually our lexer doesn't handle "[", so let's use parentheses: field IN ("a", "b", "c")
    if (!useParen) {
      throw this.error('Expected ( after IN', opener.position, '(');
    }
    this.advance(); // consume (

    const values: string[] = [];
    while (this.peek().type !== 'RPAREN' && this.peek().type !== 'EOF') {
      const vt = this.peek();
      if (vt.type === 'STRING') {
        values.push(vt.value);
        this.advance();
      } else if (vt.type === 'NUMBER') {
        values.push(vt.value);
        this.advance();
      } else if (vt.type === 'IDENTIFIER') {
        values.push(vt.value);
        this.advance();
      } else if (vt.type === 'COMMA') {
        this.advance(); // skip comma separators
      } else {
        throw this.error(`Unexpected token in IN list: '${vt.value}'`, vt.position);
      }
    }
    this.expect('RPAREN');

    if (values.length === 0) {
      throw this.error('IN list cannot be empty', opener.position);
    }

    return {
      type: 'condition',
      field: field.value,
      operator: 'in',
      value: values,
    };
  }

  // NEAR lat,lng radiusUnit  →  value = "lat,lng,radiusKm"
  private parseNear(field: { value: string; position: number }): QueryCondition {
    const latToken = this.peek();
    if (latToken.type !== 'NUMBER') {
      throw this.error('Expected latitude after NEAR', latToken.position, 'number');
    }
    this.advance();
    const lat = parseFloat(latToken.value);

    // Expect comma
    const comma = this.peek();
    if (comma.type !== 'COMMA') {
      throw this.error('Expected comma between latitude and longitude', comma.position, ',');
    }
    this.advance();

    // Parse longitude (may be negative)
    const lngToken = this.peek();
    if (lngToken.type !== 'NUMBER') {
      throw this.error('Expected longitude after comma', lngToken.position, 'number');
    }
    this.advance();
    const lng = parseFloat(lngToken.value);

    // Parse radius with unit: "10km" or "500m" — lexed as NUMBER + IDENTIFIER or single IDENTIFIER
    const radiusToken = this.peek();
    let radiusKm: number;

    if (radiusToken.type === 'NUMBER') {
      // Number followed by optional unit identifier
      this.advance();
      radiusKm = parseFloat(radiusToken.value);
      const unitToken = this.peek();
      if (unitToken.type === 'IDENTIFIER') {
        const unit = unitToken.value.toLowerCase();
        if (unit === 'km') {
          this.advance();
        } else if (unit === 'm') {
          this.advance();
          radiusKm = radiusKm / 1000;
        } else {
          // No unit — default to km
        }
      }
    } else if (radiusToken.type === 'IDENTIFIER') {
      // e.g. "10km" lexed as single identifier — extract number + unit
      const match = radiusToken.value.match(/^(\d+(?:\.\d+)?)(km|m)$/i);
      if (!match) {
        throw this.error('Expected radius (e.g. 10km, 500m)', radiusToken.position, 'radius');
      }
      this.advance();
      radiusKm = parseFloat(match[1]);
      if (match[2].toLowerCase() === 'm') radiusKm /= 1000;
    } else {
      throw this.error('Expected radius after coordinates', radiusToken.position, 'radius (e.g. 10km)');
    }

    const marginMin = this.parseMargin();

    // Encode as "lat,lng,radiusKm[,marginMin]" string value
    return {
      type: 'condition',
      field: field.value,
      operator: 'near',
      value: marginMin === null ? `${lat},${lng},${radiusKm}` : `${lat},${lng},${radiusKm},${marginMin}`,
    };
  }

  /** `field INSIDE (lat lng, lat lng, …) [margin]`: encoded as "lat lng;lat lng;…[|marginMin]" */
  private parseInside(field: { value: string; position: number }): QueryCondition {
    const open = this.peek();
    if (open.type !== 'LPAREN') throw this.error('Expected ( after INSIDE', open.position, '(');
    this.advance();
    const vertices: string[] = [];
    for (;;) {
      const latToken = this.peek();
      if (latToken.type !== 'NUMBER') throw this.error('Expected latitude', latToken.position, 'number');
      this.advance();
      const lngToken = this.peek();
      if (lngToken.type !== 'NUMBER') throw this.error('Expected longitude after latitude', lngToken.position, 'number');
      this.advance();
      vertices.push(`${parseFloat(latToken.value)} ${parseFloat(lngToken.value)}`);
      const next = this.peek();
      if (next.type === 'COMMA') {
        this.advance();
        continue;
      }
      if (next.type === 'RPAREN') {
        this.advance();
        break;
      }
      throw this.error('Expected , or ) in the zone', next.position, ', or )');
    }
    if (vertices.length < 3) throw this.error('A zone needs 3 vertices at least', open.position, 'lat lng, lat lng, lat lng');
    const marginMin = this.parseMargin();
    return {
      type: 'condition',
      field: field.value,
      operator: 'inside',
      value: marginMin === null ? vertices.join(';') : `${vertices.join(';')}|${marginMin}`,
    };
  }

  /** An optional time margin after NEAR or INSIDE ("10min", "1h", or a number then min/h), in minutes. */
  private parseMargin(): number | null {
    // How far in time a DataLake link may
    // be from a position of its device to be near (the graph's elements have no use of it)
    let marginMin: number | null = null;
    const m1 = this.peek();
    const unitOf = (u: string) => (/^(min|mn)$/i.test(u) ? 1 : /^h$/i.test(u) ? 60 : null);
    if (m1.type === 'IDENTIFIER') {
      const match = m1.value.match(/^(\d+(?:\.\d+)?)(min|mn|h)$/i);
      if (match) {
        this.advance();
        marginMin = parseFloat(match[1]) * unitOf(match[2])!;
      }
    } else if (m1.type === 'NUMBER') {
      const unit = this.tokens[this.pos + 1];
      const factor = unit && unit.type === 'IDENTIFIER' ? unitOf(unit.value) : null;
      if (factor !== null) {
        this.advance();
        this.advance();
        marginMin = parseFloat(m1.value) * factor;
      }
    }
    return marginMin;
  }

  private parseField(): { value: string; position: number } {
    const t = this.peek();
    if (t.type === 'IDENTIFIER') {
      this.advance();
      return { value: t.value, position: t.position };
    }
    if (t.type === 'STRING') {
      this.advance();
      return { value: t.value, position: t.position };
    }
    throw this.error(
      `Expected field name, got ${t.type} '${t.value}'`,
      t.position,
      'field name',
    );
  }

  private buildCondition(field: { value: string; position: number }, operator: QueryOperator): QueryCondition {
    const at = this.peek().position;
    const value = this.parseValue();
    // A pattern the engine cannot run is an error, not a query that quietly finds nothing
    const refused = operator === 'matches' ? refusedMatches(value) : null;
    if (refused) throw this.error(refused, at, 'regular expression');
    return { type: 'condition', field: field.value, operator, value };
  }

  private parseValue(): QueryValue {
    const t = this.peek();

    if (t.type === 'STRING') {
      this.advance();
      return t.value;
    }
    if (t.type === 'NUMBER') {
      this.advance();
      const n = parseFloat(t.value);
      if (isNaN(n)) {
        throw this.error(`Invalid number: '${t.value}'`, t.position, 'number');
      }
      return n;
    }
    if (t.type === 'DATE') {
      this.advance();
      const d = new Date(t.value + 'T00:00:00');
      if (isNaN(d.getTime())) {
        throw this.error(`Invalid date: '${t.value}'`, t.position, 'YYYY-MM-DD');
      }
      return d;
    }
    if (t.type === 'BOOLEAN') {
      this.advance();
      return t.value === 'true';
    }
    if (t.type === 'REGEX') {
      this.advance();
      // Store regex as /pattern/ or /pattern/i for the evaluator to recognize
      return '/' + t.value + '/' + (t.flags ?? '');
    }

    throw this.error(
      `Expected value, got ${t.type} '${t.value}'`,
      t.position,
      'string, number, date, boolean, or regex',
    );
  }
}

// ── Public API ──

/** `lang`: the language whose order dates may be written in (15/01/1982); the interface's by default. */
export function parseQuery(input: string, lang: string = uiLanguage()): ParseResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return {
      ast: null,
      error: { message: 'Empty query', position: 0 },
    };
  }

  const tokens = tokenize(trimmed, dateOrderOf(lang));
  if (!Array.isArray(tokens)) {
    // tokens is a ParseError
    return { ast: null, error: tokens };
  }

  // Only EOF token = empty after comment stripping
  if (tokens.length === 1 && tokens[0].type === 'EOF') {
    return {
      ast: null,
      error: { message: 'Empty query', position: 0 },
    };
  }

  try {
    const parser = new Parser(tokens);
    const ast = parser.parse();
    return { ast, error: null };
  } catch (e) {
    if (e && typeof e === 'object' && 'message' in e && 'position' in e) {
      return { ast: null, error: e as ParseError };
    }
    throw e;
  }
}
