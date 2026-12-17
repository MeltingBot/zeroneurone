import { CANVAS_LIMIT, MASS_BATCH } from './massImport';
import type { StreamedRows } from './parquetTable';

/**
 * A JSON file too big to be read as one text (a browser string holds 512 MB
 * to 1 GB): read slice by slice, never whole, in one of three layouts:
 *  - lines: one JSON object per line (NDJSON, JSON Lines);
 *  - array: an array of records at the root;
 *  - object: an object holding arrays of records (`{"data": [...]}`,
 *    `{"nodes": [...], "links": [...]}`).
 * The mapping gets the file's structure with each big array cut to its first
 * records; each array cut is read again by batches at the import, a slice
 * at a time as the import takes them.
 */

/** Bytes read at a time. */
const SLICE = 8 << 20;
/** A file past this size is never read as one text. */
export const BIG_JSON = 64 << 20;
/** The structure kept for the mapping, big arrays cut: past this, the file is refused (a huge record, a huge map). */
const MAX_SKELETON = 256 << 20;
/** Bytes read to tell the layout. */
const SNIFF = 1 << 20;

export type JsonLayout = 'lines' | 'array' | 'object';

export interface BigJson {
  /** The structure for the mapping: each array of more than `sample` values cut to its first ones */
  data: unknown;
  /** The arrays cut, by their path (as findRecordSources gives it: '' for the root, `a.b` below), read again at the import */
  streams: Map<string, StreamedRows>;
  layout: JsonLayout;
}

/** A JSON file that could not be read: where it broke (a line of JSON Lines, a byte offset). */
export class JsonFileError extends Error {
  /** The line of JSON Lines that broke */
  readonly line?: number;

  constructor(message: string, line?: number) {
    super(message);
    this.name = 'JsonFileError';
    this.line = line;
  }
}

const isBom = (b: Uint8Array) => b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf;
const isSpace = (b: number) => b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09;

/** The file's bytes, slice by slice, its BOM left out. */
async function* slices(file: Blob, signal?: AbortSignal, size = SLICE): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < file.size; at += size) {
    signal?.throwIfAborted();
    const part = new Uint8Array(await file.slice(at, at + size).arrayBuffer());
    yield at === 0 && isBom(part) ? part.subarray(3) : part;
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const tableName = (name: string) => name.replace(/\.[^.]+$/, '') || 'json';
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The layout of a JSON text from its start: null when it is no JSON (nor JSON Lines). */
export function jsonLayoutOf(head: string): JsonLayout | null {
  const text = head.replace(/^\uFEFF/, '').trimStart();
  if (text.startsWith('[')) return 'array';
  if (!text.startsWith('{')) return null;
  // One object per line: the first line a whole object, another one after it
  const nl = text.indexOf('\n');
  if (nl < 0) return 'object';
  if (!text.slice(nl + 1).trimStart().startsWith('{')) return 'object';
  try {
    return isRecord(JSON.parse(text.slice(0, nl))) ? 'lines' : 'object';
  } catch {
    return 'object';
  }
}

/** The layout of a JSON file, read from its first bytes. */
export async function sniffJsonLayout(file: Blob): Promise<JsonLayout | null> {
  // A character cut at the end of the head is replaced, not an error
  return jsonLayoutOf(new TextDecoder().decode(await file.slice(0, SNIFF).arrayBuffer()));
}

function lineRecord(line: string, n: number): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    throw new JsonFileError(`line ${n}: invalid JSON`, n);
  }
  if (!isRecord(v)) throw new JsonFileError(`line ${n}: not an object`, n);
  return v;
}

/**
 * A JSON Lines text as one table named after the file; null when it is not
 * JSON Lines (a JSON text, or no JSON). A line that is no object is an error.
 */
export function jsonLinesAsTable(text: string, name?: string): Record<string, Record<string, unknown>[]> | null {
  if (jsonLayoutOf(text.slice(0, SNIFF)) !== 'lines') return null;
  const records: Record<string, unknown>[] = [];
  const lines = text.replace(/^\uFEFF/, '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line) records.push(lineRecord(line, i + 1));
  }
  return { [tableName(name ?? '')]: records };
}

