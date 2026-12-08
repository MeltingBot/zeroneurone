// Moteur « segments » en mode paginé (BIGDATA.md §6, §9.5 et §9.6) : même format sur disque que
// segments.ts, mais rien de volumineux n'est déchiffré à l'ouverture. Les colonnes et les index
// passent par un cache borné de blocs en clair (paged.ts) ; chaque requête rend présents les blocs
// qu'elle va lire, par lots qui tiennent dans le budget, puis les relâche.
//
// Restent résidents en permanence (petits, ou nécessaires pour planifier les lectures) : l'en-tête,
// le dictionnaire des numéros et sa table, les offsets du CSR et de l'index (numéro, temps), les
// rectangles de Hilbert, les termes et offsets de l'index inversé, les dictionnaires des cellules et
// IMEI (à la première lecture par id). Leur taille est rapportée (`residentFixedBytes`).
//
// Format v3 : les positions sont rangées dans l'ordre de Hilbert, donc un bloc spatial est une plage
// contiguë de lignes. Les résultats doivent être identiques à ceux de segments.ts : mêmes parcours,
// même ordre de sortie.

import type { CallRecord } from '../../generator/types';
import { coversAll, lowerBound, type TemporalCsr } from './csr';
import { postingsOf, type InvertedIndex } from './inverted';
import { idAt, NONE, numberAt, numberColumnFromBytes, rowOfId, type IdColumn, type NumberCodec, type NumberColumn } from './columns';
import { chunked, chunkedRows, PagedStore, type PagedFile, type PagedStats, type Want } from './paged';
import { benchDir, decoder, FileStore, readMeta, SegmentsEngine, type Meta, type SegmentsOptions } from './segments';
import type { Box, EngineInfo, Histogram, Kind, PositionRow, Window } from './types';

/** Colonne paginée : le fichier et sa vue typée sur le tampon creux. */
interface PagedCol {
  file: PagedFile;
  col: NumberColumn;
  size: number;
}

interface PagedSegment {
  meta: Meta;
  names: string[];
  ids: Map<string, number>;
  g: TemporalCsr;
  csr: { nbr: PagedFile; sec: PagedFile; ms: PagedFile };
  pos: {
    ids: IdColumn;
    orig: PagedCol;
    msisdn: PagedCol;
    sec: PagedCol;
    ms: PagedCol;
    lat: PagedCol;
    lon: PagedCol;
    source: PagedCol;
    bounds: Float64Array;
    blockSize: number;
    byOffsets: Uint32Array;
    byRows: PagedCol;
  };
  msg: { ids: IdColumn; from: PagedCol; sec: PagedCol; ms: PagedCol; fts: InvertedIndex; postings: PagedFile };
  residentFixedBytes: number;
}

const span = (c: PagedCol, from: number, to: number): Want => [c.file, from * c.size, to * c.size];
const at = (c: PagedCol, row: number) => numberAt(c.col, row);

/** Découpe [from, to) en tranches d'au plus un bloc d'une colonne de `width` octets par valeur. */
function slices(from: number, to: number, blockBytes: number, width: number): [number, number][] {
  const step = Math.max(1, Math.floor(blockBytes / width));
  const out: [number, number][] = [];
  for (let a = from; a < to; a += step) out.push([a, Math.min(to, a + step)]);
  return out;
}

export class PagedSegmentsEngine extends SegmentsEngine {
  private p: PagedSegment | null = null;
  private paged: PagedStore | null = null;
  private calls: Record<string, PagedCol> | null = null;
  private enums: { cells: string[]; imeis: string[] } | null = null;
  private peakResident = 0;

  constructor(opts: SegmentsOptions & { cacheBytes: number }) {
    super(opts);
  }

  private need(): PagedSegment {
    if (this.p === null) throw new Error('Segment non ouvert');
    return this.p;
  }

  private store_(): PagedStore {
    if (this.paged === null) throw new Error('Segment non ouvert');
    return this.paged;
  }

