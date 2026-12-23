import { describe, it, expect, beforeEach } from 'vitest';
import type { DossierId, Element, Link } from '../types';
import type { Rows, StorageAdapter } from './storage';

/**
 * What every storage must do, whatever engine holds the rows. Run against
 * each implementation (dexieStorage.test.ts, neuronedbStorage.test.ts).
 */

export function element(id: string, dossierId = 'd1', extra: Partial<Element> = {}): Element {
  return {
    id, dossierId, label: `Élément ${id}`, notes: '', tags: [], properties: [],
    confidence: null, source: '', date: null, dateRange: null, position: { x: 0, y: 0 }, isPositionLocked: false,
    geo: null, events: [], assetIds: [], parentGroupId: null, isGroup: false, isAnnotation: false, childIds: [],
    visual: { color: '#fff', borderColor: '#000', shape: 'rectangle', size: 'medium', icon: null, image: null },
    createdAt: new Date(0), updatedAt: new Date(0),
    ...extra,
  } as Element;
}

export function link(id: string, fromId: string, toId: string, dossierId = 'd1'): Link {
  return {
    id, dossierId, fromId, toId, sourceHandle: null, targetHandle: null, label: '', notes: '', tags: [],
    properties: [], directed: false, direction: 'none', confidence: null, source: '', date: null, dateRange: null,
    visual: { color: '#000', style: 'solid', thickness: 1 }, curveOffset: { x: 0, y: 0 },
    createdAt: new Date(0), updatedAt: new Date(0),
  } as Link;
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();

/** A row of the other dossier tables: what the contract reads back of it. */
interface Row { id: string; dossierId: DossierId; name: string; createdAt: Date; updatedAt: Date; order: number }

function row(id: string, dossierId: string, at = new Date(0)): Row {
  return { id, dossierId: dossierId as DossierId, name: `Ligne ${id}`, createdAt: at, updatedAt: at, order: 0 };
}

export function storageContract(name: string, make: () => Promise<StorageAdapter>): void {
  describe(`StorageAdapter contract: ${name}`, () => {
    let store: StorageAdapter;
    const d1 = 'd1' as DossierId;
    const d2 = 'd2' as DossierId;
    const one = () => store.dossier(d1);

    beforeEach(async () => {
      store = await make();
      await store.clear();
      await store.insertByDossier({
        elements: [element('a'), element('b'), element('c', 'd1', { parentGroupId: 'g' }), element('z', 'd2')],
        links: [link('ab', 'a', 'b'), link('bc', 'b', 'c'), link('zz', 'z', 'y', 'd2')],
      });
    });

    it('reads by id, all, ids, by group and counts, within the dossier only', async () => {
      expect((await one().elements.get('a'))?.label).toBe('Élément a');
      expect(await one().elements.get('none')).toBeUndefined();
      expect(await one().elements.get('z')).toBeUndefined(); // row of another dossier
      expect((await one().elements.getMany(['b', 'none', 'a', 'z'])).map((e) => e?.id)).toEqual(['b', undefined, 'a', undefined]);
      expect(ids(await one().elements.all())).toEqual(['a', 'b', 'c']);
      expect((await store.dossier(d2).elements.ids()).sort()).toEqual(['z']);
      expect(ids(await one().elements.byParentGroup('g'))).toEqual(['c']);
      expect(await one().elements.count()).toBe(3);
      expect(await one().links.count()).toBe(2);
      expect(await store.totals()).toMatchObject({ elements: 4, links: 3, views: 0 });
    });

    it('finds the links touching a set of elements, each once, in the dossier', async () => {
      expect(ids(await one().links.touching(['b']))).toEqual(['ab', 'bc']);
      expect(ids(await one().links.touching(['a', 'b']))).toEqual(['ab', 'bc']);
      expect(ids(await one().links.touching(['y']))).toEqual([]);
      expect(ids(await store.dossier(d2).links.touching(['y']))).toEqual(['zz']);
      expect(await one().links.touching([])).toEqual([]);
    });

    it('put replaces, patch merges shallowly and skips missing ids, a row of another dossier is refused', async () => {
      await one().elements.put([element('a', 'd1', { label: 'Nouveau' }), element('n')]);
      expect((await one().elements.get('a'))?.label).toBe('Nouveau');
      expect(await one().elements.count()).toBe(4);
      await one().elements.patch([
        { id: 'b', changes: { position: { x: 5, y: 6 }, tags: ['t'] } },
        { id: 'gone', changes: { label: 'x' } },
      ]);
      const b = await one().elements.get('b');
      expect(b?.position).toEqual({ x: 5, y: 6 });
      expect(b?.tags).toEqual(['t']);
      expect(b?.label).toBe('Élément b');
      expect(await one().elements.get('gone')).toBeUndefined();
      await expect(one().elements.put([element('x', 'd2')])).rejects.toThrow();
      await expect(one().write({ links: { insert: [link('xx', 'a', 'b', 'd2')] } })).rejects.toThrow();
    });

    it('deletes by id, write removes touching links, clear and deleteDossier keep the other dossier', async () => {
      await one().write({ links: { deleteTouching: ['b'] }, elements: { delete: ['b'] } });
      expect(ids(await one().elements.all())).toEqual(['a', 'c']);
      expect(await one().links.count()).toBe(0);
      await one().elements.delete(['a', 'none']);
      expect(ids(await one().elements.all())).toEqual(['c']);
      await store.dossier(d2).clear();
      expect(await store.dossier(d2).elements.count()).toBe(0);
      expect(await one().elements.count()).toBe(1);
      await store.insertByDossier({ elements: [element('z2', 'd2')] });
      await store.deleteDossier(d1);
      await one().erase();
      expect(await store.totals()).toMatchObject({ elements: 1, links: 0 });
    });

    it('insert refuses an id already there, in this dossier or another, and never replaces the row', async () => {
      await expect(one().elements.insert([element('a', 'd1', { label: 'Écrasé' })])).rejects.toThrow();
      expect((await one().elements.get('a'))?.label).toBe('Élément a');
      // The row `z` of the other dossier stays its own (refused where ids are shared by the dossiers,
      // written apart with one base per dossier)
      await one().elements.insert([element('z', 'd1', { label: 'Autre' })]).catch(() => undefined);
      expect((await store.dossier(d2).elements.get('z'))?.label).toBe('Élément z');
      // A put of a row there, beside an insert, is not refused
      await one().write({ elements: { put: [element('c', 'd1', { label: 'Remis' })], insert: [element('n0')] } });
      expect((await one().elements.get('c'))?.label).toBe('Remis');
      expect(await one().elements.get('n0')).toBeDefined();
      // One write: refused whole, nothing written
      await expect(one().write({ elements: { insert: [element('n1'), element('b', 'd1', { label: 'Écrasé' })] } })).rejects.toThrow();
      expect(await one().elements.get('n1')).toBeUndefined();
      expect((await one().elements.get('b'))?.label).toBe('Élément b');
      await expect(store.insertByDossier({ links: [link('ab', 'a', 'b')] })).rejects.toThrow();
      // An id deleted by the same write is free again
      await one().write({ elements: { delete: ['a'], insert: [element('a', 'd1', { label: 'Neuf' })] } });
      expect((await one().elements.get('a'))?.label).toBe('Neuf');
    });

    it('write applies deletions before writes', async () => {
      await one().write({ elements: { delete: ['a'], put: [element('a', 'd1', { label: 'Remis' })] } });
      expect((await one().elements.get('a'))?.label).toBe('Remis');
    });

    it('insertByDossier writes each dossier apart; inserts reach listeners until they stop', async () => {
      const seen: [string, number][] = [];
      const stop = store.onInsert((table, rows) => seen.push([table, rows]));
      await store.insertByDossier({ elements: [element('i1'), element('i2'), element('j1', 'd3')], links: [link('l1', 'i1', 'i2')] });
      await one().elements.put([element('p1')]); // not an insert
      stop();
      await one().elements.insert([element('i3')]);
      expect(seen.sort()).toEqual([['elements', 1], ['elements', 2], ['links', 1]]);
      expect(await store.dossier('d3' as DossierId).elements.count()).toBe(1);
    });

    it('keeps nested values and dates readable', async () => {
      const when = new Date('2024-03-01T10:00:00Z');
      await one().elements.put([element('d', 'd1', { date: when, events: [{ id: 'e', date: when, label: 'x' }] as Element['events'] })]);
      const back = await one().elements.get('d');
      expect(new Date(back!.date!).getTime()).toBe(when.getTime());
      expect(new Date(back!.events[0].date).getTime()).toBe(when.getTime());
    });

    it('keeps the Date values of properties as Dates, texts as texts, through a patch', async () => {
      const when = new Date('2024-03-01T10:00:00Z');
      const properties = [{ key: 'Vu', value: when, type: 'date' as const }, { key: 'Texte', value: '2024-03-01T00:00:00Z', type: 'text' as const }];
      const events = [{ id: 'e', date: when, label: 'x', properties }] as Element['events'];
      await one().elements.put([element('d', 'd1', { properties, events })]);
      await one().elements.patch([{ id: 'd', changes: { label: 'autre' } }]);
      const back = (await one().elements.get('d'))!;
      for (const props of [back.properties, back.events[0].properties!]) {
        expect(props[0]!.value).toBeInstanceOf(Date);
        expect((props[0]!.value as Date).getTime()).toBe(when.getTime());
        expect(props[1]).toEqual(properties[1]);
      }
    });

    it('accepts a link from an element to itself (graph imports carry them)', async () => {
      await one().write({ links: { insert: [link('aa', 'a', 'a')] } });
      expect(ids(await one().links.touching(['a']))).toEqual(['aa', 'ab']);
    });

    it('a link without both ends does not stop the other writes', async () => {
      const loose = { ...link('loose', 'a', 'b'), toId: '' } as Link;
      await one().write({ elements: { insert: [element('w')] }, links: { insert: [loose, link('aw', 'a', 'w')] } });
      expect(await one().elements.get('w')).toBeDefined();
      expect(await one().links.get('aw')).toBeDefined();
      await one().links.put([link('ab', 'a', 'b'), loose]);
      expect((await one().links.get('ab'))?.fromId).toBe('a');
    });

    it('queries: neighbors, shortest path and text search, within the dossier', async () => {
      const q = store.queries(d1);
      // a — b — c in d1 (links ab, bc); z — y in d2
      expect((await q.neighbors('a')).sort()).toEqual(['b']);
      expect((await q.neighbors('a', { depth: 2 })).sort()).toEqual(['b', 'c']);
      expect(await q.path('a', 'c')).toEqual(['a', 'b', 'c']);
      expect(await q.path('a', 'z')).toBeNull();
      await one().elements.put([element('s', 'd1', { label: 'Émilie Dupont', notes: 'garage de Marseille' })]);
      await store.insertByDossier({ elements: [element('t', 'd2', { label: 'Émilie Durand' })] });
      expect(ids(await q.search('emilie dup'))).toEqual(['s']);
      expect(ids(await q.search('marseil'))).toEqual(['s']);
      expect(ids(await store.queries(d2).search('émilie'))).toEqual(['t']);
      expect(await q.search('')).toEqual([]);
    });

    it('clear empties every dossier', async () => {
      await store.insertByDossier({ views: [row('v', 'd2')] as never });
      await store.clear();
      expect(Object.values(await store.totals()).every((n) => n === 0)).toBe(true);
    });

    for (const table of ['views', 'reports', 'canvasTabs', 'savedQueries', 'comments'] as const) {
      it(`${table}: rows of the dossier only, dates readable, written with the others, cleared with the dossier`, async () => {
        const when = new Date('2025-06-01T08:30:00Z');
        const t = () => one()[table] as unknown as Rows<Row>;
        await store.insertByDossier({ [table]: [row('r1', 'd1', when), row('r2', 'd1', when), row('r9', 'd2', when)] } as never);
        expect(ids(await t().all())).toEqual(['r1', 'r2']);
        expect(await t().get('r9')).toBeUndefined();
        expect(await t().count()).toBe(2);
        const back = await t().get('r1');
        expect(new Date(back!.createdAt).getTime()).toBe(when.getTime());
        await t().patch([{ id: 'r1', changes: { name: 'Renommé' } }]);
        expect((await t().get('r1'))?.name).toBe('Renommé');
        // One write across tables: a deletion here and an element there, together
        await one().write({ [table]: { delete: ['r2'] }, elements: { insert: [element('e-with')] } } as never);
        expect((await t().ids()).sort()).toEqual(['r1']);
        expect(await one().elements.get('e-with')).toBeDefined();
        await one().clear();
        expect(await t().count()).toBe(0);
        expect(await store.dossier(d2)[table].count()).toBe(1);
      });
    }
  });
}