// ─── JSON Lines ───────────────────────────────────────────

/** The records of a JSON Lines file, a slice's worth at a time; `read` gets the bytes taken. */
async function* jsonLines(file: Blob, signal?: AbortSignal, size?: number, read?: (bytes: number) => void): AsyncGenerator<Record<string, unknown>[]> {
  const decoder = new TextDecoder();
  let carry: Uint8Array[] = [];
  let n = 0;
  const take = (bytes: Uint8Array, out: Record<string, unknown>[]) => {
    n++;
    read?.(bytes.length + 1);
    const line = decoder.decode(bytes).trim();
    if (line) out.push(lineRecord(line, n));
  };
  for await (const part of slices(file, signal, size)) {
    const out: Record<string, unknown>[] = [];
    let at = 0;
    for (let i = 0; i < part.length; i++) {
      if (part[i] !== 0x0a) continue;
      take(carry.length > 0 ? concat([...carry, part.subarray(at, i)]) : part.subarray(at, i), out);
      carry = [];
      at = i + 1;
    }
    if (at < part.length) carry.push(part.slice(at));
    if (out.length > 0) yield out;
  }
  if (carry.length > 0) {
    const out: Record<string, unknown>[] = [];
    take(concat(carry), out);
    if (out.length > 0) yield out;
  }
}

/** Records by batches of MASS_BATCH, from batches of any size. */
async function* rebatched(source: AsyncIterable<Record<string, unknown>[]>): AsyncGenerator<Record<string, unknown>[]> {
  let held: Record<string, unknown>[] = [];
  for await (const part of source) {
    for (const r of part) {
      held.push(r);
      if (held.length === MASS_BATCH) {
        yield held;
        held = [];
      }
    }
  }
  if (held.length > 0) yield held;
}

const lineCounts = new WeakMap<Blob, Promise<number>>();

/** How many non-blank lines a JSON Lines file holds (its records, when it is valid); read once per file. */
export function jsonLinesCount(file: Blob, size?: number): Promise<number> {
  const known = lineCounts.get(file);
  if (known) return known;
  const run = (async () => {
    let n = 0;
    let filled = false;
    for await (const part of slices(file, undefined, size)) {
      for (let i = 0; i < part.length; i++) {
        const b = part[i]!;
        if (b === 0x0a) {
          if (filled) n++;
          filled = false;
        } else if (!filled && !isSpace(b)) filled = true;
      }
    }
    return filled ? n + 1 : n;
  })();
  lineCounts.set(file, run);
  run.catch(() => lineCounts.delete(file));
  return run;
}

async function openJsonLines(file: Blob, name: string, sample: number, size?: number): Promise<BigJson> {
  const first: Record<string, unknown>[] = [];
  let seen = 0;
  let bytes = 0;
  // Read up to what tells the canvas could not hold it, not to the end: the whole file is counted afterwards
  for await (const part of jsonLines(file, undefined, size, (n) => { bytes += n; })) {
    for (const r of part) {
      seen++;
      if (first.length < sample) first.push(r);
    }
    if (seen > CANVAS_LIMIT) break;
  }
  const table = tableName(name);
  const done = bytes >= file.size - 3;
  const rows: StreamedRows = {
    count: seen,
    ...(done ? {} : {
      counted: jsonLinesCount(file, size),
      // The lines read tell their average size: the rest of the file in proportion, a little over
      estimated: Math.max(seen, Math.ceil(((file.size * seen) / Math.max(1, bytes)) * 1.05)),
    }),
    rows: (signal?: AbortSignal) => rebatched(jsonLines(file, signal, size)),
  };
  return { data: { [table]: first }, streams: new Map([[table, rows]]), layout: 'lines' };
}

// ─── Array / object ───────────────────────────────────────

interface Container {
  arr: boolean;
  /** Path of this container; null inside an array (not a record source) */
  path: string | null;
  /** Values started in it */
  count: number;
  /** Object: the key read last */
  key: string | null;
  /** Object: what comes next */
  phase: 'key' | 'colon' | 'value' | 'comma';
  /** Array: a value comes next (after '[' or ',') */
  expectValue: boolean;
}

