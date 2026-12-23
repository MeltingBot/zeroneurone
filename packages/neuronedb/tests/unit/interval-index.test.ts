// Index d'intervalles sur expression (format 8) : début pris à défaut à un autre chemin, dates converties
// (texte ISO, nombre, { $date }), un intervalle par objet d'une liste (each).
// - inWindow, page par page, à travers vidages, compactions, réouverture et delta : les ids attendus
//   (calculés sur le modèle, sans l'index), y compris des intervalles très longs (gardés à part).
// - Conversions et repli sur des cas choisis à la main ; déclarations refusées.

import { describe, expect, it } from 'vitest';
import { createRng, randInt, type Rng } from '../../generator/rng';
import { Engine, type Doc } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const T0 = Date.UTC(2024, 0, 1);
const DAY = 86_400_000;
const pick = <T>(rng: Rng, xs: readonly T[]): T => xs[randInt(rng, xs.length)]!;

/** Une date sous une forme quelconque : ms, texte ISO, { $date }, ou rien d'utile. */
function dateValue(rng: Rng, ms: number): unknown {
  switch (randInt(rng, 5)) {
    case 0:
      return ms;
    case 1:
      return new Date(ms).toISOString();
    case 2:
      return { $date: new Date(ms).toISOString() };
    case 3:
      return pick(rng, [null, 'pas une date', '']);
    default:
      return new Date(ms).toISOString();
  }
}

/** Le même document, lu comme le moteur doit le lire : ms ou null. */
function msOf(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v !== '') {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  if (v !== null && typeof v === 'object' && typeof (v as { $date?: unknown }).$date === 'string') return Date.parse((v as { $date: string }).$date);
  return null;
}

function randomDoc(rng: Rng, id: string): Doc {
  const start = T0 + randInt(rng, 200) * DAY + randInt(rng, 24) * 3_600_000;
  const long = randInt(rng, 10) === 0; // de temps en temps une période de plusieurs années
  const end = start + (long ? (400 + randInt(rng, 2000)) * DAY : randInt(rng, 5) * DAY);
  const d: Doc = { id };
  if (randInt(rng, 3) > 0) d.date = dateValue(rng, start) as never;
  if (randInt(rng, 2) === 0) d.dateRange = { start: dateValue(rng, start), end: dateValue(rng, randInt(rng, 6) === 0 ? start - DAY : end) } as never;
  if (randInt(rng, 2) === 0) {
    d.events = Array.from({ length: randInt(rng, 4) }, () => {
      const s = T0 + randInt(rng, 200) * DAY;
      return randInt(rng, 6) === 0 ? 'pas un objet' : { date: dateValue(rng, s), ...(randInt(rng, 2) === 0 ? { dateEnd: dateValue(rng, s + randInt(rng, 30) * DAY) } : {}) };
    }) as never;
  }
  return d;
}

/**
 * Intervalles du modèle : `date`, à défaut (absente ou nulle, pas illisible) `dateRange.start`, fin
 * `dateRange.end` ; ou un par événement.
 */
function whenOf(d: Doc): [number, number][] {
  const start = d.date !== undefined && d.date !== null ? msOf(d.date) : msOf((d.dateRange as { start?: unknown } | undefined)?.start);
  if (start === null) return [];
  const end = msOf((d.dateRange as { end?: unknown } | undefined)?.end);
  return [[start, end !== null && end >= start ? end : start]];
}
function eventsOf(d: Doc): [number, number][] {
  const evs = Array.isArray(d.events) ? (d.events as unknown[]) : [];
  const out: [number, number][] = [];
  for (const ev of evs) {
    if (ev === null || typeof ev !== 'object') continue;
    const s = msOf((ev as { date?: unknown }).date);
    if (s === null) continue;
    const e = msOf((ev as { dateEnd?: unknown }).dateEnd);
    out.push([s, e !== null && e >= s ? e : s]);
  }
  return out;
}

async function all(db: Engine, name: string, w: [number, number], limit: number): Promise<string[]> {
  const out: string[] = [];
  for (let after: string | null = null; ; ) {
    const page: { docs: Doc[]; next: string | null } = await db.inWindow('c', name, w, { limit, after });
    for (const d of page.docs) out.push(d.id);
    if ((after = page.next) === null) return [...new Set(out)].sort();
  }
}

