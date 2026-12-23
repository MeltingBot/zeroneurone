// Expressions régulières de `query` (op `regex`) évaluées en temps linéaire : un texte de n caractères
// coûte au plus n × (états de l'automate), quel que soit le motif. Le moteur natif de JavaScript revient
// en arrière : `(a+)+$` sur 60 « a » suivis d'un « z » ne finit pas, et rien ne l'interrompt dans le
// Worker (toute la page reste bloquée).
//
// La question posée à un texte est seulement « le motif y est-il ? » : sans captures, un automate non
// déterministe (Thompson) simulé position par position y répond. Le `RegExp` natif ne sert qu'à :
//   - valider la syntaxe du motif et de ses drapeaux (mêmes erreurs que JavaScript) ;
//   - tester **un seul caractère** contre un atome (lettre, `.`, classe, `\d`, `\p{…}`, drapeau `i`), ce
//     qui garde la sémantique exacte de JavaScript, en temps constant.
//
// Refusé (INVALID), parce qu'un automate sans mémoire ne peut pas l'évaluer ou par prudence : références
// arrière (`\1`, `\k<nom>`), assertions avant et arrière (`(?=`, `(?!`, `(?<=`, `(?<!`), modificateurs
// (`(?i:`), échappements octaux hérités (`\01`, `\7` sans groupe), `\c` sans lettre ; un motif de plus de
// MAX_PATTERN caractères, ou dont l'automate dépasse MAX_STATES états (répétitions comptées développées).

import { NeuroneDBError } from '../errors';

/** Longueur maximale d'un motif (unités UTF-16). */
export const MAX_PATTERN = 1000;
/** États maximaux de l'automate, répétitions comptées développées (`a{1,500}` : 1 000 environ). */
export const MAX_STATES = 10_000;

/** Un motif compilé : `test` dit si le texte contient une correspondance. */
export interface LinearRegex {
  test(text: string): boolean;
}

// ---------- analyse du motif ----------

type CharTest = (c: number) => boolean;

type Node =
  | { t: 'char'; test: CharTest }
  | { t: 'seq'; items: Node[] }
  | { t: 'alt'; alts: Node[] }
  | { t: 'rep'; node: Node; min: number; max: number }
  | { t: 'assert'; kind: '^' | '$' | 'b' | 'B' };

const invalid = (why: string) => new NeuroneDBError('INVALID', `query : expression régulière refusée (${why})`);

const isLineTerminator = (c: number) => c === 0x0a || c === 0x0d || c === 0x2028 || c === 0x2029;

/**
 * Test d'un caractère par le moteur natif, sur ce seul caractère (temps constant), avec un cache : les
 * 128 premiers en tableau, les autres dans une table bornée.
 */
function nativeTest(src: string, flags: string, unicode: boolean): CharTest {
  const re = new RegExp(`^(?:${src})$`, flags.replace('m', ''));
  const ascii = new Int8Array(128); // 0 : inconnu, 1 : oui, 2 : non
  const other = new Map<number, boolean>();
  return (c) => {
    if (c < 128) {
      const k = ascii[c]!;
      if (k !== 0) return k === 1;
      const r = re.test(String.fromCharCode(c));
      ascii[c] = r ? 1 : 2;
      return r;
    }
    const k = other.get(c);
    if (k !== undefined) return k;
    const r = re.test(unicode ? String.fromCodePoint(c) : String.fromCharCode(c));
    if (other.size < 65_536) other.set(c, r);
    return r;
  };
}

class Parser {
  private i = 0;
  private readonly unicode: boolean;
  private readonly fold: boolean;
  /** Groupes capturants du motif (une référence `\n` au plus égale en est une référence arrière). */
  private readonly groups: number;
  private readonly named: boolean;

  constructor(
    private readonly p: string,
    private readonly flags: string,
  ) {
    this.unicode = flags.includes('u');
    this.fold = flags.includes('i');
    const counted = Parser.countGroups(p);
    this.groups = counted.groups;
    this.named = counted.named;
  }