interface ScannerOptions {
  /** Keep the structure, every array with a path cut past `sample` values */
  sample?: number;
  /** The path whose array values are kept, parsed, in `values` */
  target?: string;
}

/**
 * The structural pass over a JSON file, fed slice by slice: strings, escapes
 * and nesting followed byte by byte (every structural byte is ASCII, so UTF-8
 * is safe to scan), the keys of objects decoded to know each array's path.
 */
class JsonScanner {
  private readonly stack: Container[] = [];
  private inString = false;
  private escape = false;
  /** Inside a number, true, false or null: its next bytes are its own */
  private inScalar = false;
  private keyParts: Uint8Array[] | null = null;
  /** The string under way is a key */
  private inKey = false;
  private rootSeen = false;
  private offset = 0;
  private readonly decoder = new TextDecoder();
  // Skeleton
  private readonly out: Uint8Array[] = [];
  private outSize = 0;
  private skipDepth = -1;
  // Target value under way
  private valueParts: Uint8Array[] | null = null;
  /** The target array the value under way belongs to */
  private valueOwner: Container | null = null;
  /** Values of each array with a path, once closed */
  readonly lengths = new Map<string, number>();
  /** Paths of the arrays cut */
  readonly cut = new Set<string>();
  /** Target values parsed, taken by the caller */
  values: Record<string, unknown>[] = [];
  /** The target array closed: nothing more to read */
  targetClosed = false;

  private readonly opts: ScannerOptions;

  constructor(opts: ScannerOptions) {
    this.opts = opts;
  }

  /** Values started so far in the root array (0 when the root is no array). */
  get rootCount(): number {
    const root = this.stack[0];
    return root?.arr ? root.count : 0;
  }

  /** Bytes fed so far. */
  get bytesRead(): number {
    return this.offset;
  }

  private pathOf(parent: Container | undefined): string | null {
    if (!parent) return '';
    if (parent.arr || parent.path === null) return null;
    return parent.path ? `${parent.path}.${parent.key ?? ''}` : (parent.key ?? '');
  }

  private bad(at: number, what: string): JsonFileError {
    return new JsonFileError(`byte ${this.offset + at}: ${what}`);
  }

  private keep(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    this.outSize += bytes.length;
    if (this.outSize > MAX_SKELETON) throw new JsonFileError('structure too big to be read in slices');
    this.out.push(bytes);
  }

  private endValue(buf: Uint8Array, start: number, end: number): void {
    const parts = this.valueParts!;
    parts.push(buf.subarray(start, end));
    this.valueParts = null;
    const bytes = concat(parts);
    if (!bytes.some((x) => !isSpace(x))) return;
    let v: unknown;
    try {
      v = JSON.parse(this.decoder.decode(bytes));
    } catch {
      throw new JsonFileError(`byte ${this.offset + end}: invalid value`);
    }
    if (isRecord(v)) this.values.push(v);
  }

