import { describe, it, expect } from 'vitest';
import type { NeuroneDBHandle } from '../../../db/neuronedbStorage';
import { writeRows, type LakeElementRow, type LakeLinkRow, type RowsBase } from '../../dataLakeWrite';
import { parseQuery } from '../parser';
import { SCAN_MATCHES, isLinkQuery, planLinkQuery, runLinkQuery } from './importedLinks';

const SOURCES = new URL('../../../../packages/neuronedb/src', import.meta.url).href;
type TestBase = RowsBase & Pick<NeuroneDBHandle, 'inBox' | 'search' | 'scan' | 'edgesAmong' | 'neighbors' | 'gridCount'> & { close(): void };

async function withBase(fn: (base: TestBase) => Promise<void>): Promise<void> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown, opts?: Record<string, unknown>): Promise<never> } }, { MemoryDir: new () => unknown }];
  const base: TestBase = await Engine.open(new MemoryDir(), { key: null, deltaMaxRows: 5000 });
  try {
    await fn(base);
  } finally {
    base.close();
  }
}

const ast = (text: string) => {
  const r = parseQuery(text);
  if (r.error) throw new Error(r.error.message);
  return r.ast;
};

const T0 = Date.UTC(2024, 2, 12, 10, 0);
const MIN = 60_000;
// Paris, and Lyon (far from it)
const PARIS = { lat: 48.8566, lng: 2.3522 };
const LYON = { lat: 45.764, lng: 4.8357 };

/** Two phones; A at Paris at T0, at Lyon an hour later; B never at Paris. */
async function fill(base: TestBase) {
  const elements: LakeElementRow[] = [
    { id: 'A', label: 'Téléphone A', kind: 'device' },
    { id: 'B', label: 'Téléphone B', kind: 'device' },
    { id: 'p', label: 'Correspondant', kind: 'personne' },
    { id: 'fixA1', label: 'GPS', canvas: false, geo: PARIS, t: T0, of: 'A' },
    { id: 'fixA2', label: 'GPS', canvas: false, geo: LYON, t: T0 + 60 * MIN, of: 'A' },
    { id: 'fixB', label: 'GPS', canvas: false, geo: LYON, t: T0, of: 'B' },
  ];
  const links: LakeLinkRow[] = [
    // A, 5 min after its fix in Paris: near Paris (by the track)
    { id: 'm1', fromId: 'A', toId: 'p', at: T0 + 5 * MIN, type: 'message' },
    // A, 30 min after: past the default margin
    { id: 'm2', fromId: 'A', toId: 'p', at: T0 + 30 * MIN, type: 'message' },
    // B, at the same time as A's fix in Paris: another device, not near
    { id: 'm3', fromId: 'B', toId: 'p', at: T0 + 5 * MIN, type: 'message' },
    // A, with its own place in Lyon, at the time of its fix in Paris: its own place decides
    { id: 'm4', fromId: 'A', toId: 'p', at: T0 + 2 * MIN, type: 'message', geo: LYON },
    // A call of A near Paris by the track, received
    { id: 'c1', fromId: 'p', toId: 'A', at: T0 + 1 * MIN, type: 'call' },
    // B, with its own place in Paris, the next day
    { id: 'm5', fromId: 'B', toId: 'p', at: T0 + 1440 * MIN, type: 'message', geo: PARIS },
  ];
  await writeRows(base, { elements: [elements], links: [links] }, { scope: 's' });
}

const run = async (base: TestBase, text: string) => {
  const plan = planLinkQuery(ast(text));
  if (!plan) return null;
  const r = await runLinkQuery(base, plan);
  return r.over ? 'over' : r.docs.map((d) => d.id);
};