  /** Groupes capturants (hors classes et échappements), et s'il y en a un nommé. */
  private static countGroups(p: string): { groups: number; named: boolean } {
    let groups = 0;
    let named = false;
    let inClass = false;
    for (let i = 0; i < p.length; i++) {
      const ch = p[i];
      if (ch === '\\') i++;
      else if (inClass) {
        if (ch === ']') inClass = false;
      } else if (ch === '[') inClass = true;
      else if (ch === '(') {
        if (p[i + 1] !== '?') groups++;
        else if (p[i + 2] === '<' && p[i + 3] !== '=' && p[i + 3] !== '!') {
          groups++;
          named = true;
        }
      }
    }
    return { groups, named };
  }

  parse(): Node {
    const node = this.alternation();
    if (this.i < this.p.length) throw invalid(`« ${this.p[this.i]} » inattendu`);
    return node;
  }

  private alternation(): Node {
    const alts = [this.sequence()];
    while (this.p[this.i] === '|') {
      this.i++;
      alts.push(this.sequence());
    }
    return alts.length === 1 ? alts[0]! : { t: 'alt', alts };
  }

  private sequence(): Node {
    const items: Node[] = [];
    while (this.i < this.p.length && this.p[this.i] !== '|' && this.p[this.i] !== ')') {
      const atom = this.atom();
      items.push(this.quantified(atom));
    }
    return { t: 'seq', items };
  }

  /** Un quantificateur après l'atome, s'il y en a un (`{` qui n'en ouvre pas un : littéral, sans `u`). */
  private quantified(atom: Node): Node {
    const ch = this.p[this.i];
    let min: number;
    let max: number;
    if (ch === '*') [min, max] = [0, Infinity];
    else if (ch === '+') [min, max] = [1, Infinity];
    else if (ch === '?') [min, max] = [0, 1];
    else if (ch === '{') {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(this.p.slice(this.i));
      if (!m) return atom;
      min = Number(m[1]);
      max = m[2] === undefined ? min : m[3] === '' ? Infinity : Number(m[3]);
      if (!Number.isSafeInteger(min) || (max !== Infinity && !Number.isSafeInteger(max)) || min > MAX_STATES || (max !== Infinity && max > MAX_STATES)) throw invalid('répétition trop grande');
      this.i += m[0].length - 1;
    } else return atom;
    this.i++;
    if (this.p[this.i] === '?') this.i++; // paresseux : même réponse pour « le motif y est-il ? »
    if (atom.t === 'assert') throw invalid('quantificateur sur une assertion');
    return { t: 'rep', node: atom, min, max };
  }

  private char(src: string, code: number | null): Node {
    // Un caractère littéral sans `i` : comparaison directe ; sinon le moteur natif, sur ce caractère
    if (code !== null && !this.fold) return { t: 'char', test: (c) => c === code };
    return { t: 'char', test: nativeTest(src, this.flags, this.unicode) };
  }

  private atom(): Node {
    const p = this.p;
    const ch = p[this.i]!;
    if (ch === '(') return this.group();
    if (ch === '^' || ch === '$') {
      this.i++;
      return { t: 'assert', kind: ch };
    }
    if (ch === '.') {
      this.i++;
      return this.char('.', null);
    }
    if (ch === '[') return this.charClass();
    if (ch === '\\') return this.escape();
    // Caractère littéral (avec `u`, un point de code entier)
    if (this.unicode) {
      const cp = p.codePointAt(this.i)!;
      const s = String.fromCodePoint(cp);
      this.i += s.length;
      return this.char(escapeLiteral(s), cp);
    }
    this.i++;
    return this.char(escapeLiteral(ch), ch.charCodeAt(0));
  }

