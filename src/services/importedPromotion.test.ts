// Promotion of imported rows into the working graph: the origin and the chosen
// correspondents copied once each, each imported link copied on its own;
// a second promotion reuses the copies. Contacts read from a real engine
// (NeuroneDB checkout next to this copy, test only).
import { DOSSIER_LAKE } from '../utils/dataLakeTarget';
import { describe, it, expect } from 'vitest';
import { groupLinkFields, linkDateText, copyImportedLinks, linkDocOf, importedContacts, toProperties, importedNear, importedHistogram, importedDetails, importedIdOf, importedLinksBetween, promoteImported, ringPositions, searchImported, searchImportedLinks, labelWidth, linkGroupId, LINK_COUNT_PROPERTY, LINK_NOTE_LINES, type PromotionStore } from './importedPromotion';
import { IMPORTED_EDGES, IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_TEXT } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import type { Element, Link } from '../types';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;

async function base(): Promise<NeuroneDBHandle & { close(): void }> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown): Promise<NeuroneDBHandle & { close(): void }> } }, { MemoryDir: new () => unknown }];
  const b = await Engine.open(new MemoryDir());
  await b.ensureCollection(IMPORTED_ELEMENTS);
  await b.ensureTextIndex(IMPORTED_ELEMENTS, IMPORTED_TEXT, ['label']);
  await b.putMany(IMPORTED_ELEMENTS, ['+33611', '+33622', '+33633', '+44700'].map((n) => ({ id: n, label: n, kind: 'msisdn', position: { x: 0, y: 0 } })));
  const ln = await b.bulkLoad(IMPORTED_LINKS, { edges: IMPORTED_EDGES });
  // +33611 calls +33622 three times (out of order), +33633 once, undated;
  // +33622 and +33633 call each other twice (a triangle)
  await ln.add([
    { id: 'c1', fromId: '+33611', toId: '+33622', at: Date.UTC(2024, 0, 3), atDay: true },
    { id: 'c2', fromId: '+33622', toId: '+33611', at: Date.UTC(2024, 0, 1), atDay: true },
    { id: 'c3', fromId: '+33611', toId: '+33622', at: Date.UTC(2024, 0, 2), atDay: true },
    { id: 'c4', fromId: '+33611', toId: '+33633' },
    { id: 'c5', fromId: '+33622', toId: '+33633', at: Date.UTC(2024, 2, 1), atDay: true },
    { id: 'c6', fromId: '+33633', toId: '+33622', at: Date.UTC(2024, 2, 5), atDay: true },
  ]);
  await ln.commit();
  return b;
}

/** The dossier store's two creation actions, recorded in memory. */
function memoryStore(): PromotionStore {
  const store: PromotionStore = {
    elements: [],
    links: [],
    createElement: async (label, position, options) => {
      const el = { id: `e${store.elements.length}`, label, position, properties: [], ...options } as unknown as Element;
      store.elements = [...store.elements, el];
      return el;
    },
    updateLink: async (id, changes) => {
      store.links = store.links.map((l) => (l.id === id ? ({ ...l, ...changes } as Link) : l));
    },
    createLinks: (specs) => {
      const made = specs.map((s, i) => ({ id: `l${store.links.length + i}`, fromId: s.fromId, toId: s.toId, ...s.options }) as unknown as Link);
      store.links = [...store.links, ...made];
      return made;
    },
  };
  return store;
}

/** The origin of the graph link standing for the untyped links from `a` to `b`. */
const g = (a: string, b: string) => linkGroupId(a, b, null);