  override async open(): Promise<void> {
    const t0 = performance.now();
    const dir = await benchDir(false);
    const meta = await readMeta(dir, this.cipher);
    if (meta.ids.positions.kind !== 'implicit' || meta.ids.messages.kind !== 'implicit' || meta.ids.calls.kind !== 'implicit') {
      throw new Error('Mode paginé : identifiants en chaînes non pris en charge');
    }
    const files = new FileStore(dir, this.cipher, meta.sealBlockBytes);
    let fixed = 0;
    const raw = async (name: string) => {
      const b = await files.read(name);
      fixed += b.byteLength;
      return b;
    };
    const names = JSON.parse(decoder.decode(await raw('names.json'))) as string[];
    const store = new PagedStore(dir, this.cipher, this.opts.cacheBytes!, meta.sealBlockBytes);
    const col = async (name: string, codec: NumberCodec): Promise<PagedCol> => {
      const file = await store.open(name);
      const c = numberColumnFromBytes(codec, file.buffer);
      return { file, col: c, size: c.data.BYTES_PER_ELEMENT };
    };
    const csr = { nbr: await store.open('csr.nbr.u32'), sec: await store.open('csr.sec.u32'), ms: await store.open('csr.ms.u16') };
    const g: TemporalCsr = {
      n: meta.n,
      offsets: new Uint32Array(await raw('csr.offsets.u32')),
      nbr: new Uint32Array(csr.nbr.buffer),
      sec: new Uint32Array(csr.sec.buffer),
      ms: new Uint16Array(csr.ms.buffer),
      minKey: meta.minKey,
      maxKey: meta.maxKey,
    };
    if (g.offsets.length !== meta.n + 1 || g.nbr.length !== 2 * meta.counts.calls) throw new Error('Segment incohérent avec son en-tête');
    const pos: PagedSegment['pos'] = {
      ids: meta.ids.positions as IdColumn,
      orig: await col('positions.orig.u32', 'u32'),
      msisdn: await col('positions.msisdn.u32', 'u32'),
      sec: await col('positions.sec.u32', 'u32'),
      ms: await col('positions.ms.u16', 'u16'),
      lat: await col('positions.lat', meta.codecs['positions.lat']!),
      lon: await col('positions.lon', meta.codecs['positions.lon']!),
      source: await col('positions.source', meta.codecs['positions.source']!),
      bounds: new Float64Array(await raw('positions.hilbert.bounds.f64')),
      blockSize: meta.blockSize,
      byOffsets: new Uint32Array(await raw('positions.bymsisdn.offsets.u32')),
      byRows: await col('positions.bymsisdn.rows.u32', 'u32'),
    };
    const terms = JSON.parse(decoder.decode(await raw('messages.fts.terms.json'))) as string[];
    const postings = await store.open('messages.fts.postings.u32');
    const msg: PagedSegment['msg'] = {
      ids: meta.ids.messages as IdColumn,
      from: await col('messages.from.u32', 'u32'),
      sec: await col('messages.sec.u32', 'u32'),
      ms: await col('messages.ms.u16', 'u16'),
      fts: { terms, offsets: new Uint32Array(await raw('messages.fts.offsets.u32')), postings: new Uint32Array(postings.buffer) },
      postings,
    };
    if (pos.msisdn.col.data.length !== meta.counts.positions || msg.from.col.data.length !== meta.counts.messages) throw new Error('Segment incohérent avec son en-tête');

    this.paged = store;
    this.p = { meta, names, ids: new Map(names.map((s, i) => [s, i])), g, csr, pos, msg, residentFixedBytes: fixed };
    this.calls = null;
    this.enums = null;
    this.stamp = new Int32Array(meta.n);
    this.rowStamp = new Int32Array(meta.counts.messages);
    this.notes['openMs'] = Math.round(performance.now() - t0);
    this.notes['loadedBytes'] = fixed;
  }

  override async close(): Promise<void> {
    this.paged?.close();
    this.paged = null;
    this.p = null;
    this.calls = null;
    this.enums = null;
    await super.close();
  }

  override async count(kind: Kind): Promise<number> {
    if (this.p !== null) return this.p.meta.counts[kind];
    return super.count(kind);
  }