  private group(): Node {
    const p = this.p;
    this.i++; // (
    if (p[this.i] === '?') {
      const next = p[this.i + 1];
      if (next === ':') this.i += 2;
      else if (next === '<' && p[this.i + 2] !== '=' && p[this.i + 2] !== '!') {
        const end = p.indexOf('>', this.i);
        if (end < 0) throw invalid('groupe nommé');
        this.i = end + 1;
      } else if (next === '=' || next === '!' || next === '<') throw invalid('assertion avant ou arrière');
      else throw invalid('modificateur de groupe');
    }
    const inner = this.alternation();
    if (p[this.i] !== ')') throw invalid('parenthèse non fermée');
    this.i++;
    return inner;
  }

  private charClass(): Node {
    const p = this.p;
    const start = this.i;
    let j = this.i + 1;
    if (p[j] === '^') j++;
    // `[]` (rien) et `[^]` (tout) : le premier `]` ferme la classe en JavaScript
    for (; j < p.length && p[j] !== ']'; j++) if (p[j] === '\\') j++;
    if (j >= p.length) throw invalid('classe non fermée');
    this.i = j + 1;
    return this.char(p.slice(start, this.i), null);
  }

  private escape(): Node {
    const p = this.p;
    const start = this.i;
    const e = p[this.i + 1];
    if (e === undefined) throw invalid('\\ en fin de motif');
    this.i += 2;
    const take = (src: string) => this.char(src, null);
    if (e === 'b' || e === 'B') return { t: 'assert', kind: e };
    if ('dDwWsStnrvf'.includes(e)) return take(p.slice(start, this.i));
    if (e >= '0' && e <= '9') {
      // \0 seul : le caractère NUL ; sinon une référence arrière, ou un octal hérité (refusé)
      if (e === '0' && !(p[this.i]! >= '0' && p[this.i]! <= '9')) return this.char('\\0', 0);
      const m = /^\d+/.exec(p.slice(start + 1))!;
      if (e !== '0' && Number(m[0]) <= this.groups) throw invalid('référence arrière');
      throw invalid('échappement octal');
    }
    if (e === 'k') {
      if (this.unicode || this.named) throw invalid('référence arrière');
      return take('\\k'); // sans `u` ni groupe nommé : la lettre k
    }
    if (e === 'c') {
      const l = p[this.i];
      if (l === undefined || !/[A-Za-z]/.test(l)) throw invalid('\\c sans lettre');
      this.i++;
      return take(p.slice(start, this.i));
    }
    if (e === 'x') {
      if (/^[0-9A-Fa-f]{2}/.test(p.slice(this.i))) this.i += 2;
      return take(p.slice(start, this.i));
    }
    if (e === 'u') {
      if (this.unicode && p[this.i] === '{') {
        const end = p.indexOf('}', this.i);
        if (end < 0) throw invalid('\\u{…} non fermé');
        this.i = end + 1;
        return take(p.slice(start, this.i));
      }
      if (/^[0-9A-Fa-f]{4}/.test(p.slice(this.i))) {
        const hi = parseInt(p.slice(this.i, this.i + 4), 16);
        this.i += 4;
        // Avec `u`, une paire de substitution écrite en deux \u est un seul caractère
        if (this.unicode && hi >= 0xd800 && hi <= 0xdbff && /^\\u[Dd][C-Fc-f][0-9A-Fa-f]{2}/.test(p.slice(this.i))) this.i += 6;
      }
      return take(p.slice(start, this.i));
    }
    if ((e === 'p' || e === 'P') && this.unicode) {
      const end = p.indexOf('}', this.i);
      if (p[this.i] !== '{' || end < 0) throw invalid('\\p{…}');
      this.i = end + 1;
      return take(p.slice(start, this.i));
    }
    // Échappement d'identité (un signe ; sans `u`, aussi une lettre) : avec `u`, un point de code entier
    if (this.unicode) {
      const cp = p.codePointAt(start + 1)!;
      this.i = start + 1 + String.fromCodePoint(cp).length;
    }
    return take(p.slice(start, this.i));
  }
}