describe('link queries on the DataLake', () => {
  it('asks for links with type = "link", alone or in an AND', () => {
    expect(isLinkQuery(ast('type = "link"'))).toBe(true);
    expect(isLinkQuery(ast('type = "link" AND label = "message"'))).toBe(true);
    expect(isLinkQuery(ast('label = "message"'))).toBe(false);
  });

  it('from an end named (Who): its links, read from it', async () => {
    await withBase(async (base) => {
      await fill(base);
      expect(planLinkQuery(ast('type = "link" AND from.label = "Téléphone A"'))!.ends).toEqual(['Téléphone A']);
      expect(await run(base, 'type = "link" AND from.label = "Téléphone A"')).toEqual(['m4', 'm1', 'm2']);
      expect(await run(base, 'type = "link" AND (from.label = "Téléphone A" OR to.label = "Téléphone A")')).toEqual(['c1', 'm4', 'm1', 'm2']);
    });
  });

  it('with neither a place, an end nor a period: the links read page by page', async () => {
    await withBase(async (base) => {
      await fill(base);
      const plan = planLinkQuery(ast('type = "link" AND label = "message"'))!;
      expect(plan).toMatchObject({ span: null, near: null, ends: null });
      const r = await runLinkQuery(base as never, plan);
      expect(r.partial).toBe(false);
      expect(r.docs.map((d) => d.id)).toEqual(['m4', 'm1', 'm3', 'm2', 'm5']);
    });
  });

  it('NEAR: its own place when it has one, else a position of its device within the margin', async () => {
    await withBase(async (base) => {
      await fill(base);
      const near = `geo NEAR ${PARIS.lat},${PARIS.lng} 500m`;
      expect(await run(base, `type = "link" AND ${near}`)).toEqual(['c1', 'm1', 'm5']);
      expect(await run(base, `type = "link" AND ${near} 45min`)).toEqual(['c1', 'm1', 'm2', 'm5']);
    });
  });

  it('with the other conditions as ZN reads a link: its type as label, its ends, its date', async () => {
    await withBase(async (base) => {
      await fill(base);
      const near = `geo NEAR ${PARIS.lat},${PARIS.lng} 500m`;
      expect(await run(base, `type = "link" AND label = "message" AND from.tag = "device" AND ${near}`)).toEqual(['m1', 'm5']);
      expect(await run(base, `type = "link" AND ${near} AND date < 2024-03-13`)).toEqual(['c1', 'm1']);
    });
  });

  it('label: the link\'s label or its type, as a writer may give both', async () => {
    await withBase(async (base) => {
      await writeRows(base, {
        elements: [[{ id: 'A', label: 'A', kind: 'device' }, { id: 'p', label: 'p' }]],
        links: [[
          { id: 'n1', fromId: 'A', toId: 'p', at: T0, type: 'message', label: 'Bonjour' },
          { id: 'n2', fromId: 'A', toId: 'p', at: T0, type: 'call', label: 'Appel 2 min' },
        ]],
      }, { scope: 's' });
      expect(await run(base, 'type = "link" AND label = "message" AND date >= 2024-03-12')).toEqual(['n1']);
      expect(await run(base, 'type = "link" AND label = "Bonjour" AND date >= 2024-03-12')).toEqual(['n1']);
      expect(await run(base, 'type = "link" AND label != "message" AND date >= 2024-03-12')).toEqual(['n2']);
    });
  });

  it('reads nothing in a DataLake without links', async () => {
    await withBase(async (base) => {
      await writeRows(base, { elements: [[{ id: 'A', label: 'A' }]] }, { scope: 's' });
      expect(await run(base, 'type = "link" AND date >= 2024-03-12')).toEqual([]);
    });
  });

  it('INSIDE a zone, as NEAR: its own place, else a position of its device within the margin', async () => {
    await withBase(async (base) => {
      await fill(base);
      // A square around Paris
      const zone = 'geo INSIDE (48.85 2.35, 48.86 2.35, 48.86 2.36, 48.85 2.36)';
      expect(await run(base, `type = "link" AND ${zone}`)).toEqual(['c1', 'm1', 'm5']);
      expect(await run(base, `type = "link" AND ${zone} 45min`)).toEqual(['c1', 'm1', 'm2', 'm5']);
    });
  });

  it('with neither a place, an end nor a period, past the limit: the latest links, the answer partial', async () => {
    await withBase(async (base) => {
      const n = SCAN_MATCHES + 50;
      await writeRows(base, {
        elements: [[{ id: 'A', label: 'A', kind: 'device' }, { id: 'p', label: 'p' }]],
        links: [Array.from({ length: n }, (_, i) => ({ id: `x${String(i).padStart(5, '0')}`, fromId: 'A', toId: 'p', at: T0 + i * MIN, type: 'message' }))],
      }, { scope: 's' });
      const r = await runLinkQuery(base as never, planLinkQuery(ast('type = "link" AND label = "message"'))!);
      expect(r.partial).toBe(true);
      expect(r.docs).toHaveLength(SCAN_MATCHES);
      // The oldest 50 left out, the latest kept, by date
      expect(r.docs[0]!.at).toBe(T0 + 50 * MIN);
      expect(r.docs[r.docs.length - 1]!.at).toBe(T0 + (n - 1) * MIN);
    });
  }, 60_000);

  it('a period alone: the links dated in it', async () => {
    await withBase(async (base) => {
      await fill(base);
      expect(await run(base, 'type = "link" AND date >= 2024-03-13')).toEqual(['m5']);
      // Between quotes: the same date
      expect(await run(base, 'type = "link" AND date >= "2024-03-13"')).toEqual(['m5']);
    });
  });
});
