import { csvLinesToRecords, detectCSVDelimiter } from '../utils/csv';
import { CANVAS_LIMIT, MASS_BATCH } from './massImport';
import type { StreamedRows } from './parquetTable';

/**
 * A CSV file read slice by slice, never whole: its records (quotes respected
 * across slices, as csvBytesToRecords), their number, and a file too big for
 * the canvas opened as a sample plus the file read again at the import.
 */

/** Bytes read at a time. */
const SLICE = 8 << 20;
/** A record still open past this many bytes (a quote never closed): read as plain lines, as csvBytesToRecords. */
const MAX_RECORD = 16 << 20;

const isBom = (b: Uint8Array) => b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf;

async function* slices(file: Blob, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < file.size; at += SLICE) {
    signal?.throwIfAborted();
    yield new Uint8Array(await file.slice(at, at + SLICE).arrayBuffer());
  }
}

function joined(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** A record found in a slice: its bytes, or text read as plain lines (a quote never closed). */
type Found = { buf: Uint8Array; start: number; end: number } | { plain: string };

/**
 * The records of `file`, one slice's worth at a time: each ending in a line
 * break outside quotes, then the last one. A record left open too long, or
 * a last one with a quote never closed, comes as plain text.
 */
async function* scan(file: Blob, signal?: AbortSignal): AsyncGenerator<Found[]> {
  let carry = new Uint8Array(0);
  let first = true;
  for await (const part of slices(file, signal)) {
    const buf = joined(carry, part);
    let at = first && isBom(buf) ? 3 : 0;
    first = false;
    const found: Found[] = [];
    let inQuotes = false;
    for (let i = at; i < buf.length; i++) {
      const b = buf[i];
      if (b === 0x22) inQuotes = !inQuotes;
      else if (b === 0x0a && !inQuotes) {
        found.push({ buf, start: at, end: i });
        at = i + 1;
      }
    }
    carry = buf.slice(at);
    if (carry.length > MAX_RECORD) {
      found.push({ plain: new TextDecoder().decode(carry) });
      carry = new Uint8Array(0);
    }
    yield found;
  }
  if (carry.length === 0) return;
  let inQuotes = false;
  for (const b of carry) if (b === 0x22) inQuotes = !inQuotes;
  yield [inQuotes ? { plain: new TextDecoder().decode(carry) } : { buf: carry, start: 0, end: carry.length }];
}

const plainLines = (text: string) => text.replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim());

/** The non-blank records of a CSV file, decoded one by one (line breaks inside quotes kept, as `\n`). */
export async function* csvFileLines(file: Blob, signal?: AbortSignal): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  for await (const found of scan(file, signal)) {
    for (const f of found) {
      if ('plain' in f) yield* plainLines(f.plain);
      else {
        const line = decoder.decode(f.buf.subarray(f.start, f.end)).replace(/\r\n?/g, '\n');
        if (line.trim()) yield line;
      }
    }
  }
}

/** Blank bytes: space, tab, carriage return. */
const blank = (b: number) => b === 0x20 || b === 0x09 || b === 0x0d;

const counted = new WeakMap<Blob, Promise<number>>();

/** How many non-blank records a CSV file holds, header included; read once per file (a count under way shared). */
export function csvFileCount(file: Blob): Promise<number> {
  const known = counted.get(file);
  if (known) return known;
  const run = (async () => {
    let n = 0;
    for await (const found of scan(file)) {
      for (const f of found) {
        if ('plain' in f) n += plainLines(f.plain).length;
        else {
          for (let i = f.start; i < f.end; i++) {
            if (!blank(f.buf[i]!)) {
              n++;
              break;
            }
          }
        }
      }
    }
    return n;
  })();
  counted.set(file, run);
  run.catch(() => counted.delete(file));
  return run;
}

/**
 * A CSV file too big for the canvas (more than CANVAS_LIMIT records): its
 * first `sample` records as the table named after the file, and the file read
 * again by batches at the import, with `delimiter` (`detected` when empty).
 * Null when the canvas could hold it: it is then read whole.
 */
export async function openBigCsv(file: Blob, name: string, delimiter: string, sample: number): Promise<{ table: Record<string, Record<string, string>[]>; streamed: StreamedRows; detected: string } | null> {
  // Read up to what tells the canvas could not hold it, not to the end: the whole file is counted afterwards
  let head: string | null = null;
  const firsts: string[] = [];
  let seen = 0;
  // Characters read (a byte each when ASCII; more bytes otherwise, the estimate then too high, not too low)
  let chars = 0;
  for await (const line of csvFileLines(file)) {
    chars += line.length + 1;
    if (head === null) head = line;
    else {
      seen++;
      if (firsts.length < sample) firsts.push(line);
      if (seen > CANVAS_LIMIT) break;
    }
  }
  if (head === null || seen <= CANVAS_LIMIT) return null;
  const detected = detectCSVDelimiter(head);
  const delim = delimiter || detected;
  const header = head;
  return {
    table: { [name.replace(/\.[^.]+$/, '') || 'csv']: csvLinesToRecords(header, delim, firsts).records },
    detected,
    streamed: {
      count: seen,
      counted: csvFileCount(file).then((n) => n - 1),
      // The lines read so far tell their average size: the rest of the file in proportion, a little over
      estimated: Math.max(seen, Math.ceil(((file.size * (seen + 1)) / chars - 1) * 1.05)),
      rows: async function* (signal?: AbortSignal) {
        let skipped = false;
        let held: string[] = [];
        for await (const line of csvFileLines(file, signal)) {
          if (!skipped) {
            skipped = true;
            continue;
          }
          held.push(line);
          if (held.length === MASS_BATCH) {
            yield csvLinesToRecords(header, delim, held).records;
            held = [];
          }
        }
        if (held.length > 0) yield csvLinesToRecords(header, delim, held).records;
      },
    },
  };
}
