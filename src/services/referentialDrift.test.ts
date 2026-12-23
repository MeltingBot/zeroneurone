// A copy of a referential's row compared with its row (docs/datalake-commun-v1.md §7): none differs
// right after either way of copying, each field a copy takes is found when it differs, and a
// realignment gives the copy its row's values. Rows read from a real engine for the copy by
// promotion (NeuroneDB checkout next to this copy, test only).
import { describe, it, expect } from 'vitest';
import { driftOf, needsCheck, realignUpdate } from './referentialDrift';
import { corrected, propertyField, type Doc } from './dataLakeEdit';
import { addRowsToGraph, rowOf, type RowsStore } from './dataLakeRows';
import { promoteImported, type PromotionStore } from './importedPromotion';
import { IMPORTED_ELEMENTS, IMPORTED_TEXT } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import type { Element } from '../types';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;
const REF = { kind: 'referential', id: 'r1' } as const;

/** Rows of every shape a copy reads: label, tag, place, source, notes, a number, a date, a list. */
const ROWS: Doc[] = [
  {
    id: 'a', label: 'Alpha', kind: 'societe', geo: { lat: 48.85, lng: 2.35 }, source: 'Kbis', notes: 'vue',
    properties: { ville: 'Paris', effectif: 12, creee: '2001-02-03T00:00:00.000Z', associes: ['x', 'y'], vide: null },
  },
  { id: 'b', label: '', properties: {} },
  { id: 'c', label: 'Gamma' },
];

const asElement = (el: Partial<Element>): Element => ({ tags: [], properties: [], source: '', notes: '', geo: null, label: '', ...el }) as Element;

async function base(): Promise<NeuroneDBHandle & { close(): void }> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown): Promise<NeuroneDBHandle & { close(): void }> } }, { MemoryDir: new () => unknown }];
  const b = await Engine.open(new MemoryDir());
  await b.ensureCollection(IMPORTED_ELEMENTS);
  await b.ensureTextIndex(IMPORTED_ELEMENTS, IMPORTED_TEXT, ['label']);
  await b.putMany(IMPORTED_ELEMENTS, ROWS);
  return b;
}

