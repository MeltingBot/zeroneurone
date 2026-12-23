/** Text without its leading UTF-8 byte order mark, if any */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Split CSV text into records, keeping line breaks that sit inside quotes.
 *
 * A quoted cell may span several lines (RFC 4180; Excel writes one for every
 * Alt+Enter), so splitting on '\n' first would cut such a row in two. Each
 * returned record still carries its quotes and is meant for a per-record field
 * parser. Line endings are normalised to '\n', including inside cells, and
 * blank records are dropped.
 *
 * A doubled quote ("") toggles the state twice, so it needs no special case.
 */
export function splitCSVRecords(content: string): string[] {
  const text = content.replace(/\r\n?/g, '\n');
  const records: string[] = [];
  let start = 0;
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === '\n' && !inQuotes) {
      records.push(text.slice(start, i));
      start = i + 1;
    }
  }
  records.push(text.slice(start));

  // An unbalanced quote (a stray inch mark, say) would swallow every row after
  // it into one record: fall back to plain lines so only that row suffers.
  const result = inQuotes ? text.split('\n') : records;
  return result.filter((r) => r.trim());
}

/** Delimiters the detection looks for, the first one winning a tie */
export const CSV_DELIMITERS = [',', ';', '\t', '|'] as const;

/**
 * The first non-blank record of a CSV, as splitCSVRecords would give it, read
 * without going through the rest of the text (a file of hundreds of
 * megabytes is not split to read its header). A quote left open to the end
 * falls back to the first plain line, as splitCSVRecords does.
 */
export function firstCSVRecord(content: string): string {
  let start = 0;
  while (start < content.length) {
    let inQuotes = false;
    let end = -1;
    for (let i = start; i < content.length; i++) {
      const ch = content[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if ((ch === '\n' || ch === '\r') && !inQuotes) {
        end = i;
        break;
      }
    }
    if (inQuotes) {
      // Unbalanced quote: plain lines, the first non-blank one
      const lines = content.slice(start).split(/\r\n?|\n/);
      return (lines.find((l) => l.trim()) ?? '').replace(/\r\n?/g, '\n');
    }
    const record = (end < 0 ? content.slice(start) : content.slice(start, end)).replace(/\r\n?/g, '\n');
    if (record.trim()) return record;
    if (end < 0) return '';
    start = end + (content[end] === '\r' && content[end + 1] === '\n' ? 2 : 1);
  }
  return '';
}

/**
 * Delimiter of a CSV, from its first record: the most frequent of `,`, `;`,
 * tab and `|` outside quotes (`,` when none).
 */
export function detectCSVDelimiter(content: string): string {
  const candidates: readonly string[] = CSV_DELIMITERS;
  const firstLine = firstCSVRecord(content);

  let inQuotes = false;
  const counts: Record<string, number> = Object.fromEntries(candidates.map((c) => [c, 0]));
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') {
      if (inQuotes && firstLine[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes && candidates.includes(ch)) {
      counts[ch]++;
    }
  }

  let best = ',';
  let bestCount = -1;
  for (const c of candidates) {
    if (counts[c] > bestCount) {
      best = c;
      bestCount = counts[c];
    }
  }
  return bestCount > 0 ? best : ',';
}

/** Fields of one CSV record (quotes removed, doubled quotes unescaped). */
export function parseCSVLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];

    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === delimiter && !inQuotes) {
      result.push(current);
      current = '';
    } else {
      current += char;
    }
  }

  result.push(current);
  return result;
}

/** Column names of a header record: trimmed, an empty or repeated one numbered. */
function headerNames(line: string, delimiter: string): string[] {
  const seen = new Map<string, number>();
  return parseCSVLine(line, delimiter).map((raw, i) => {
    const base = raw.trim() || `column_${i + 1}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}_${n}`;
  });
}

/**
 * Rows of a CSV with a header line, as records keyed by column name (BOM
 * dropped, headers trimmed). Empty or duplicate header names get a
 * numbered name so that no column is lost. The delimiter is detected
 * unless given.
 */
export function csvToRecords(content: string, forcedDelimiter?: string): { headers: string[]; records: Record<string, string>[] } {
  const text = stripBom(content);
  const lines = splitCSVRecords(text);
  if (lines.length === 0) return { headers: [], records: [] };
  return csvLinesToRecords(lines[0]!, forcedDelimiter || detectCSVDelimiter(text), lines.slice(1));
}

/**
 * csvToRecords from the bytes of a file (UTF-8, BOM dropped), without building
 * its whole text: the lines are found in the bytes (quotes respected) and
 * decoded one by one. A file of hundreds of megabytes then never sits in
 * memory as one string (twice its size as soon as one character is not
 * Latin-1) beside the records read from it.
 */
export function csvBytesToRecords(bytes: Uint8Array, forcedDelimiter?: string): { headers: string[]; records: Record<string, string>[] } {
  const lines = csvLines(bytes);
  const first = lines.next();
  if (first.done) return { headers: [], records: [] };
  return csvLinesToRecords(first.value, forcedDelimiter || detectCSVDelimiter(first.value), lines);
}

/** The delimiter detectCSVDelimiter finds in a file's bytes (its first record only is decoded). */
export function detectCSVBytesDelimiter(bytes: Uint8Array): string {
  const first = csvLines(bytes).next();
  return first.done ? ',' : detectCSVDelimiter(first.value);
}