  /** Compteurs du cache depuis le dernier appel (une requête, pour le banc). */
  takeStats(): PagedStats | null {
    const s = this.paged?.takeStats() ?? null;
    if (s !== null && s.peakResidentBytes > this.peakResident) this.peakResident = s.peakResidentBytes;
    return s;
  }

  // ---------- graphe ----------

  override async expand(frontier: string[], w: Window): Promise<[string, string][]> {
    const { ids, names, g, csr } = this.need();
    const store = this.store_();
    const all = coversAll(g, w);
    // Nœuds traités par id croissant (localité des blocs), résultats rendus dans l'ordre du front.
    const nodes = frontier.map((name) => ids.get(name));
    const order = nodes.flatMap((u, k) => (u === undefined ? [] : [k])).sort((a, b) => nodes[a]! - nodes[b]! || a - b);
    const perNode: [string, string][][] = new Array(frontier.length);
    await chunked(
      store,
      order,
      (k) => {
        const u = nodes[k]!;
        const a = g.offsets[u]!;
        const b = g.offsets[u + 1]!;
        return [
          [csr.nbr, a * 4, b * 4],
          [csr.sec, a * 4, b * 4],
          [csr.ms, a * 2, b * 2],
        ];
      },
      (k) => {
        const u = nodes[k]!;
        const name = frontier[k]!;
        const out: [string, string][] = [];
        if (++this.stampValue === 0x7fffffff) (this.stamp.fill(0), (this.stampValue = 1));
        const mark = this.stampValue;
        const end = g.offsets[u + 1]!;
        for (let i = all ? g.offsets[u]! : lowerBound(g, u, w[0]); i < end; i++) {
          if (!all && g.sec[i]! * 1000 + g.ms[i]! > w[1]) break;
          const v = g.nbr[i]!;
          if (this.stamp[v] === mark) continue;
          this.stamp[v] = mark;
          out.push([name, names[v]!]);
        }
        perNode[k] = out;
      },
    );
    const result: [string, string][] = [];
    for (const list of perNode) if (list !== undefined) for (const pair of list) result.push(pair);
    return result;
  }

  override async histogram(msisdn: string, periodStart: number): Promise<Histogram> {
    const { ids, g, csr } = this.need();
    const h: Histogram = { byHour: new Array<number>(24).fill(0), byDay: new Array<number>(365).fill(0) };
    const u = ids.get(msisdn);
    if (u === undefined) return h;
    const store = this.store_();
    await chunked(
      store,
      slices(g.offsets[u]!, g.offsets[u + 1]!, store.blockBytes, 4),
      ([a, b]) => [
        [csr.sec, a * 4, b * 4],
        [csr.ms, a * 2, b * 2],
      ],
      ([a, b]) => {
        for (let i = a; i < b; i++) {
          const ts = g.sec[i]! * 1000 + g.ms[i]!;
          h.byHour[Math.floor(ts / 3_600_000) % 24]! += 1;
          h.byDay[Math.trunc((ts - periodStart) / 86_400_000)]! += 1;
        }
      },
    );
    return h;
  }

  // ---------- lecture par id ----------