describe('imported rows into the working graph', () => {
  it('finds a number, lists its correspondents by number of calls, with first and last dates', async () => {
    const b = await base();
    expect((await searchImported(b, '3361')).map((h) => h.id)).toEqual(['+33611']);
    const { contacts, total } = await importedContacts(b, '+33611');
    expect(total).toBe(2);
    expect(contacts.map((c) => [c.id, c.count, c.out.count, c.in.count])).toEqual([['+33622', 3, 2, 1], ['+33633', 1, 1, 0]]);
    expect(contacts[0]!.in.first?.toISOString()).toBe(new Date(2024, 0, 1).toISOString());
    expect(contacts[0]!.out.first?.toISOString()).toBe(new Date(2024, 0, 2).toISOString());
    expect(contacts[0]!.first?.toISOString()).toBe(new Date(2024, 0, 1).toISOString());
    expect(contacts[0]!.last?.toISOString()).toBe(new Date(2024, 0, 3).toISOString());
    expect(contacts[1]!.first).toBeNull();
    b.close();
  });

  it('copies the origin and the chosen correspondents once, one link per pair, direction and type, then reuses the copies', async () => {
    const b = await base();
    const store = memoryStore();
    const origin = (await searchImported(b, '+33611'))[0]!;
    const { contacts } = await importedContacts(b, origin.id);
    const first = await promoteImported(store, DOSSIER_LAKE, b, origin, contacts, { x: 100, y: 100 });
    expect(first.elements.map((e) => importedIdOf(e, DOSSIER_LAKE))).toEqual(['+33611', '+33622', '+33633']);
    expect(first.elements[0]!.position).toEqual({ x: 100, y: 100 });
    // One link per direction between two elements, from the caller to the callee, the oldest group first
    // (undated last); the triangle is closed
    const ends = (l: Link) => [importedIdOf(l, DOSSIER_LAKE), importedIdOf(store.elements.find((e) => e.id === l.fromId)!, DOSSIER_LAKE), importedIdOf(store.elements.find((e) => e.id === l.toId)!, DOSSIER_LAKE)];
    expect(first.links.map(ends)).toEqual([
      [g('+33622', '+33611'), '+33622', '+33611'],
      [g('+33611', '+33622'), '+33611', '+33622'],
      [g('+33622', '+33633'), '+33622', '+33633'],
      [g('+33633', '+33622'), '+33633', '+33622'],
      [g('+33611', '+33633'), '+33611', '+33633'],
    ]);
    expect(first.linksTotal).toBe(5);
    expect(first.links.every((l) => l.direction === 'forward')).toBe(true);
    // c3 and c1 together: their number, their period, a line each in the notes
    const two = first.links[1]!;
    expect(two.label).toBe('(2)');
    expect(two.dateRange?.start?.toISOString()).toBe(new Date(2024, 0, 2).toISOString());
    expect(two.dateRange?.end?.toISOString()).toBe(new Date(2024, 0, 3).toISOString());
    expect(two.notes.split('\n')).toHaveLength(2);
    // Undated: no period
    expect(first.links[4]!.dateRange).toBeNull();

    // From +33622 now: everything is already there, nothing changed
    const again = await promoteImported(store, DOSSIER_LAKE, b, { id: '+33622', label: '+33622', kind: null }, (await importedContacts(b, '+33622')).contacts, { x: 900, y: 900 });
    const { shown, ...rest } = again;
    expect(rest).toEqual({ elements: [], links: [], updated: [], linksTotal: 0 });
    // The copies already there, for the open tab to show them
    const ofCopy = (id: string) => store.elements.find((e) => importedIdOf(e, DOSSIER_LAKE) === id)!.id;
    expect(shown[0]).toBe(ofCopy('+33622'));
    expect(shown).toHaveLength(1 + (await importedContacts(b, '+33622')).contacts.length);
    b.close();
  });

  it('past the limit, the oldest groups are copied; the rest on a later add', async () => {
    const b = await base();
    const store = memoryStore();
    const origin = (await searchImported(b, '+33611'))[0]!;
    const contacts = (await importedContacts(b, origin.id)).contacts;
    const made = await promoteImported(store, DOSSIER_LAKE, b, origin, contacts, { x: 0, y: 0 }, 2);
    expect(made.links.map((l) => importedIdOf(l, DOSSIER_LAKE))).toEqual([g('+33622', '+33611'), g('+33611', '+33622')]);
    expect(made.linksTotal).toBe(5);
    const rest = await promoteImported(store, DOSSIER_LAKE, b, origin, contacts, { x: 0, y: 0 });
    expect(rest.links.map((l) => importedIdOf(l, DOSSIER_LAKE))).toEqual([g('+33622', '+33633'), g('+33633', '+33622'), g('+33611', '+33633')]);
    b.close();
  });

  it('elements added from a list: their links among them and with those already in the graph, others left out', async () => {
    const b = await base();
    const store = memoryStore();
    const copied = new Map([['+33611', { id: 'a' }], ['+33622', { id: 'b' }], ['+33633', { id: 'c' }]]);
    // +33633 just added: its links with the two already there, not those between them
    const { links, total } = await copyImportedLinks(store, DOSSIER_LAKE, b, copied, new Set(['+33633']));
    expect(links.map((l) => [importedIdOf(l, DOSSIER_LAKE), l.fromId, l.toId])).toEqual([[g('+33622', '+33633'), 'b', 'c'], [g('+33633', '+33622'), 'c', 'b'], [g('+33611', '+33633'), 'a', 'c']]);
    expect(total).toBe(3);
    // Alone in the graph: nothing to link
    expect(await copyImportedLinks(memoryStore(), DOSSIER_LAKE, b, new Map([['+33633', { id: 'c' }]]), new Set(['+33633']))).toEqual({ links: [], updated: [], total: 0 });
    b.close();
  });

  it('one link between two elements: copied with its type, date and fields, never twice; the panel reads them', async () => {
    const b = await base();
    await b.putMany(IMPORTED_LINKS, [{ id: 'm1', fromId: '+44700', toId: '+33611', at: Date.UTC(2020, 2, 15), atDay: true, type: 'Maire', properties: { Fonction: 'Maire', Rang: 1 }, source: 'RNE', notes: 'mandat' }]);
    // Between two elements, oldest first, either direction
    const between = await importedLinksBetween(b, '+33611', '+33622');
    expect(between.map((l) => [l.id, l.fromId])).toEqual([['c2', '+33622'], ['c3', '+33611'], ['c1', '+33611']]);
    const [m] = await importedLinksBetween(b, '+33611', '+44700');
    expect(m).toMatchObject({ id: 'm1', type: 'Maire', properties: { Fonction: 'Maire', Rang: 1 }, source: 'RNE' });

    const store = memoryStore();
    const made = await promoteImported(store, DOSSIER_LAKE, b, { id: '+44700', label: '+44700', kind: null }, [{ id: '+33611', label: '+33611', count: 1, first: null, last: null, out: { count: 0, first: null, last: null }, in: { count: 1, first: null, last: null } }], { x: 0, y: 0 });
    expect(made.links).toHaveLength(1);
    const l = made.links[0]!;
    expect(l.label).toBe('Maire');
    expect(l.properties).toEqual([
      { key: 'DataLake', value: linkGroupId('+44700', '+33611', 'Maire'), type: 'text' },
      { key: 'Fonction', value: 'Maire', type: 'text' },
      { key: 'Rang', value: 1, type: 'number' },
    ]);
    expect(l.dateRange?.start?.toISOString()).toBe(new Date(2020, 2, 15).toISOString());
    expect(l.dateRange?.end?.toISOString()).toBe(new Date(2020, 2, 15).toISOString());
    expect(l.source).toBe('RNE');
    expect(l.notes).toBe('mandat');
    // Contract 2: the writer's label, in place of the type
    await b.putMany(IMPORTED_LINKS, [{ id: 'm2', fromId: '+44700', toId: '+33622', at: Date.UTC(2020, 2, 16), type: 'Maire', label: 'Maire de Vendat' }]);
    const labelled = await copyImportedLinks(store, DOSSIER_LAKE, b, new Map([['+44700', { id: 'x' }], ['+33622', { id: 'y' }]]), new Set(['+44700']));
    expect(labelled.links.map((x) => x.label)).toEqual(['Maire de Vendat']);
    expect((await importedLinksBetween(b, '+44700', '+33622'))[0]).toMatchObject({ type: 'Maire', label: 'Maire de Vendat' });
    // The three calls with +33622: one link each way, then none again
    const calls = await promoteImported(store, DOSSIER_LAKE, b, { id: '+33611', label: '+33611', kind: null }, (await importedContacts(b, '+33611')).contacts.filter((c) => c.id === '+33622'), { x: 0, y: 0 });
    expect(calls.links.map((x) => importedIdOf(x, DOSSIER_LAKE)).sort()).toEqual([g('+33611', '+33622'), g('+33622', '+33611')].sort());
    const twice = await promoteImported(store, DOSSIER_LAKE, b, { id: '+33611', label: '+33611', kind: null }, (await importedContacts(b, '+33611')).contacts.filter((c) => c.id === '+33622'), { x: 0, y: 0 });
    expect(twice.links).toEqual([]);
    expect(twice.updated).toEqual([]);
    b.close();
  });

  it('a number added later is linked to those already in the graph that it called', async () => {
    const b = await base();
    const store = memoryStore();
    const c622 = (await importedContacts(b, '+33611')).contacts.filter((c) => c.id === '+33622');
    await promoteImported(store, DOSSIER_LAKE, b, { id: '+33611', label: '+33611', kind: null }, c622, { x: 0, y: 0 });
    expect(store.links).toHaveLength(2); // the three calls between +33611 and +33622, one link each way
    // +33633 alone: linked to both, though none of them was chosen
    const later = await promoteImported(store, DOSSIER_LAKE, b, { id: '+33633', label: '+33633', kind: null }, [], { x: 500, y: 0 });
    expect(later.elements).toHaveLength(1);
    expect(later.links.map((l) => importedIdOf(l, DOSSIER_LAKE))).toEqual([g('+33622', '+33633'), g('+33633', '+33622'), g('+33611', '+33633')]);
    b.close();
  });

  it('a referential\'s copies and links name it, and are neither reused nor updated as the dossier\'s (same ids)', async () => {
    const b = await base();
    const store = memoryStore();
    const ref = { kind: 'referential' as const, id: 'r1' };
    const origin = (await searchImported(b, '+33611'))[0]!;
    const { contacts } = await importedContacts(b, origin.id);
    // The same rows copied from the dossier's DataLake first
    const own = await promoteImported(store, DOSSIER_LAKE, b, origin, contacts, { x: 0, y: 0 });
    const made = await promoteImported(store, ref, b, origin, contacts, { x: 0, y: 0 });
    // Three new elements and their links: nothing of the dossier's reused nor brought up to date
    expect(made.elements.map((e) => importedIdOf(e, ref))).toEqual(['+33611', '+33622', '+33633']);
    expect(made.elements.every((e) => importedIdOf(e, DOSSIER_LAKE) === null)).toBe(true);
    expect(made.links).toHaveLength(own.links.length);
    expect(made.updated).toEqual([]);
    expect(made.links.every((l) => l.properties.some((p) => p.key === 'DataLakeRef' && p.value === 'r1'))).toBe(true);
    // Each link between the referential's copies, none to a copy of the dossier's
    const refIds = new Set(made.elements.map((e) => e.id));
    expect(made.links.every((l) => refIds.has(l.fromId) && refIds.has(l.toId))).toBe(true);
    // Again from the referential: its copies reused, nothing new
    const again = await promoteImported(store, ref, b, origin, contacts, { x: 0, y: 0 });
    expect([again.elements, again.links, again.updated]).toEqual([[], [], []]);
    // The referential's id stays out of the properties shown
    expect(toProperties({ DataLakeRef: 'r1', ville: 'Paris' })).toEqual([{ key: 'ville', value: 'Paris', type: 'text' }]);
    b.close();
  });

  it('37 messages between two elements: one link « message (37) », dated first to last, a line each in its notes', async () => {
    const b = await base();
    const T = Date.UTC(2025, 5, 1, 12, 30);
    await b.putMany(IMPORTED_LINKS, Array.from({ length: 37 }, (_, i) => ({
      id: `w${i}`, fromId: '+33611', toId: '+44700', at: T + i * 3_600_000, type: 'message', label: `Canal · envoyé · « mot ${i} »`, properties: { texte: `mot ${i}` }, source: 'Extraction A',
    })));
    const store = memoryStore();
    const made = await promoteImported(store, DOSSIER_LAKE, b, { id: '+33611', label: '+33611', kind: null }, [{ id: '+44700', label: '+44700', count: 37, first: null, last: null, out: { count: 37, first: null, last: null }, in: { count: 0, first: null, last: null } }], { x: 0, y: 0 });
    const msg = made.links.find((l) => importedIdOf(l, DOSSIER_LAKE) === linkGroupId('+33611', '+44700', 'message'))!;
    expect(made.links.filter((l) => l.toId === msg.toId)).toHaveLength(1);
    expect(msg.label).toBe('message (37)');
    expect(msg.dateRange?.start?.getTime()).toBe(T);
    expect(msg.dateRange?.end?.getTime()).toBe(T + 36 * 3_600_000);
    expect(msg.source).toBe('Extraction A');
    // Their fields stay in the DataLake: the origin and the number only
    expect(msg.properties).toEqual([{ key: 'DataLake', value: linkGroupId('+33611', '+44700', 'message'), type: 'text' }, { key: LINK_COUNT_PROPERTY, value: 37, type: 'number' }]);
    const lines = msg.notes.split('\n');
    expect(lines).toHaveLength(37);
    expect(lines[0]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} · Canal · envoyé · « mot 0 »$/);
    expect(lines[36]).toContain('« mot 36 »');

    // Two more in the DataLake (a new analysis), and a second add: the same link brought up to date, no other
    await b.putMany(IMPORTED_LINKS, [36, 37].map((i) => ({ id: `w${i + 1}`, fromId: '+33611', toId: '+44700', at: T + (i + 1) * 3_600_000, type: 'message', label: `Canal · envoyé · « mot ${i + 1} »`, source: 'Extraction A' })));
    const again = await promoteImported(store, DOSSIER_LAKE, b, { id: '+44700', label: '+44700', kind: null }, [], { x: 0, y: 0 });
    expect(again.links).toEqual([]);
    expect(again.updated).toHaveLength(1);
    expect(again.updated[0]).toMatchObject({ id: msg.id, before: { label: 'message (37)' }, after: { label: 'message (39)' } });
    const now = store.links.find((l) => l.id === msg.id)!;
    expect(now.label).toBe('message (39)');
    expect(now.dateRange?.end?.getTime()).toBe(T + 38 * 3_600_000);
    expect(now.notes.split('\n')).toHaveLength(39);
    expect(now.properties.find((x) => x.key === LINK_COUNT_PROPERTY)?.value).toBe(39);

    // Nothing new in the DataLake: an add changes nothing, whatever the analyst wrote on the link
    store.links = store.links.map((l) => (l.id === msg.id ? { ...l, label: 'Échanges avec la cible', notes: 'Vu avec le chef de groupe', properties: [...l.properties, { key: 'Remarque', value: 'à vérifier', type: 'text' as const }] } : l));
    const still = await promoteImported(store, DOSSIER_LAKE, b, { id: '+44700', label: '+44700', kind: null }, [], { x: 0, y: 0 });
    expect(still.updated).toEqual([]);
    // One more: the number and the period follow, the analyst's label, notes and property stay
    await b.putMany(IMPORTED_LINKS, [{ id: 'w40', fromId: '+33611', toId: '+44700', at: T + 39 * 3_600_000, type: 'message' }]);
    const grown = await promoteImported(store, DOSSIER_LAKE, b, { id: '+44700', label: '+44700', kind: null }, [], { x: 0, y: 0 });
    expect(grown.updated).toHaveLength(1);
    const kept = store.links.find((l) => l.id === msg.id)!;
    expect(kept.label).toBe('Échanges avec la cible');
    expect(kept.notes).toBe('Vu avec le chef de groupe');
    expect(kept.properties.find((x) => x.key === 'Remarque')?.value).toBe('à vérifier');
    expect(kept.properties.find((x) => x.key === LINK_COUNT_PROPERTY)?.value).toBe(40);
    expect(kept.dateRange?.end?.getTime()).toBe(T + 39 * 3_600_000);
    b.close();
  });

  it('a passage on a cell: the link runs to its end; one written ending at its start is repaired, an own date kept', async () => {
    const b = await base();
    const T = Date.UTC(2025, 5, 1, 8);
    const H = 3_600_000;
    await b.putMany(IMPORTED_LINKS, [{ id: 'p1', fromId: 'dev', toId: 'cell', at: T, end: T + 3 * H, type: 'passage' }]);
    const contact = [{ id: 'cell', label: 'cell', count: 1, first: null, last: null, out: { count: 1, first: null, last: null }, in: { count: 0, first: null, last: null } }];
    const store = memoryStore();
    const made = await promoteImported(store, DOSSIER_LAKE, b, { id: 'dev', label: 'dev', kind: null }, contact, { x: 0, y: 0 });
    const link = made.links[0]!;
    expect(link.dateRange?.start?.getTime()).toBe(T);
    expect(link.dateRange?.end?.getTime()).toBe(T + 3 * H);
    // As written before: ending at its start; a new add repairs it
    store.links = store.links.map((l) => (l.id === link.id ? { ...l, dateRange: { ...l.dateRange!, end: new Date(T) } } : l));
    const again = await promoteImported(store, DOSSIER_LAKE, b, { id: 'cell', label: 'cell', kind: null }, [], { x: 0, y: 0 });
    expect(again.updated).toHaveLength(1);
    expect(store.links.find((l) => l.id === link.id)!.dateRange?.end?.getTime()).toBe(T + 3 * H);
    // An end the analyst set stays
    store.links = store.links.map((l) => (l.id === link.id ? { ...l, dateRange: { ...l.dateRange!, end: new Date(T + H) } } : l));
    const kept = await promoteImported(store, DOSSIER_LAKE, b, { id: 'cell', label: 'cell', kind: null }, [], { x: 0, y: 0 });
    expect(kept.updated).toEqual([]);
    expect(store.links.find((l) => l.id === link.id)!.dateRange?.end?.getTime()).toBe(T + H);
    b.close();
  });

  it('a group of links with one label keeps it; past LINK_NOTE_LINES, the notes say how many more', async () => {
    const b = await base();
    const n = LINK_NOTE_LINES + 5;
    await b.putMany(IMPORTED_LINKS, Array.from({ length: n }, (_, i) => ({ id: `p${i}`, fromId: '+44700', toId: '+33633', at: Date.UTC(2025, 0, 1) + i * 60_000, type: 'position', label: 'Même lieu' })));
    const store = memoryStore();
    const { links } = await copyImportedLinks(store, DOSSIER_LAKE, b, new Map([['+44700', { id: 'x' }], ['+33633', { id: 'y' }]]), new Set(['+44700']));
    expect(links).toHaveLength(1);
    expect(links[0]!.label).toBe(`Même lieu (${n})`);
    const lines = links[0]!.notes.split('\n');
    expect(lines).toHaveLength(LINK_NOTE_LINES + 1);
    expect(lines[LINK_NOTE_LINES]).toBe('… +5');
    b.close();
  });

  it('links copied one by one before (their row id as origin) are neither copied again nor counted in a group', async () => {
    const b = await base();
    const store = memoryStore();
    // What an add made before links were grouped: c1 alone, with its row id
    store.links = [{ id: 'old', fromId: 'a', toId: 'b', label: '', properties: [{ key: 'DataLake', value: 'c1', type: 'text' }] } as unknown as Link];
    const copied = new Map([['+33611', { id: 'a' }], ['+33622', { id: 'b' }]]);
    const { links } = await copyImportedLinks(store, DOSSIER_LAKE, b, copied, new Set(['+33611']));
    const out = links.find((l) => importedIdOf(l, DOSSIER_LAKE) === g('+33611', '+33622'))!;
    // c3 only: c1 is already in the graph on its own
    expect(out.label).toBe('');
    expect(out.dateRange?.start?.toISOString()).toBe(new Date(2024, 0, 2).toISOString());
    expect(out.dateRange?.end?.toISOString()).toBe(new Date(2024, 0, 2).toISOString());
    b.close();
  });

  it('a period restricts the linked elements and the histogram, outgoing and incoming on the same slices', async () => {
    const b = await base();
    // January only: +33622 (3 links), not +33633 (undated) nor the March links
    const jan: [number, number] = [Date.UTC(2024, 0, 1), Date.UTC(2024, 0, 31)];
    const { contacts } = await importedContacts(b, '+33611', 200, jan);
    expect(contacts.map((c) => [c.id, c.out.count, c.in.count])).toEqual([['+33622', 2, 1]]);
    const h = (await importedHistogram(b, '+33611', 3, jan))!;
    expect([h.from, h.to]).toEqual(jan);
    expect([...h.outgoing]).toEqual([2, 0, 0]);
    expect([...h.incoming]).toEqual([1, 0, 0]);
    // No period: from its first to its last dated link
    const all = (await importedHistogram(b, '+33611', 2))!;
    expect([all.from, all.to]).toEqual([Date.UTC(2024, 0, 1), Date.UTC(2024, 0, 3)]);
    expect(await importedHistogram(b, '+44700', 2)).toBeNull();
    b.close();
  });

  it('a mass without links (a referential of sites): no contacts, no histogram, its properties, and the element added alone', async () => {
    const [{ Engine }, { MemoryDir }] = (await Promise.all([
      import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
      import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
    ])) as [{ Engine: { open(dir: unknown): Promise<NeuroneDBHandle & { close(): void }> } }, { MemoryDir: new () => unknown }];
    const b = await Engine.open(new MemoryDir());
    await b.ensureCollection(IMPORTED_ELEMENTS);
    await b.ensureTextIndex(IMPORTED_ELEMENTS, IMPORTED_TEXT, ['label']);
    await b.putMany(IMPORTED_ELEMENTS, [{ id: 's1', label: 'Site 1', kind: 'Relais', position: { x: 0, y: 0 }, geo: { lat: 48.1, lng: -1.68 }, properties: { commune: 'Rennes', sup: '23444', n: 3 } }, { id: 's2', label: 'Site 2', position: { x: 60, y: 0 } }]);
    expect(await importedContacts(b, 's1')).toEqual({ contacts: [], total: 0 });
    expect(await importedHistogram(b, 's1', 12)).toBeNull();
    expect(await importedDetails(b, 's1')).toEqual({ properties: { commune: 'Rennes', sup: '23444', n: 3 }, geo: { lat: 48.1, lng: -1.68 }, source: null, notes: null, kind: 'Relais', t: null, tDay: false, edited: {} });
    expect(await importedDetails(b, 's2')).toEqual({ properties: null, geo: null, source: null, notes: null, kind: null, t: null, tDay: false, edited: {} });
    const store = memoryStore();
    const made = await promoteImported(store, DOSSIER_LAKE, b, { id: 's1', label: 'Site 1', kind: null }, [], { x: 0, y: 0 });
    expect(made.elements.map((e) => e.label)).toEqual(['Site 1']);
    // A site lands on the map, with its properties
    expect(made.elements[0]!.geo).toEqual({ type: 'point', lat: 48.1, lng: -1.68 });
    expect(made.elements[0]!.properties).toEqual([
      { key: 'DataLake', value: 's1', type: 'text' },
      { key: 'commune', value: 'Rennes', type: 'text' },
      { key: 'sup', value: '23444', type: 'text' },
      { key: 'n', value: 3, type: 'number' },
    ]);
    // Its tag in the DataLake, carried to the graph
    expect(made.elements[0]!.tags).toEqual(['Relais']);
    expect(made.links).toEqual([]);
    b.close();
  });

  it('the search of the DataLake puts the most relevant first: a short label before a long one with the same word', async () => {
    const [{ Engine }, { MemoryDir }] = (await Promise.all([
      import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
      import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
    ])) as [{ Engine: { open(dir: unknown): Promise<NeuroneDBHandle & { close(): void; flush(): Promise<void> }> } }, { MemoryDir: new () => unknown }];
    const b = await Engine.open(new MemoryDir());
    await b.ensureCollection(IMPORTED_ELEMENTS);
    await b.ensureTextIndex(IMPORTED_ELEMENTS, IMPORTED_TEXT, ['label']);
    await b.putMany(IMPORTED_ELEMENTS, [
      { id: 'a', label: 'Relais 30007 de la commune de Brest sur la route du port', position: { x: 0, y: 0 } },
      { id: 'b', label: 'Relais 30007', position: { x: 0, y: 0 } },
      ...Array.from({ length: 200 }, (_, i) => ({ id: `f${i}`, label: `Relais ${31000 + i} commune ${i % 20}`, position: { x: 0, y: 0 } })),
    ]);
    await b.flush();
    expect((await searchImported(b, '30007')).map((h) => h.id)).toEqual(['b', 'a']);
    b.close();
  });

  it('the elements of much the same correspondents, with how many they share, over a period', async () => {
    const b = await base();
    // +33611 called +33622 and +33633, who called each other: each shares one correspondent with it
    const near = await importedNear(b as never, '+33611');
    expect(near.map((x) => [x.id, x.common]).sort()).toEqual([['+33622', 1], ['+33633', 1]]);
    expect(near[0]!.label).toMatch(/^\+336/);
    // In January only, +33633 (undated, or called in March) is no correspondent of anyone
    expect(await importedNear(b as never, '+33611', [Date.UTC(2024, 0, 1), Date.UTC(2024, 0, 31)])).toEqual([]);
    b.close();
  });

  it('imported properties: a date of the DataLake becomes a date, a number a number, the rest text', () => {
    expect(toProperties({ 'Né le': '1960-01-01T23:00:00.000Z', n: 3, ville: 'Brest', jour: '2024-03-15', DataLake: 'x' })).toEqual([
      { key: 'Né le', value: new Date('1960-01-01T23:00:00.000Z'), type: 'date' },
      { key: 'n', value: 3, type: 'number' },
      { key: 'ville', value: 'Brest', type: 'text' },
      { key: 'jour', value: new Date(2024, 2, 15), type: 'date' },
    ]);
  });

  it('lays the correspondents on a ring around the origin, wider for long labels', () => {
    const ring = ringPositions({ x: 0, y: 0 }, 4);
    expect(ring).toHaveLength(4);
    for (const p of ring) expect(Math.round(Math.hypot(p.x, p.y))).toBe(260);
    // A long link label: the ring leaves it room between the centre and the elements
    const link = 'Canal · reçu · « On se voit à 18h ? »';
    const wide = ringPositions({ x: 0, y: 0 }, 4, { linkLabels: [link] });
    for (const p of wide) expect(Math.round(Math.hypot(p.x, p.y))).toBe(labelWidth(link) + 160);
    // Long element labels, many of them: each an arc as wide as its label
    const names = Array.from({ length: 30 }, (_, i) => `Personne au nom assez long ${i}`);
    const crowd = ringPositions({ x: 0, y: 0 }, 30, { nodeLabels: names });
    const gap = Math.hypot(crowd[1]!.x - crowd[0]!.x, crowd[1]!.y - crowd[0]!.y);
    expect(gap).toBeGreaterThan(labelWidth(names[10]!));
  });
});