describe('a referential copy against its row', () => {
  it('finds nothing right after a copy from a list of rows', () => {
    const store: RowsStore = { elements: [], currentDossier: { id: 'd1' }, pasteElements: (els) => { store.elements = [...store.elements, ...els]; } };
    const made = addRowsToGraph(store, REF, ROWS.map(rowOf), { x: 0, y: 0 });
    expect(made).toHaveLength(3);
    made.forEach((el, i) => expect(driftOf(el, ROWS[i]!)).toEqual([]));
  });

  it('finds nothing right after a copy by promotion', async () => {
    const b = await base();
    const elements: Element[] = [];
    const store: PromotionStore = {
      elements,
      links: [],
      createElement: async (label, position, options) => {
        const el = asElement({ id: `e${elements.length}`, label, position, ...options });
        elements.push(el);
        return el;
      },
      createLinks: () => [],
      updateLink: async () => {},
    };
    await promoteImported(store, REF, b, { id: 'a', label: 'Alpha', kind: 'societe' }, [
      { id: 'b', label: '', count: 0, out: { count: 0, first: null, last: null }, in: { count: 0, first: null, last: null }, first: null, last: null },
    ], { x: 0, y: 0 });
    expect(elements).toHaveLength(2);
    expect(driftOf(elements[0]!, ROWS[0]!)).toEqual([]);
    expect(driftOf(elements[1]!, ROWS[1]!)).toEqual([]);
    b.close();
  });

  it('finds each field a correction changed, with the dossier it came from, and realigns the copy on it', () => {
    const store: RowsStore = { elements: [], currentDossier: { id: 'd1' }, pasteElements: (els) => { store.elements = [...store.elements, ...els]; } };
    const [el] = addRowsToGraph(store, REF, [rowOf(ROWS[0]!)], { x: 0, y: 0 });
    const copy = { ...el!, tags: ['societe', 'suivie'], properties: [...el!.properties, { key: 'note', value: 'à moi', type: 'text' as const }] };
    const changes = new Map<string, unknown>([
      ['label', 'Alpha SA'],
      ['kind', 'groupe'],
      ['geo', { lat: 45.76, lng: 4.83 }],
      ['notes', undefined],
      [propertyField('ville'), 'Lyon'],
      [propertyField('effectif'), undefined],
    ]);
    const row = corrected(ROWS[0]!, changes, 10, 'dossier-A', 20);
    const drift = driftOf(copy, row);
    expect(drift.map((d) => [d.field, d.copy, d.row, d.dossierId])).toEqual([
      ['label', 'Alpha', 'Alpha SA', 'dossier-A'],
      ['kind', 'societe', 'groupe', 'dossier-A'],
      ['geo', '48.85, 2.35', '45.76, 4.83', 'dossier-A'],
      ['notes', 'vue', '', 'dossier-A'],
      ['properties.ville', 'Paris', 'Lyon', 'dossier-A'],
      ['properties.effectif', '12', '', 'dossier-A'],
    ]);
    const u = realignUpdate(copy, row)!;
    const after = { ...copy, ...u.after } as Element;
    expect(after.label).toBe('Alpha SA');
    // The tag the correction replaced goes, the user's own stays
    expect(after.tags).toEqual(['suivie', 'groupe']);
    expect(after.geo).toEqual({ type: 'point', lat: 45.76, lng: 4.83 });
    expect(after.notes).toBe('');
    expect(after.properties.find((p) => p.key === 'ville')?.value).toBe('Lyon');
    expect(after.properties.some((p) => p.key === 'effectif')).toBe(false);
    // A property of the copy's own, not of the row, is not compared nor touched
    expect(after.properties.find((p) => p.key === 'note')?.value).toBe('à moi');
    expect(driftOf(after, row)).toEqual([]);
    expect(u.before.label).toBe('Alpha');
    expect(realignUpdate(after, row)).toBeNull();
  });

  it('finds a copy changed by hand in the graph, its row untouched', () => {
    const store: RowsStore = { elements: [], currentDossier: { id: 'd1' }, pasteElements: (els) => { store.elements = [...store.elements, ...els]; } };
    const [el] = addRowsToGraph(store, REF, [rowOf(ROWS[0]!)], { x: 0, y: 0 });
    const copy = { ...el!, source: '', geo: null, properties: el!.properties.map((p) => (p.key === 'creee' ? { ...p, value: '2001-02-03T00:00:00.000Z' } : p)) };
    // A date read back as text is the same instant
    expect(driftOf(copy, ROWS[0]!).map((d) => [d.field, d.copy, d.row, d.dossierId])).toEqual([
      ['geo', '', '48.85, 2.35', undefined],
      ['source', '', 'Kbis', undefined],
    ]);
  });

  it('a day alone in a row ("1987-11-19") is a date in its copy, the same day at local midnight: no drift, whatever the zone', () => {
    const row: Doc = { id: 'n', label: 'N', properties: { naissance: '1987-11-19' } };
    const store: RowsStore = { elements: [], currentDossier: { id: 'd1' }, pasteElements: (els) => { store.elements = [...store.elements, ...els]; } };
    const [el] = addRowsToGraph(store, REF, [rowOf(row)], { x: 0, y: 0 });
    const p = el!.properties.find((x) => x.key === 'naissance')!;
    expect(p.type).toBe('date');
    expect((p.value as Date).getDate()).toBe(19);
    expect((p.value as Date).getMonth()).toBe(10);
    expect(driftOf(el!, row)).toEqual([]);
    // An older copy kept it as text: still no drift
    const text = { ...el!, properties: el!.properties.map((x) => ({ ...x, value: '1987-11-19', type: 'text' as const })) };
    expect(driftOf(text, row)).toEqual([]);
    // Another day is found
    expect(driftOf(el!, { ...row, properties: { naissance: '1987-11-20' } }).map((d) => d.field)).toEqual([propertyField('naissance')]);
  });

  it('never compares nor touches the properties naming a copy\'s origin, even when the row has them', () => {
    const store: RowsStore = { elements: [], currentDossier: { id: 'd1' }, pasteElements: (els) => { store.elements = [...store.elements, ...els]; } };
    const doc: Doc = { id: 'd', label: 'Delta', properties: { DataLake: 'ailleurs', DataLakeRef: 'r9', ville: 'Lille' } };
    const [el] = addRowsToGraph(store, REF, [rowOf(doc)], { x: 0, y: 0 });
    expect(driftOf(el!, doc)).toEqual([]);
    const changed = { ...doc, properties: { ...(doc.properties as object), ville: 'Lyon' } };
    expect(driftOf(el!, changed).map((d) => d.field)).toEqual(['properties.ville']);
    const after = { ...el!, ...realignUpdate(el!, changed)!.after } as Element;
    expect(after.properties.filter((p) => p.key === 'DataLake' || p.key === 'DataLakeRef').map((p) => p.value)).toEqual(['d', 'r1']);
  });

  it('checks a copy never aligned, or whose row was written since; a row without rev only in the first case', () => {
    expect(needsCheck(0, null)).toBe(true);
    expect(needsCheck(0, 5)).toBe(true);
    expect(needsCheck(10, 11)).toBe(true);
    expect(needsCheck(10, 10)).toBe(false);
    expect(needsCheck(10, 9)).toBe(false);
    expect(needsCheck(10, null)).toBe(false);
  });
});