  feed(buf: Uint8Array): void {
    const { sample, target } = this.opts;
    const stack = this.stack;
    let copyFrom = this.skipDepth < 0 ? 0 : -1;
    let keyStart = this.keyParts ? 0 : -1;
    let valueStart = this.valueParts ? 0 : -1;
    for (let i = 0; i < buf.length; i++) {
      let b = buf[i]!;
      if (this.inString) {
        // To the closing quote at native speed: a quote after an odd run of backslashes is escaped
        let from = i;
        if (this.escape) {
          this.escape = false;
          from = i + 1;
        }
        let close = -1;
        for (let j = from; ;) {
          const q = buf.indexOf(0x22, j);
          const end = q < 0 ? buf.length : q;
          let k = end - 1;
          while (k >= from && buf[k] === 0x5c) k--;
          const odd = (end - 1 - k) % 2 === 1;
          if (q < 0) {
            // The string goes on in the next slice; a backslash left open escapes its first byte
            this.escape = odd;
            break;
          }
          if (!odd) {
            close = q;
            break;
          }
          j = q + 1;
          from = j;
        }
        if (close < 0) {
          i = buf.length;
          continue;
        }
        i = close;
        this.inString = false;
        if (this.inKey) {
          this.inKey = false;
          const top = stack[stack.length - 1]!;
          top.phase = 'colon';
          if (this.keyParts) {
            this.keyParts.push(buf.subarray(keyStart, i));
            const raw = this.decoder.decode(concat(this.keyParts));
            let key = raw;
            try { key = JSON.parse(`"${raw}"`) as string; } catch { /* kept raw */ }
            top.key = key;
            this.keyParts = null;
            keyStart = -1;
          }
        }
        continue;
      }
      if (this.inScalar) {
        while (b !== 0x5d && b !== 0x7d && b !== 0x2c && b !== 0x3a && !isSpace(b)) {
          if (++i === buf.length) break;
          b = buf[i]!;
        }
        if (i === buf.length) continue;
        this.inScalar = false;
      }
      const closing = b === 0x5d || b === 0x7d || b === 0x2c || b === 0x3a;
      if (isSpace(b)) continue;
      const top = stack[stack.length - 1];
      // A value starts: at the root, after '[' or ',' in an array, after ':' in an object
      if (!closing) {
        if (!top) {
          if (this.rootSeen) throw this.bad(i, 'more than one value');
          this.rootSeen = true;
        } else if (top.arr) {
          if (!top.expectValue) throw this.bad(i, 'comma expected');
          top.expectValue = false;
          top.count++;
          if (target !== undefined && top.path === target) {
            this.valueParts = [];
            this.valueOwner = top;
            valueStart = i;
          }
        } else if (top.phase === 'value') {
          top.phase = 'comma';
          top.count++;
        } else if (!(top.phase === 'key' && b === 0x22)) {
          throw this.bad(i, 'unexpected character');
        }
      }
      if (b === 0x22) {
        this.inString = true;
        if (top && !top.arr && top.phase === 'key') {
          this.inKey = true;
          // Decoded only where it names a path: the fields of records (inside an array) are not followed
          if (top.path !== null) {
            this.keyParts = [];
            keyStart = i + 1;
          }
        }
        continue;
      }
      if (b === 0x7b || b === 0x5b) {
        stack.push({ arr: b === 0x5b, path: this.pathOf(top), count: 0, key: null, phase: 'key', expectValue: true });
        continue;
      }
      if (b === 0x3a) {
        if (!top || top.arr || top.phase !== 'colon') throw this.bad(i, 'unexpected colon');
        top.phase = 'value';
        continue;
      }
      if (b === 0x2c) {
        if (!top) throw this.bad(i, 'unexpected comma');
        if (top.arr) {
          if (this.valueParts && this.valueOwner === top) {
            this.endValue(buf, valueStart, i);
            valueStart = -1;
          }
          top.expectValue = true;
          // The next value would pass the sample: cut from this comma to the array's end
          if (sample !== undefined && this.skipDepth < 0 && top.path !== null && top.count >= sample) {
            this.skipDepth = stack.length;
            this.cut.add(top.path);
            if (copyFrom >= 0) this.keep(buf.subarray(copyFrom, i));
            copyFrom = -1;
          }
        } else {
          if (top.phase !== 'comma') throw this.bad(i, 'unexpected comma');
          top.phase = 'key';
        }
        continue;
      }
      if (b === 0x5d || b === 0x7d) {
        if (!top || top.arr !== (b === 0x5d)) throw this.bad(i, 'unbalanced bracket');
        if (top.arr && this.valueParts && this.valueOwner === top) {
          this.endValue(buf, valueStart, i);
          valueStart = -1;
        }
        if (top.arr && top.path !== null) this.lengths.set(top.path, top.count);
        if (top.arr && this.opts.target !== undefined && top.path === this.opts.target) this.targetClosed = true;
        if (this.skipDepth === stack.length) {
          this.skipDepth = -1;
          copyFrom = i;
        }
        stack.pop();
        continue;
      }
      // A number, true, false, null: its next bytes are its own
      this.inScalar = true;
    }
    if (this.keyParts && keyStart >= 0) this.keyParts.push(buf.slice(keyStart));
    if (this.valueParts && valueStart >= 0) this.valueParts.push(buf.slice(valueStart));
    if (sample !== undefined && copyFrom >= 0) this.keep(buf.slice(copyFrom));
    this.offset += buf.length;
  }

