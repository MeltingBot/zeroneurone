// Fadettes and phones in one DataLake, as a plugin writes them: one hub per
// source (the device, its `support`: fadette or téléphone), people shared by the
// sources, every call or message between a hub and a person, with its source's
// `support`. What today's queries tell apart (fictitious numbers only).
import { describe, it, expect } from 'vitest';
import { IMPORTED_ELEMENTS } from '../../../db/importedData';
import type { NeuroneDBHandle } from '../../../db/neuronedbStorage';
import { writeRows, type LakeElementRow, type LakeLinkRow } from '../../dataLakeWrite';
import { parseQuery } from '../parser';
import { indexNeeds, keysByCase, translateImported } from './imported';
import { buildIndex, idsByIndexes, resolveGraphNodes, graphNodesOf, startsOf, replaceGraphNodes, refusedVias } from './importedRun';
import { planLinkQuery, runLinkQuery } from './importedLinks';

const SOURCES = new URL('../../../../packages/neuronedb/src', import.meta.url).href;
type Base = NeuroneDBHandle & { close(): void };

async function withBase(fn: (base: Base) => Promise<void>): Promise<void> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown, opts?: Record<string, unknown>): Promise<Base> } }, { MemoryDir: new () => unknown }];
  const base = await Engine.open(new MemoryDir(), { key: null, deltaMaxRows: 5000 });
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

const T0 = Date.UTC(2026, 2, 2, 9, 0);
const MIN = 60_000;
// Two fadettes (F1, F2), one phone (P); x1…x4 shared people
const HUBS: Array<[string, string]> = [['F1', 'fadette'], ['F2', 'fadette'], ['P', 'téléphone']];
const CALLS: Array<[string, string, string]> = [
  ['F1', 'x1', 'call'], ['F1', 'x2', 'call'],
  ['F2', 'x2', 'call'], ['F2', 'x3', 'call'],
  ['P', 'x1', 'message'], ['P', 'x3', 'call'], ['P', 'x4', 'message'],
];
const supportOf = new Map(HUBS);

async function fill(base: Base) {
  const elements: LakeElementRow[] = [
    ...HUBS.map(([id, support]) => ({ id, label: `Ligne ${id}`, kind: 'device', properties: { support } })),
    ...['x1', 'x2', 'x3', 'x4'].map((id) => ({ id, label: id, kind: 'identity', shared: true as const })),
  ];
  const links: LakeLinkRow[] = CALLS.map(([hub, peer, type], i) => ({
    id: `l${i}`, fromId: hub, toId: peer, at: T0 + i * MIN, type, properties: { support: supportOf.get(hub) },
  }));
  await writeRows(base, { elements: [elements], links: [links] }, { scope: 's' });
}

/** An element query on the mass, as ZN runs it (graph predicates first). */
async function elements(base: Base, text: string): Promise<string[]> {
  const q = ast(text);
  expect(refusedVias(q)).toEqual([]);
  const keys = keysByCase(['support']);
  for (const part of graphNodesOf(q).flatMap(startsOf)) for (const need of indexNeeds(translateImported(replaceGraphNodes(part), keys).expr)) await buildIndex(base, need);
  const run = await resolveGraphNodes(base, q, keys);
  const t = translateImported(run, keys);
  for (const need of indexNeeds(t.expr)) await buildIndex(base, need);
  return (await idsByIndexes(base, t.expr)).ids.sort();
}

async function links(base: Base, text: string): Promise<string[]> {
  const plan = planLinkQuery(ast(text));
  expect(plan).not.toBeNull();
  const r = await runLinkQuery(base as never, plan!);
  return r.docs.map((d) => d.id as string).sort();
}

describe('fadettes and phones in one DataLake', () => {
  it('link queries keep one kind of source by its support', async () => {
    await withBase(async (base) => {
      await fill(base);
      const day = 'date >= 2026-03-01 AND date < 2026-03-05';
      expect(await links(base, `type = "link" AND support = "fadette" AND ${day}`)).toEqual(['l0', 'l1', 'l2', 'l3']);
      expect(await links(base, `type = "link" AND support = "téléphone" AND ${day}`)).toEqual(['l4', 'l5', 'l6']);
    });
  });

  it('the people the fadettes reached: one hop from the fadette hubs', async () => {
    await withBase(async (base) => {
      await fill(base);
      await base.ensureCollection(IMPORTED_ELEMENTS);
      expect(await elements(base, 'WITHIN 1 HOPS OF (support = "fadette") AND NOT support = "fadette"')).toEqual(['x1', 'x2', 'x3']);
    });
  });

  it('the contacts two fadettes share, whatever the phone called', async () => {
    await withBase(async (base) => {
      await fill(base);
      expect(await elements(base, 'WITHIN 1 HOPS OF (label = "Ligne F1") AND WITHIN 1 HOPS OF (label = "Ligne F2")')).toEqual(['x2']);
    });
  });

  it('two hops from a fadette cross into the other sources (no VIA on support)', async () => {
    await withBase(async (base) => {
      await fill(base);
      // F1 → x1 → P (the phone) and F1 → x2 → F2: the walk follows every link
      expect(await elements(base, 'WITHIN 2 HOPS OF (label = "Ligne F1")')).toEqual(['F1', 'F2', 'P', 'x1', 'x2']);
      expect(refusedVias(ast('WITHIN 2 HOPS OF (label = "Ligne F1") VIA support = "fadette"'))).toHaveLength(1);
    });
  });
});