describe('the search of the DataLake panel over its links', () => {
  it('a word found only in a link: the link, its ends, a piece of its text when it has no label', async () => {
    const b = await base();
    // No text index of the links yet: no link found, no error
    expect(await searchImportedLinks(b, 'gare')).toEqual([]);
    await b.ensureTextIndex(IMPORTED_LINKS, IMPORTED_TEXT, ['label', 'properties.texte']);
    const long = `${'avant '.repeat(30)}rendez-vous à la gare de Vichy ${'après '.repeat(30)}`;
    await b.putMany(IMPORTED_LINKS, [
      { id: 'w1', fromId: '+33611', toId: '+33622', at: Date.UTC(2024, 4, 1), type: 'message', properties: { texte: long } },
      { id: 'w2', fromId: '+33622', toId: '+33633', at: Date.UTC(2024, 4, 2), type: 'message', label: 'Canal · reçu · « à la gare »', properties: { texte: 'à la gare' } },
    ]);
    expect(await searchImported(b, 'gare')).toEqual([]);
    const found = await searchImportedLinks(b, 'gare');
    expect(found.map((h) => h.link.id).sort()).toEqual(['w1', 'w2']);
    const w1 = found.find((h) => h.link.id === 'w1')!;
    expect(w1.from).toMatchObject({ id: '+33611', label: '+33611', kind: 'msisdn' });
    expect(w1.to.id).toBe('+33622');
    expect(w1.excerpt).toContain('gare de Vichy');
    expect(w1.excerpt!.length).toBeLessThan(90);
    expect(w1.excerpt!.startsWith('…')).toBe(true);
    // A label says it: no excerpt
    expect(found.find((h) => h.link.id === 'w2')!.excerpt).toBeNull();
    // A word of the label alone
    expect((await searchImportedLinks(b, 'canal')).map((h) => h.link.id)).toEqual(['w2']);
    b.close();
  });

  it('the link found is among the links between its ends, whatever their number', async () => {
    const b = await base();
    // 120 links between +33611 and +44700, the one asked for the newest
    await b.putMany(IMPORTED_LINKS, Array.from({ length: 120 }, (_, i) => ({ id: `n${String(i).padStart(3, '0')}`, fromId: '+33611', toId: '+44700', at: Date.UTC(2024, 0, 1, 0, i) })));
    const plain = await importedLinksBetween(b, '+33611', '+44700', 50);
    expect(plain).toHaveLength(50);
    expect(plain.some((l) => l.id === 'n119')).toBe(false);
    const asked = await importedLinksBetween(b, '+33611', '+44700', 50, 'n119');
    expect(asked).toHaveLength(50);
    expect(asked.filter((l) => l.id === 'n119')).toHaveLength(1);
    // A link of another pair is not slipped in
    expect((await importedLinksBetween(b, '+33611', '+44700', 50, 'c1')).some((l) => l.id === 'c1')).toBe(false);
    b.close();
  });
});