  override async getCall(id: string): Promise<CallRecord | undefined> {
    const { meta, names } = this.need();
    const store = this.store_();
    const row = rowOfId(meta.ids.calls as IdColumn, id); // implicite, vérifié à l'ouverture
    if (row < 0) return undefined;
    if (this.calls === null) {
      const col = async (name: string, codec: NumberCodec): Promise<PagedCol> => {
        const file = await store.open(name);
        const c = numberColumnFromBytes(codec, file.buffer);
        return { file, col: c, size: c.data.BYTES_PER_ELEMENT };
      };
      this.calls = {
        type: await col('calls.type', meta.codecs['calls.type']!),
        caller: await col('calls.caller.u32', 'u32'),
        callee: await col('calls.callee.u32', 'u32'),
        sec: await col('calls.sec.u32', 'u32'),
        ms: await col('calls.ms.u16', 'u16'),
        duration: await col('calls.duration', meta.codecs['calls.duration']!),
        cell: await col('calls.cell.u32', 'u32'),
        imei: await col('calls.imei.u32', 'u32'),
      };
    }
    if (this.enums === null) {
      const files = new FileStore(await benchDir(false), this.cipher, meta.sealBlockBytes);
      const cells = JSON.parse(decoder.decode(await files.read('cells.json'))) as string[];
      const imeis = JSON.parse(decoder.decode(await files.read('imeis.json'))) as string[];
      this.enums = { cells, imeis };
    }
    const c = this.calls;
    await store.ensureRows([row], 0, 1, Object.values(c));
    try {
      const imei = at(c.imei!, row);
      return {
        id,
        type: meta.enums.callType[at(c.type!, row)] as CallRecord['type'],
        caller: names[at(c.caller!, row)]!,
        callee: names[at(c.callee!, row)]!,
        ts: at(c.sec!, row) * 1000 + at(c.ms!, row),
        duration: at(c.duration!, row),
        cell: this.enums.cells[at(c.cell!, row)]!,
        imei: imei === NONE ? null : this.enums.imeis[imei]!,
      };
    } finally {
      store.release();
    }
  }

  // ---------- positions ----------

  /** Matérialise les lignes de positions demandées, par lots tenant dans le budget. */
  private async positionRows(rows: ArrayLike<number>): Promise<PositionRow[]> {
    const { meta, names, pos } = this.need();
    const out: PositionRow[] = [];
    await chunkedRows(this.store_(), rows, [pos.orig, pos.msisdn, pos.sec, pos.ms, pos.lat, pos.lon, pos.source], (k) => {
      const r = rows[k]!;
      out.push({
        id: idAt(pos.ids, at(pos.orig, r)),
        msisdn: names[at(pos.msisdn, r)]!,
        ts: at(pos.sec, r) * 1000 + at(pos.ms, r),
        lat: at(pos.lat, r),
        lon: at(pos.lon, r),
        source: meta.enums.source[at(pos.source, r)] as PositionRow['source'],
      });
    });
    return out;
  }

  override async positionsInBox(box: Box, window: Window | null, limit?: number): Promise<PositionRow[]> {
    const { pos } = this.need();
    const store = this.store_();
    const max = limit ?? Infinity;
    if (max <= 0) return [];
    const { bounds, blockSize } = pos;
    const n = pos.msisdn.col.data.length;
    // Blocs spatiaux candidats (rectangles résidents) ; chacun est une plage contiguë de lignes.
    const candidates: [number, number][] = [];
    for (let b = 0; b < bounds.length / 4; b++) {
      const o = b * 4;
      if (bounds[o + 1]! < box.minLat || bounds[o]! > box.maxLat || bounds[o + 3]! < box.minLon || bounds[o + 2]! > box.maxLon) continue;
      candidates.push([b * blockSize, Math.min(n, (b + 1) * blockSize)]);
    }
    // Filtre exact, bloc spatial par bloc spatial, dans l'ordre de segments.ts.
    const rows: number[] = [];
    await chunked(
      store,
      candidates,
      ([a, b]) => (window === null ? [span(pos.lat, a, b), span(pos.lon, a, b)] : [span(pos.lat, a, b), span(pos.lon, a, b), span(pos.sec, a, b), span(pos.ms, a, b)]),
      ([a, b]) => {
        for (let r = a; r < b; r++) {
          const y = at(pos.lat, r);
          const x = at(pos.lon, r);
          if (!(y >= box.minLat && y <= box.maxLat && x >= box.minLon && x <= box.maxLon)) continue;
          if (window !== null) {
            const t = at(pos.sec, r) * 1000 + at(pos.ms, r);
            if (t < window[0] || t > window[1]) continue;
          }
          rows.push(r);
          if (rows.length >= max) return true;
        }
        return false;
      },
    );
    return this.positionRows(rows);
  }