/** The non-blank records of a CSV's bytes, decoded one by one (line breaks inside quotes kept, as `\n`). */
function* csvLines(bytes: Uint8Array): Generator<string> {
  const decoder = new TextDecoder();
  let at = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (at < bytes.length) {
    let inQuotes = false;
    let i = at;
    for (; i < bytes.length; i++) {
      const b = bytes[i];
      if (b === 0x22) inQuotes = !inQuotes;
      else if (b === 0x0a && !inQuotes) break;
    }
    if (inQuotes) {
      // A quote left open: plain lines from here (as splitCSVRecords), so that only this row suffers
      for (const line of decoder.decode(bytes.subarray(at)).replace(/\r\n?/g, '\n').split('\n')) if (line.trim()) yield line;
      return;
    }
    const line = decoder.decode(bytes.subarray(at, i)).replace(/\r\n?/g, '\n');
    at = i + 1;
    if (line.trim()) yield line;
  }
}

/** Records of the lines after the header (`head`), with `delimiter`. */
export function csvLinesToRecords(head: string, delimiter: string, lines: Iterable<string>): { headers: string[]; records: Record<string, string>[] } {
  const headers = headerNames(head, delimiter);
  // Every record copies a template that has all the columns: built empty then filled key by key, a
  // record of many columns took the engine's slow, large form (1.3 GB for 823 982 records of 23
  // columns, against 0.2 GB so)
  const template: Record<string, string> = {};
  for (const h of headers) template[h] = '';
  // The values of a column shared while they repeat (an operator, a status, the address of a site
  // shared by its transmitters): one string each, not one per record
  const pools = headers.map(() => new Map<string, string>() as Map<string, string> | null);
  const records: Record<string, string>[] = [];
  for (const line of lines) {
    const values = line.includes('"') ? parseCSVLine(line, delimiter) : line.split(delimiter);
    const record = { ...template };
    for (let i = 0; i < headers.length; i++) {
      let v = (values[i] ?? '').trim();
      const pool = pools[i];
      if (pool) {
        const shared = pool.get(v);
        if (shared !== undefined) v = shared;
        else {
          v = detached(v);
          pool.set(v, v);
          // A column whose values hardly repeat (an id): no sharing, the pool would only cost
          if (pool.size > SHARE_PROBE && pool.size * 2 > records.length + 1) pools[i] = null;
        }
      } else v = detached(v);
      record[headers[i]!] = v;
    }
    records.push(record);
  }
  return { headers, records };
}

/** Records read before a column whose values hardly repeat stops being shared. */
const SHARE_PROBE = 50_000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
/**
 * A copy of a value that does not hold on to the text it was cut from. The
 * JavaScript engine keeps a piece of 13 characters or more as a view on its
 * source: one such value kept would keep the whole file in memory (hundreds
 * of megabytes, twice that as soon as one character is not Latin-1).
 */
function detached(v: string): string {
  return v.length < 13 ? v : decoder.decode(encoder.encode(v));
}

/** Values the native import reads in a `type` column */
const NATIVE_TYPES = new Set(['element', 'lien', 'link', 'event', 'evenement', 'événement']);

/**
 * Whether the native CSV import understands this file; other CSV files need
 * the column mapping. Native: a `type` column holding only element, lien /
 * link or event, or, without one, a label column (label / nom / name) or both ends of
 * a link. A `type` column of another tool (account type, say) would make the
 * native import skip every row, so it calls for the mapping.
 */
export function isNativeCSV(content: string): boolean {
  const byHeader = isNativeCSVHeader(content);
  if (byHeader !== null) return byHeader;
  const lower = headersOf(content).map((h) => h.toLowerCase());
  const typeCol = headersOf(content)[lower.indexOf('type')]!;
  const { records } = csvToRecords(content);
  const values = records.map((r) => r[typeCol]!.toLowerCase()).filter(Boolean);
  return values.length > 0 && values.every((v) => NATIVE_TYPES.has(v));
}

function headersOf(content: string): string[] {
  const text = stripBom(content);
  const head = firstCSVRecord(text);
  return head ? headerNames(head, detectCSVDelimiter(text)) : [];
}

/**
 * isNativeCSV from the beginning of a file only (its header line): the answer,
 * or null when a `type` column asks for the rows (then read the whole file).
 */
export function isNativeCSVHeader(content: string): boolean | null {
  const lower = headersOf(content).map((h) => h.toLowerCase());
  if (lower.includes('type')) return null;
  const h = new Set(lower);
  const any = (names: string[]) => names.some((n) => h.has(n));
  if (any(['label', 'nom', 'name'])) return true;
  return any(['de', 'from', 'source']) && any(['vers', 'to', 'target']);
}

// A plain number (-1250, +3,5, -0.75) cannot run as a formula: left as is,
// so a spreadsheet still sums and sorts it
const PLAIN_NUMBER = /^[+-]?(\d+([.,]\d+)?|[.,]\d+)$/;

/**
 * One CSV field, quoted when needed. A cell starting with = + - @ (or a tab
 * or a carriage return) is a formula to a spreadsheet: it gets a leading '
 * so it opens as text, plain numbers excepted. Labels and values come from
 * imports and collaborators, so none of them can be trusted.
 */
export function escapeCsvField(value: string, delimiter = ','): string {
  const text = /^[=+\-@\t\r]/.test(value) && !PLAIN_NUMBER.test(value) ? `'${value}` : value;
  return text.includes(delimiter) || /[",'\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Undo escapeCsvField's formula guard, when reading back a CSV this app wrote */
export function unescapeCsvField(value: string): string {
  return /^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value;
}