/** Un caractère littéral écrit pour le moteur natif (les signes de syntaxe échappés). */
function escapeLiteral(s: string): string {
  return /^[\\^$.*+?()[\]{}|/]$/.test(s) ? `\\${s}` : s;
}

// ---------- automate ----------

const CHAR = 0;
const SPLIT = 1;
const ASSERT = 2;
const MATCH = 3;
const ASSERTS = { '^': 0, $: 1, b: 2, B: 3 } as const;

class Nfa {
  kind: number[] = [];
  out1: number[] = [];
  out2: number[] = [];
  /** Index du test de caractère (CHAR) ou de l'assertion (ASSERT). */
  arg: number[] = [];
  tests: CharTest[] = [];

  add(kind: number, arg = -1): number {
    if (this.kind.length >= MAX_STATES) throw invalid(`plus de ${MAX_STATES} états`);
    this.kind.push(kind);
    this.out1.push(-1);
    this.out2.push(-1);
    this.arg.push(arg);
    return this.kind.length - 1;
  }
}

/** Fragment de Thompson : un état d'entrée et les sorties restées ouvertes ([état, 1 ou 2]). */
interface Frag {
  start: number;
  outs: [number, 1 | 2][];
}

function patch(n: Nfa, outs: [number, 1 | 2][], to: number): void {
  for (const [s, k] of outs) (k === 1 ? n.out1 : n.out2)[s] = to;
}

function build(n: Nfa, node: Node): Frag {
  switch (node.t) {
    case 'char': {
      n.tests.push(node.test);
      const s = n.add(CHAR, n.tests.length - 1);
      return { start: s, outs: [[s, 1]] };
    }
    case 'assert': {
      const s = n.add(ASSERT, ASSERTS[node.kind]);
      return { start: s, outs: [[s, 1]] };
    }
    case 'seq': {
      if (node.items.length === 0) {
        const s = n.add(SPLIT); // état vide : une seule sortie
        return { start: s, outs: [[s, 1]] };
      }
      let f = build(n, node.items[0]!);
      const start = f.start;
      for (const item of node.items.slice(1)) {
        const g = build(n, item);
        patch(n, f.outs, g.start);
        f = g;
      }
      return { start, outs: f.outs };
    }
    case 'alt': {
      const frags = node.alts.map((a) => build(n, a));
      let start = frags[frags.length - 1]!.start;
      for (let k = frags.length - 2; k >= 0; k--) {
        const s = n.add(SPLIT);
        n.out1[s] = frags[k]!.start;
        n.out2[s] = start;
        start = s;
      }
      return { start, outs: frags.flatMap((f) => f.outs) };
    }
    case 'rep': {
      // min copies obligatoires, puis max − min facultatives (ou une boucle si max est infini)
      const parts: Frag[] = [];
      for (let k = 0; k < node.min; k++) parts.push(build(n, node.node));
      if (node.max === Infinity) {
        const s = n.add(SPLIT);
        const body = build(n, node.node);
        n.out1[s] = body.start;
        patch(n, body.outs, s);
        parts.push({ start: s, outs: [[s, 2]] });
      } else {
        for (let k = node.min; k < node.max; k++) {
          const s = n.add(SPLIT);
          const body = build(n, node.node);
          n.out1[s] = body.start;
          parts.push({ start: s, outs: [...body.outs, [s, 2]] });
        }
      }
      if (parts.length === 0) {
        const s = n.add(SPLIT);
        return { start: s, outs: [[s, 1]] };
      }
      for (let k = 1; k < parts.length; k++) patch(n, parts[k - 1]!.outs, parts[k]!.start);
      return { start: parts[0]!.start, outs: parts[parts.length - 1]!.outs };
    }
  }
}