  /** The whole file fed: it must have been one complete value. */
  end(): void {
    if (this.inString || this.stack.length > 0 || !this.rootSeen) throw new JsonFileError('unexpected end of file');
  }

  /** The structure kept; stopped early inside the root array, that array closed. */
  skeleton(stoppedInRoot = false): Uint8Array {
    const body = concat(this.out.length > 0 ? this.out : [new Uint8Array(0)]);
    if (!stoppedInRoot) return body;
    // Cut at a comma, the array still open: it is closed after its last value kept
    return concat([body, new Uint8Array([0x5d])]);
  }
}

/** The values of the array at `path`, parsed, by batches; the next slice read once the batches of the last are taken. */
async function* arrayValues(file: Blob, path: string, signal?: AbortSignal, size?: number): AsyncGenerator<Record<string, unknown>[]> {
  const scanner = new JsonScanner({ target: path });
  async function* parts(): AsyncGenerator<Record<string, unknown>[]> {
    for await (const part of slices(file, signal, size)) {
      scanner.feed(part);
      if (scanner.values.length > 0) {
        const got = scanner.values;
        scanner.values = [];
        yield got;
      }
      // Its array read whole: the rest of the file (other tables) is not
      if (scanner.targetClosed) return;
    }
    scanner.end();
  }
  yield* rebatched(parts());
}

const arrayCounts = new WeakMap<Blob, Map<string, Promise<number>>>();

/** How many values the array at `path` holds; read once per file and path. */
function countArray(file: Blob, path: string, size?: number): Promise<number> {
  let byPath = arrayCounts.get(file);
  if (!byPath) arrayCounts.set(file, (byPath = new Map()));
  const known = byPath.get(path);
  if (known) return known;
  const run = (async () => {
    const scanner = new JsonScanner({});
    for await (const part of slices(file, undefined, size)) scanner.feed(part);
    scanner.end();
    return scanner.lengths.get(path) ?? 0;
  })();
  byPath.set(path, run);
  run.catch(() => byPath.delete(path));
  return run;
}

async function openJsonTree(file: Blob, layout: 'array' | 'object', sample: number, size?: number): Promise<BigJson> {
  const scanner = new JsonScanner({ sample });
  // An array at the root: read up to what tells the canvas could not hold it, the rest counted afterwards.
  // An object: read to its end (an array of it may come last).
  let stopped = false;
  for await (const part of slices(file, undefined, size)) {
    scanner.feed(part);
    if (layout === 'array' && scanner.rootCount > CANVAS_LIMIT) {
      stopped = true;
      break;
    }
  }
  if (!stopped) scanner.end();
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(scanner.skeleton(stopped)));
  } catch {
    throw new JsonFileError('invalid JSON');
  }
  const streams = new Map<string, StreamedRows>();
  if (stopped) {
    const seen = scanner.rootCount;
    streams.set('', {
      count: seen,
      counted: countArray(file, '', size),
      estimated: Math.max(seen, Math.ceil(((file.size * seen) / Math.max(1, scanner.bytesRead)) * 1.05)),
      rows: (signal?: AbortSignal) => arrayValues(file, '', signal, size),
    });
  } else {
    for (const path of scanner.cut) {
      streams.set(path, {
        count: scanner.lengths.get(path) ?? 0,
        rows: (signal?: AbortSignal) => arrayValues(file, path, signal, size),
      });
    }
  }
  return { data, streams, layout };
}

/**
 * A JSON file too big to be read as one text, opened for the mapping: its
 * structure with each array of records cut to its first `sample` ones, and
 * the arrays cut read again by batches. Null when it is no JSON.
 */
export async function openBigJson(file: Blob, name: string, sample: number, size?: number): Promise<BigJson | null> {
  const layout = await sniffJsonLayout(file);
  if (layout === null) return null;
  if (layout === 'lines') return openJsonLines(file, name, sample, size);
  return openJsonTree(file, layout, sample, size);
}