  override async positionsOf(msisdn: string, window: Window): Promise<PositionRow[]> {
    const { ids, pos } = this.need();
    const e = ids.get(msisdn);
    if (e === undefined) return [];
    const store = this.store_();
    const o0 = pos.byOffsets[e]!;
    const o1 = pos.byOffsets[e + 1]!;
    // Lignes du numéro (triées par temps), puis leurs horodatages : copies locales, le temps de la requête.
    const list = new Uint32Array(o1 - o0);
    await chunked(store, slices(o0, o1, store.blockBytes, 4), ([a, b]) => [span(pos.byRows, a, b)], ([a, b]) => {
      for (let k = a; k < b; k++) list[k - o0] = at(pos.byRows, k);
    });
    const keys = new Float64Array(list.length);
    await chunkedRows(store, list, [pos.sec, pos.ms], (k) => {
      keys[k] = at(pos.sec, list[k]!) * 1000 + at(pos.ms, list[k]!);
    });
    // Même recherche que rowsInWindow.
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (keys[mid]! < window[0]) lo = mid + 1;
      else hi = mid;
    }
    let stop = lo;
    while (stop < list.length && keys[stop]! <= window[1]) stop++;
    return this.positionRows(list.subarray(lo, stop));
  }

  // ---------- texte ----------

  override async messagesMatching(terms: string[], senders: string[], window: Window): Promise<string[]> {
    const { ids, msg } = this.need();
    const store = this.store_();
    if (++this.stampValue === 0x7fffffff) (this.stamp.fill(0), (this.stampValue = 1));
    const from = this.stampValue;
    for (const s of senders) {
      const id = ids.get(s);
      if (id !== undefined) this.stamp[id] = from;
    }
    if (++this.rowStampValue === 0x7fffffff) (this.rowStamp.fill(0), (this.rowStampValue = 1));
    const seen = this.rowStampValue;
    const out: string[] = [];
    for (const term of terms) {
      // postingsOf ne lit que les termes et les offsets (résidents) : la vue rendue donne la plage.
      const view = postingsOf(msg.fts, term);
      const first = view.byteOffset / 4;
      const list = new Uint32Array(view.length);
      await chunked(store, slices(first, first + view.length, store.blockBytes, 4), ([a, b]) => [[msg.postings, a * 4, b * 4]], ([a, b]) => {
        list.set(msg.fts.postings.subarray(a, b), a - first);
      });
      await chunkedRows(store, list, [msg.from, msg.sec, msg.ms], (k) => {
        const r = list[k]!;
        if (this.rowStamp[r] === seen || this.stamp[at(msg.from, r)] !== from) return;
        const t = at(msg.sec, r) * 1000 + at(msg.ms, r);
        if (t < window[0] || t > window[1]) return;
        this.rowStamp[r] = seen;
        out.push(idAt(msg.ids, r));
      });
    }
    return out;
  }

  override info(): EngineInfo {
    const base = super.info();
    const p = this.p;
    const store = this.paged;
    return {
      ...base,
      notes: {
        ...base.notes,
        model: `segment unique immuable, en colonnes, ${this.cipher === null ? 'en clair' : 'chiffré'}, paginé (cache borné de blocs en clair), TypeScript`,
        cacheBudgetBytes: this.opts.cacheBytes,
        blockBytes: store?.blockBytes ?? null,
        positionsOrder: p?.meta.positionsOrder ?? null,
        residentFixedBytes: p?.residentFixedBytes ?? null,
        residentFixed: "en-tête, dictionnaire des numéros et sa table, offsets du CSR et de l'index (numéro, temps), rectangles de Hilbert, termes et offsets de l'index inversé ; dictionnaires des cellules et IMEI après la première lecture par id",
        peakResidentBytesSeen: Math.max(this.peakResident, store?.stats.peakResidentBytes ?? 0),
        plaintextInMemory: 'résident fixe ci-dessus + blocs du cache (budget dépassé seulement par les blocs épinglés d’une étape)',
        nodes: p?.meta.n ?? null,
        csrEntries: p?.g.nbr.length ?? null,
        traversal: 'algorithme commun seulement (pas de noyau en mode paginé)',
      },
    };
  }
}