/**
 * Compile `pattern` (drapeaux i, m, s, u) en automate. INVALID : syntaxe refusée par JavaScript, motif
 * trop long, construction refusée ou automate trop grand.
 */
export function compileLinearRegex(pattern: string, flags = ''): LinearRegex {
  if (pattern.length > MAX_PATTERN) throw invalid(`plus de ${MAX_PATTERN} caractères`);
  try {
    new RegExp(pattern, flags);
  } catch {
    throw new NeuroneDBError('INVALID', 'query : expression régulière invalide');
  }
  const unicode = flags.includes('u');
  const multiline = flags.includes('m');
  const node = new Parser(pattern, flags).parse();
  const n = new Nfa();
  const frag = build(n, node);
  const match = n.add(MATCH);
  patch(n, frag.outs, match);
  const start = frag.start;
  const isWord = nativeTest('\\w', flags, unicode);
  return new LazyDfa(n, frag.start, unicode, multiline, isWord);
}

/** Les états de l'automate déterministe construits au plus (au-delà, le cache repart de zéro). */
const MAX_DFA = 4096;

/**
 * Contexte d'une position pour les assertions : le caractère d'avant (0 début, 1 fin de ligne, 2 mot,
 * 3 autre) et celui d'après (0 fin, 1 fin de ligne, 2 mot, 3 autre).
 */
const ctxOf = (before: number, after: number) => before * 4 + after;

/** État « en attente » : les états de l'automate atteints par le dernier pas (avant fermeture). */
interface Pending {
  ids: Int32Array;
  /** Fermeture par contexte : état fermé (index), -1 si pas encore calculée. */
  close: Int32Array;
}

/** État fermé : les états CHAR actifs à une position, et si le motif y est déjà reconnu. */
interface Closed {
  chars: Int32Array;
  match: boolean;
  /** Pas sur un caractère ASCII : état en attente (index), -1 si pas encore calculé. */
  ascii: Int32Array;
  other: Map<number, number>;
}

/**
 * Simulation de l'automate de Thompson, avec un automate déterministe construit à la demande (comme
 * RE2) : chaque ensemble d'états rencontré est fermé une fois par contexte, chaque pas calculé une fois
 * par caractère, puis relu. Coût par caractère : quelques lectures de tableau ; au pire (cache vidé),
 * celui de la simulation, toujours linéaire.
 */
class LazyDfa implements LinearRegex {
  private pendings: Pending[] = [];
  private closeds: Closed[] = [];
  private byKey = new Map<string, number>();
  private readonly mark: Uint32Array;
  private readonly stack: Int32Array;
  private gen = 0;
  private readonly hasAsserts: boolean;
  private readonly asciiWord = new Int8Array(128);

  constructor(
    private readonly n: Nfa,
    private readonly start: number,
    private readonly unicode: boolean,
    private readonly multiline: boolean,
    private readonly isWord: CharTest,
  ) {
    const size = n.kind.length;
    this.mark = new Uint32Array(size);
    this.stack = new Int32Array(size * 3 + 2);
    this.hasAsserts = n.kind.includes(ASSERT);
    for (let c = 0; c < 128; c++) this.asciiWord[c] = isWord(c) ? 1 : 0;
  }

  /** L'état en attente de ces états (triés, sans doublon), créé s'il manque. */
  private pending(ids: Int32Array): number {
    const key = ids.join(',');
    const known = this.byKey.get(key);
    if (known !== undefined) return known;
    this.pendings.push({ ids, close: new Int32Array(16).fill(-1) });
    this.byKey.set(key, this.pendings.length - 1);
    return this.pendings.length - 1;
  }

  private reset(): void {
    this.pendings = [];
    this.closeds = [];
    this.byKey = new Map();
  }

  private nextGen(): number {
    if (++this.gen > 0xfffffff0) {
      this.mark.fill(0);
      this.gen = 1;
    }
    return this.gen;
  }