describe('days and instants read by their marker, in any time zone', () => {
  it('contacts: a bound is a day at local midnight when the link is marked, the instant itself when it is not, even at 00:00:00.000 UTC', async () => {
    const b = await base();
    await b.putMany(IMPORTED_LINKS, [
      { id: 'x1', fromId: '+44700', toId: '+33633', at: Date.UTC(2021, 0, 5), t: Date.UTC(2021, 0, 5), atDay: true },
      { id: 'x2', fromId: '+44700', toId: '+33633', at: Date.UTC(2021, 0, 9), t: Date.UTC(2021, 0, 9) },
      { id: 'x3', fromId: '+44700', toId: '+33633', at: Date.UTC(2021, 0, 7, 8, 30), t: Date.UTC(2021, 0, 7, 8, 30) },
    ]);
    const [c] = (await importedContacts(b, '+44700')).contacts.filter((x) => x.id === '+33633');
    expect(c!.count).toBe(3);
    // First: marked, the day at local midnight
    expect(c!.first!.getTime()).toBe(new Date(2021, 0, 5).getTime());
    // Last: an instant at exactly UTC midnight, no marker: itself
    expect(c!.last!.getTime()).toBe(Date.UTC(2021, 0, 9));
    expect(c!.out.first!.getTime()).toBe(new Date(2021, 0, 5).getTime());
    expect(c!.out.last!.getTime()).toBe(Date.UTC(2021, 0, 9));
    b.close();
  });

  it('a link row: its date is a day only when marked', async () => {
    const day = linkDocOf({ id: 'l', fromId: 'a', toId: 'b', at: Date.UTC(2021, 0, 5), atDay: true });
    expect(day.at!.getTime()).toBe(new Date(2021, 0, 5).getTime());
    expect(day.atDay).toBe(true);
    const instant = linkDocOf({ id: 'l', fromId: 'a', toId: 'b', at: Date.UTC(2021, 0, 5) });
    expect(instant.at!.getTime()).toBe(Date.UTC(2021, 0, 5));
    expect(instant.atDay).toBeUndefined();
  });

  it('a link list date: a day without time, an instant with its time', () => {
    const day = linkDocOf({ id: 'l', fromId: 'a', toId: 'b', at: Date.UTC(1987, 10, 19), atDay: true });
    const instant = linkDocOf({ id: 'l', fromId: 'a', toId: 'b', at: Date.UTC(1987, 10, 19) });
    expect(linkDateText(day, 'en-GB')).toBe('19/11/1987');
    expect(linkDateText(instant, 'en-GB')).toContain(':');
    expect(linkDateText({ at: null }, 'en-GB')).toBeNull();
  });

  it('a promoted group of day links: day precision and a date without time in the notes', () => {
    const mk = (id: string, at: number, atDay?: true) => linkDocOf({ id, fromId: 'a', toId: 'b', at, ...(atDay ? { atDay } : {}) });
    const days = groupLinkFields({ id: 'g', fromId: 'a', toId: 'b', type: 't', rows: [mk('1', Date.UTC(1987, 10, 19), true), mk('2', Date.UTC(1987, 10, 20), true)] }, DOSSIER_LAKE);
    expect(days.dateRange?.precision).toBe('day');
    expect(days.notes).toBe('1987-11-19\n1987-11-20');
    expect(days.notes).not.toContain('00:00');
    const mixed = groupLinkFields({ id: 'g', fromId: 'a', toId: 'b', type: 't', rows: [mk('1', Date.UTC(1987, 10, 19), true), mk('2', Date.UTC(1987, 10, 20))] }, DOSSIER_LAKE);
    expect(mixed.dateRange?.precision).toBe('minute');
  });

  it('a promoted link with a period ends at its end, a group at the latest end', () => {
    const T = Date.UTC(2024, 0, 2, 8);
    const H = 3_600_000;
    const one = groupLinkFields({ id: 'g', fromId: 'a', toId: 'b', type: 't', rows: [linkDocOf({ id: '1', fromId: 'a', toId: 'b', at: T, end: T + 2 * H })] }, DOSSIER_LAKE);
    expect(one.dateRange?.start?.getTime()).toBe(T);
    expect(one.dateRange?.end?.getTime()).toBe(T + 2 * H);
    const rows = [linkDocOf({ id: '1', fromId: 'a', toId: 'b', at: T, end: T + 9 * H }), linkDocOf({ id: '2', fromId: 'a', toId: 'b', at: T + H, end: T + 3 * H })];
    const two = groupLinkFields({ id: 'g', fromId: 'a', toId: 'b', type: 't', rows }, DOSSIER_LAKE);
    expect(two.dateRange?.end?.getTime()).toBe(T + 9 * H);
  });

  it('an element: its date and its marker', async () => {
    const b = await base();
    await b.putMany(IMPORTED_ELEMENTS, [
      { id: 'dj', label: 'Jour', position: { x: 0, y: 0 }, t: Date.UTC(1987, 10, 19), tDay: true },
      { id: 'in', label: 'Instant', position: { x: 0, y: 0 }, t: Date.UTC(1987, 10, 19) },
    ]);
    expect(await importedDetails(b, 'dj')).toMatchObject({ t: Date.UTC(1987, 10, 19), tDay: true });
    expect(await importedDetails(b, 'in')).toMatchObject({ t: Date.UTC(1987, 10, 19), tDay: false });
    b.close();
  });
});