describe('index d’intervalles sur expression', () => {
  it('inWindow à travers vidages, compactions, réouverture et delta : les ids du modèle', async () => {
    const rng = createRng('interval', 'expr');
    const opts = { deltaMaxRows: 60, maxSegments: 3, cacheBytes: 1 << 20 };
    const dir = new MemoryDir();
    let db = await Engine.open(dir, opts);
    await db.ensureCollection('c');
    await db.ensureIntervalIndex('c', 'when', { start: 'date', fallback: ['dateRange.start'], end: 'dateRange.end', cast: ['instant'] });
    const model = new Map<string, Doc>();
    for (let round = 0; round < 8; round++) {
      if (round === 2) await db.ensureIntervalIndex('c', 'events', { start: 'date', end: 'dateEnd', each: 'events', cast: ['instant'] }); // sur des segments existants
      if (round === 5) {
        db.close();
        db = await Engine.open(dir, opts);
      }
      if (round === 6) await db.compact('c');
      const docs = Array.from({ length: 80 }, () => randomDoc(rng, `d${String(randInt(rng, 300)).padStart(3, '0')}`));
      const gone = Array.from({ length: 8 }, () => `d${String(randInt(rng, 300)).padStart(3, '0')}`);
      const late = Array.from({ length: 6 }, () => randomDoc(rng, `d${String(randInt(rng, 300)).padStart(3, '0')}`));
      await db.putMany('c', docs);
      await db.deleteMany('c', gone);
      await db.putMany('c', late); // reste dans le delta
      for (const d of docs) model.set(d.id, d);
      for (const id of gone) model.delete(id);
      for (const d of late) model.set(d.id, d);
      for (let k = 0; k < 30; k++) {
        const a = T0 + (randInt(rng, 260) - 30) * DAY;
        const w: [number, number] = randInt(rng, 8) === 0 ? [-Infinity, Infinity] : [a, a + randInt(rng, 40) * DAY];
        const hit = (ivs: [number, number][]) => ivs.some(([s, e]) => s <= w[1] && e >= w[0]);
        const wantWhen = [...model.values()].filter((d) => hit(whenOf(d))).map((d) => d.id).sort();
        expect(await all(db, 'when', w, 1 + randInt(rng, 40)), `when ${w}`).toEqual(wantWhen);
        if (round >= 2) {
          const wantEvents = [...model.values()].filter((d) => hit(eventsOf(d))).map((d) => d.id).sort();
          expect(await all(db, 'events', w, 1 + randInt(rng, 40)), `events ${w}`).toEqual(wantEvents);
        }
      }
    }
    expect(db.stats().collections.c!.segments).toBeGreaterThan(1);
    db.close();
  });

  it('conversions, repli, fin antérieure, objets de liste ; déclarations refusées', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('c');
    await db.ensureIntervalIndex('c', 'when', { start: 'date', fallback: ['dateRange.start'], end: 'dateRange.end', cast: ['instant'] });
    await db.ensureIntervalIndex('c', 'events', { start: 'date', end: 'dateEnd', each: 'events', cast: ['instant'] });
    const iso = (d: number) => new Date(T0 + d * DAY).toISOString();
    await db.putMany('c', [
      { id: 'a', date: iso(10) }, // un instant, en texte
      { id: 'b', date: null, dateRange: { start: { $date: iso(20) }, end: iso(25) } }, // repli, { $date }
      { id: 'c', date: iso(30), dateRange: { start: iso(0), end: iso(29) } }, // fin antérieure au début : un instant
      { id: 'd', events: [{ date: iso(40) }, { date: iso(50), dateEnd: iso(55) }, 'x'] },
      { id: 'e', date: 'pas une date' },
      { id: 'f', events: [{ date: iso(90) }, { date: iso(60) }] }, // dans le désordre, encore dans le delta
    ] as never);
    const ids = async (name: string, a: number, b: number) => (await db.inWindow('c', name, [T0 + a * DAY, T0 + b * DAY])).docs.map((d) => d.id).sort();
    expect(await ids('when', 9, 11)).toEqual(['a']);
    expect(await ids('when', 22, 23)).toEqual(['b']);
    expect(await ids('when', 29.5, 30.5)).toEqual(['c']);
    expect(await ids('when', 26, 29)).toEqual([]);
    expect(await ids('events', 52, 53)).toEqual(['d']);
    expect(await ids('events', 41, 49)).toEqual([]);
    expect(await ids('events', 59, 61)).toEqual(['f']);
    await expect(db.ensureIntervalIndex('c', 'x', { start: 'date', cast: ['inconnue' as never] })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureIntervalIndex('c', 'y', { start: 'date', each: '' })).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });
});