  /** Fermeture des états en attente et de l'état initial, dans ce contexte. */
  private closure(p: Pending, ctx: number): Closed {
    const { kind, out1, out2, arg } = this.n;
    const gen = this.nextGen();
    const before = ctx >> 2;
    const after = ctx & 3;
    const chars: number[] = [];
    let match = false;
    const stack = this.stack;
    let sp = 0;
    for (let k = p.ids.length - 1; k >= 0; k--) stack[sp++] = p.ids[k]!;
    stack[sp++] = this.start;
    while (sp > 0) {
      const s = stack[--sp]!;
      if (this.mark[s] === gen) continue;
      this.mark[s] = gen;
      switch (kind[s]) {
        case MATCH:
          match = true;
          break;
        case CHAR:
          chars.push(s);
          break;
        case SPLIT:
          if (out2[s]! >= 0) stack[sp++] = out2[s]!;
          if (out1[s]! >= 0) stack[sp++] = out1[s]!;
          break;
        case ASSERT: {
          const a = arg[s]!;
          let ok: boolean;
          if (a === 0) ok = before === 0 || (this.multiline && before === 1);
          else if (a === 1) ok = after === 0 || (this.multiline && after === 1);
          else {
            const boundary = (before === 2) !== (after === 2);
            ok = a === 2 ? boundary : !boundary;
          }
          if (ok) stack[sp++] = out1[s]!;
          break;
        }
      }
    }
    return { chars: Int32Array.from(chars), match, ascii: new Int32Array(128).fill(-1), other: new Map() };
  }

  /** Le pas de l'état fermé sur le caractère c : les sorties des états CHAR qui l'acceptent. */
  private step(d: Closed, c: number): Int32Array {
    const { out1, arg, tests } = this.n;
    const next: number[] = [];
    for (let k = 0; k < d.chars.length; k++) {
      const s = d.chars[k]!;
      if (tests[arg[s]!]!(c)) next.push(out1[s]!);
    }
    next.sort((a, b) => a - b);
    let w = 0;
    for (let k = 0; k < next.length; k++) if (k === 0 || next[k] !== next[k - 1]) next[w++] = next[k]!;
    return Int32Array.from(next.slice(0, w));
  }

  private kindOf(c: number): number {
    if (c === -1) return 0;
    if (isLineTerminator(c)) return 1;
    return (c < 128 ? this.asciiWord[c] === 1 : this.isWord(c)) ? 2 : 3;
  }

  test(text: string): boolean {
    const len = text.length;
    const unicode = this.unicode;
    let p = this.pending(new Int32Array(0));
    let before = 0;
    let i = 0;
    for (;;) {
      const cur = i < len ? (unicode ? text.codePointAt(i)! : text.charCodeAt(i)) : -1;
      const after = this.hasAsserts ? this.kindOf(cur) : 0;
      const ctx = this.hasAsserts ? ctxOf(before, after) : 0;
      const pend = this.pendings[p]!;
      let di = pend.close[ctx]!;
      if (di < 0) {
        this.closeds.push(this.closure(pend, ctx));
        di = this.closeds.length - 1;
        pend.close[ctx] = di;
      }
      const d = this.closeds[di]!;
      if (d.match) return true;
      if (cur === -1) return false;
      let ni = cur < 128 ? d.ascii[cur]! : (d.other.get(cur) ?? -1);
      if (ni < 0) {
        const ids = this.step(d, cur);
        if (this.pendings.length + this.closeds.length >= MAX_DFA) {
          // Cache plein : il repart de zéro, à partir des états courants
          this.reset();
          p = this.pending(ids);
          before = after;
          i += unicode && cur > 0xffff ? 2 : 1;
          continue;
        }
        ni = this.pending(ids);
        if (cur < 128) d.ascii[cur] = ni;
        else if (d.other.size < 4096) d.other.set(cur, ni);
      }
      p = ni;
      before = after;
      i += unicode && cur > 0xffff ? 2 : 1;
    }
  }
}
