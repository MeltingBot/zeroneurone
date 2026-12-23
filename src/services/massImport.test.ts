// Mass import of a mapped file (massImport.ts): records converted into the
// imported mass without ZN elements, then written into a NeuroneDB base. The
// engine runs in-process on a memory directory, taken from the NeuroneDB
// checkout next to this copy (test only), as in neuronedbPool.test.ts.
import { DOSSIER_LAKE } from '../utils/dataLakeTarget';
import { describe, it, expect } from 'vitest';
import type { FieldMapping } from '../utils/jsonMapping';
import { IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_TEXT, CANVAS_INDEX, GEO_INDEX, type ImportedElement, type ImportedLink } from '../db/importedData';
import {
  MASS_BATCH,
  MASS_SPACING,
  blockOrigin,
  elementBatches,
  gridPosition,
  linkBatches,
  massContext,
  massExtent,
  searchableFields,
  textPaths,
  tablePrefix,
  viewportFor,
  writeMass,
  MassCancelled,
  type MassBase,
  MassNoRoom,
  type MassBatch,
  type MassOptions,
  type MassTable,
} from './massImport';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;

async function memoryBase(): Promise<MassBase & { close(): void; get(c: string, id: string): Promise<Record<string, unknown> | null>; scan(c: string, q: { limit?: number }): Promise<{ docs: Record<string, unknown>[] }>; search(c: string, index: string, text: string, q: { limit?: number }): Promise<{ docs: Record<string, unknown>[] }> }> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown, opts?: Record<string, unknown>): Promise<never> } }, { MemoryDir: new () => unknown }];
  return Engine.open(new MemoryDir(), { key: null, deltaMaxRows: 5000 });
}

const on = (target: FieldMapping['target'], extra: Partial<FieldMapping> = {}): FieldMapping => ({ enabled: true, target, propKey: '', ...extra });

const opts = (extra: Partial<MassOptions> = {}): MassOptions => {
  let n = 0;
  return {
    origin: { x: 0, y: 0 },
    cols: 10,
    noLabel: '(sans nom)',
    included: new Set(['array:people', 'array:calls']),
    newId: () => `uuid-${++n}`,
    ...extra,
  };
};

const none = async () => new Set<string>();

async function all(gen: AsyncGenerator<MassBatch>): Promise<MassBatch[]> {
  const out: MassBatch[] = [];
  for await (const b of gen) out.push(b);
  return out;
}

const people: MassTable = {
  key: 'array:people',
  records: [
    { pid: 1, name: 'Alice', born: '1980-02-03', size: '1,72', boss: 2 },
    { pid: 2, name: 'Bob', born: 'hier', size: 'grand' },
    { pid: 1, name: 'Alice bis' },
    { name: '' },
  ],
  mapping: {
    pid: on('id'),
    name: on('property'),
    born: on('date', { propKey: 'naissance' }),
    size: on('number'),
    boss: on('ref'),
  },
  labelTemplate: '{name}',
  kind: 'Personne',
};

describe('mass conversion: element tables', () => {
  it('turns records into imported elements: ids per table, labels, kind, converted properties', async () => {
    const ctx = massContext(opts());
    const [batch] = await all(elementBatches([people], ctx, none));
    const els = batch!.elements;
    expect(els.map((e) => e.id)).toEqual(['people#1', 'people#2', 'uuid-1', 'uuid-2']);
    expect(els.map((e) => e.label)).toEqual(['Alice', 'Bob', 'Alice bis', '(sans nom)']);
    expect(els[0]!.kind).toBe('Personne');
    expect(els[0]!.properties).toEqual({ name: 'Alice', naissance: '1980-02-03', size: 1.72 });
    // An unreadable date stays as written, counted; a number that is none stays as text
    expect(els[1]!.properties).toEqual({ name: 'Bob', naissance: 'hier', size: 'grand' });
    expect(ctx.counts.unreadDates).toBe(1);
    expect(ctx.counts.elements).toBe(4);
    // The empty name is not a property
    expect(els[3]!.properties).toBeUndefined();
  });

  it('places the elements on a grid from the origin, one place each', async () => {
    const ctx = massContext(opts({ origin: { x: -500, y: 1000 }, cols: 3 }));
    const [batch] = await all(elementBatches([people], ctx, none));
    expect(batch!.elements.map((e) => e.position)).toEqual([0, 1, 2, 3].map((n) => gridPosition({ x: -500, y: 1000 }, 3, n)));
    expect(batch!.elements[3]!.position).toEqual({ x: -500, y: 1000 + MASS_SPACING });
    const keys = new Set(batch!.elements.map((e) => `${e.position.x},${e.position.y}`));
    expect(keys.size).toBe(4);
  });

  it('keeps an element already in the mass as it is (not rewritten), and says so', async () => {
    const ctx = massContext(opts());
    const [batch] = await all(elementBatches([people], ctx, async (ids) => new Set(ids.filter((id) => id === 'people#2'))));
    expect(batch!.elements.map((e) => e.id)).toEqual(['people#1', 'uuid-1', 'uuid-2']);
    expect(ctx.counts.existing).toBe(1);
  });

  it('with replace, rewrites an element already in the mass in its place, once', async () => {
    const ctx = massContext(opts({ replace: true }));
    const present = async (ids: string[]) => new Set(ids.filter((id) => id === 'people#1'));
    const [batch] = await all(elementBatches([people], ctx, present, async (ids) => new Map(ids.map((id) => [id, { id, label: 'old', position: { x: 7, y: 9 } }]))));
    // people#1 rewritten where it was; the record repeating id 1 is one of its own
    expect(batch!.elements.map((e) => e.id)).toEqual(['people#1', 'people#2', 'uuid-1', 'uuid-2']);
    expect(batch!.elements[0]).toMatchObject({ label: 'Alice', position: { x: 7, y: 9 } });
    expect(batch!.elements[1]!.position).toEqual(gridPosition({ x: 0, y: 0 }, 10, 0));
    expect(ctx.counts).toMatchObject({ replaced: 1, existing: 0, elements: 3 });
  });

  it('with replace, keeps what was corrected by hand, the value imported becoming its value of origin', async () => {
    const ctx = massContext(opts({ replace: true }));
    const present = async (ids: string[]) => new Set(ids.filter((id) => id === 'people#1'));
    // people#1 was relabelled by hand from a dossier, its value of origin « Alicia »
    const corrected = { id: 'people#1', label: 'Alice Martin', position: { x: 7, y: 9 }, edited: { label: { before: 'Alicia', at: 5, dossierId: 'D1' } } };
    const [batch] = await all(elementBatches([people], ctx, present, async () => new Map([['people#1', corrected]])));
    const alice = batch!.elements[0] as unknown as Record<string, unknown>;
    expect(alice).toMatchObject({ id: 'people#1', label: 'Alice Martin', position: { x: 7, y: 9 } });
    expect(alice.edited).toEqual({ label: { before: 'Alice', at: 5, dossierId: 'D1' } });
  });

  it('keeps a reference taken as id as a property, searched; any other id stays the id only', async () => {
    const records = Array.from({ length: 60 }, (_, i) => ({ id: i, reference: `PA${1000 + i}`, titre: `Monument ${i}` }));
    const byRef: MassTable = { key: 'array:people', records, mapping: { reference: on('id'), titre: on('property') }, labelTemplate: '{titre}' };
    const [batch] = await all(elementBatches([byRef], massContext(opts()), none));
    expect(batch!.elements[0]).toMatchObject({ id: 'people#PA1000', properties: { reference: 'PA1000', titre: 'Monument 0' } });
    expect(searchableFields(byRef).map((f) => f.propKey)).toContain('reference');
    const byId: MassTable = { ...byRef, mapping: { id: on('id'), titre: on('property') } };
    const byHand: MassTable = { ...byRef, mapping: { titre: on('id'), reference: on('ignore') } };
    const [hand] = await all(elementBatches([byHand], massContext(opts()), none));
    expect(hand!.elements[0]).toMatchObject({ id: 'people#Monument 0' });
    expect(hand!.elements[0]!.properties).toBeUndefined();
    const [plain] = await all(elementBatches([byId], massContext(opts()), none));
    expect(plain!.elements[0]!.properties).toEqual({ titre: 'Monument 0' });
  });

  it('flattens and yields by batches of MASS_BATCH, ids unique across batches', async () => {
    const records = Array.from({ length: MASS_BATCH * 2 + 5 }, (_, i) => ({ n: i % (MASS_BATCH + 1), meta: { city: 'Lyon' } }));
    const table: MassTable = { key: 'array:people', records, mapping: { n: on('id'), 'meta.city': on('property', { propKey: 'ville' }) }, labelTemplate: '{n}' };
    const ctx = massContext(opts());
    const batches = await all(elementBatches([table], ctx, none));
    expect(batches.map((b) => b.records)).toEqual([MASS_BATCH, MASS_BATCH, 5]);
    const ids = batches.flatMap((b) => b.elements.map((e) => e.id));
    expect(new Set(ids).size).toBe(records.length);
    expect(batches[0]!.elements[0]!.properties).toEqual({ ville: 'Lyon' });
  });
});

const calls: MassTable = {
  key: 'array:calls',
  records: [
    { a: '+33 6 01', b: '+33 6 02', when: '2024-03-01T10:00:00Z', secs: '42' },
    { a: '+33 6 02', b: '+33 6 01', when: 'n/a' },
    { a: '+33 6 01', b: '' },
    { a: ' +33 6 03 ', b: '+33 6 01', when: '2024-03-02T08:30:00Z' },
  ],
  mapping: { a: on('property'), b: on('property'), when: on('date'), secs: on('number', { propKey: 'durée' }) },
  labelTemplate: '',
  kind: 'Numéro',
  links: { fromField: 'a', toField: 'b', dateField: 'when' },
};

describe('mass conversion: link tables', () => {
  it('turns rows into dated links, each end an element named after its value, created once', async () => {
    const ctx = massContext(opts());
    const [batch] = await all(linkBatches([calls], ctx, none));
    expect(batch!.elements.map((e) => e.id)).toEqual(['+33 6 01', '+33 6 02', '+33 6 03']);
    expect(batch!.elements.every((e) => e.kind === 'Numéro' && e.label === e.id)).toBe(true);
    const links = batch!.links;
    expect(links.map((l) => [l.fromId, l.toId])).toEqual([['+33 6 01', '+33 6 02'], ['+33 6 02', '+33 6 01'], ['+33 6 03', '+33 6 01']]);
    expect(links[0]!.at).toBe(Date.parse('2024-03-01T10:00:00Z'));
    expect(links[0]!.type).toBe('Numéro');
    // The ends and the date are no properties of the link; the rest is
    expect(links[0]!.properties).toEqual({ durée: 42 });
    // An unreadable date: no `at`, the value kept as text
    expect(links[1]!.at).toBeUndefined();
    expect(links[1]!.properties).toEqual({ when: 'n/a' });
    expect(ctx.counts).toMatchObject({ links: 3, elements: 3, skippedLinks: 1, unreadDates: 1 });
  });

  it('does not create an end the mass already holds', async () => {
    const ctx = massContext(opts());
    const [batch] = await all(linkBatches([calls], ctx, async (ids) => new Set(ids.filter((id) => id === '+33 6 02'))));
    expect(batch!.elements.map((e) => e.id)).toEqual(['+33 6 01', '+33 6 03']);
    expect(batch!.links).toHaveLength(3);
  });

  it('a link end by value is the element of an element table imported before whose id it is (elements, then links, imported apart)', async () => {
    const mass = new Set(['elements#A · 1', 'elements#B · 2', 'B · 2']);
    const has = async (ids: string[]) => new Set(ids.filter((id) => mass.has(id)));
    const links: MassTable = { key: 'array:links', records: [{ from: 'A · 1', to: 'B · 2' }, { from: 'A · 1', to: 'C · 3' }], mapping: { from: on('property'), to: on('property') }, labelTemplate: '', links: { fromField: 'from', toField: 'to' } };
    const ctx = massContext(opts({ included: new Set(['array:links']), endPrefixes: ['elements#'] }));
    const [batch] = await all(linkBatches([links], ctx, has));
    // A: the earlier element; B: the element named by the value itself comes first; C: found nowhere, made
    expect(batch!.links.map((l) => [l.fromId, l.toId])).toEqual([['elements#A · 1', 'B · 2'], ['elements#A · 1', 'C · 3']]);
    expect(batch!.elements.map((e) => e.id)).toEqual(['C · 3']);
  });

  it('a link end matching elements of several earlier tables: none chosen, counted once, an element named after it', async () => {
    const mass = new Set(['elus#X', 'communes#X']);
    const has = async (ids: string[]) => new Set(ids.filter((id) => mass.has(id)));
    const links: MassTable = { key: 'array:links', records: [{ from: 'X', to: 'Y' }, { from: 'X', to: 'Z' }], mapping: { from: on('property'), to: on('property') }, labelTemplate: '', links: { fromField: 'from', toField: 'to' } };
    const ctx = massContext(opts({ included: new Set(['array:links']), endPrefixes: ['communes#', 'elus#'] }));
    const [batch] = await all(linkBatches([links], ctx, has));
    expect(batch!.links.map((l) => l.fromId)).toEqual(['X', 'X']);
    expect(ctx.counts.endAmbiguous).toBe(1);
  });

  it('links ends by reference to the elements of another table; an id found nowhere becomes an element named after it', async () => {
    const transfers: MassTable = {
      key: 'array:calls',
      records: [{ from: 1, to: 2 }, { from: 2, to: 9 }, { from: 9, to: 1 }],
      mapping: { from: on('ref', { refSource: 'array:people' }), to: on('ref', { refSource: 'array:people' }) },
      labelTemplate: 'virement',
      links: { fromField: 'from', toField: 'to' },
    };
    const ctx = massContext(opts());
    await all(elementBatches([people, transfers], ctx, none));
    const [batch] = await all(linkBatches([people, transfers], ctx, none));
    expect(batch!.links.map((l) => [l.fromId, l.toId])).toEqual([['people#1', 'people#2'], ['people#2', '9'], ['9', 'people#1']]);
    expect(batch!.links[0]!.type).toBe('virement');
    expect(batch!.elements.map((e) => e.id)).toEqual(['9']);
    // One id missing, named twice: counted once
    expect(ctx.counts.unmatchedEnds).toBe(1);
  });

  it('puts the fields of an end on its element, and its identifying fields keep homonyms apart', async () => {
    // Mandates: an elected person (named by surname) to a town; two ARMANDO, one with two mandates
    const mandates: MassTable = {
      key: 'array:calls',
      records: [
        { nom: 'ARMANDO', prenom: 'Jean', ne: '1960-01-02', csp: 'Cadre', commune: 'Sainte-Colombe', code: '05200', fonction: 'Maire' },
        { nom: 'ARMANDO', prenom: 'Paul', ne: '1972-06-02', csp: 'Ouvrier', commune: 'Sainte-Colombe', code: '25300', fonction: 'Adjoint' },
        { nom: 'ARMANDO', prenom: 'Jean', ne: '1960-01-02', csp: 'Retraité', commune: 'Sainte-Colombe', code: '05200', fonction: 'Conseiller' },
      ],
      mapping: {
        nom: on('property'), commune: on('property'),
        prenom: on('property', { holder: 'from', identifies: true, propKey: 'Prénom' }),
        ne: on('date', { holder: 'from', identifies: true, propKey: 'Né le' }),
        csp: on('property', { holder: 'from', propKey: 'CSP' }),
        code: on('property', { holder: 'to', identifies: true, propKey: 'Code' }),
        fonction: on('property', { propKey: 'Fonction' }),
      },
      labelTemplate: '',
      kind: 'Élu',
      links: { fromField: 'nom', toField: 'commune' },
    };
    const ctx = massContext(opts());
    const [batch] = await all(linkBatches([mandates], ctx, none));
    const els = batch!.elements;
    // Two ARMANDO and two Sainte-Colombe: four elements, labelled with the value alone
    expect(els.map((e) => e.label)).toEqual(['ARMANDO', 'Sainte-Colombe', 'ARMANDO', 'Sainte-Colombe']);
    expect(new Set(els.map((e) => e.id)).size).toBe(4);
    // Their ids readable (shown as the DataLake property of a copy in the graph): no invisible separator
    expect(els[1]!.id).toBe('Sainte-Colombe · 5200'); // identifying values as idKey reads them
    expect(els.every((e) => !e.id.includes('\u001f'))).toBe(true);
    // A date without hour is a calendar day, kept as such
    expect(els[0]!.properties).toEqual({ 'Prénom': 'Jean', 'Né le': '1960-01-02', CSP: 'Cadre' });
    expect(els[1]!.properties).toEqual({ Code: '05200' });
    expect(els[2]!.properties).toMatchObject({ 'Prénom': 'Paul', CSP: 'Ouvrier' });
    // The third row is Jean's second mandate, in the same town: no new element
    expect(batch!.links.map((l) => [l.fromId, l.toId])).toEqual([[els[0]!.id, els[1]!.id], [els[2]!.id, els[3]!.id], [els[0]!.id, els[1]!.id]]);
    // The fields of the ends are not on the link any more
    expect(batch!.links[0]!.properties).toEqual({ Fonction: 'Maire' });
    // Jean's CSP differs on his second row: the first kept, the row counted
    expect(ctx.counts.endConflicts).toBe(1);
  });

  it('gives each end the tag of its side when the mapping gives one, else the tag of the table', async () => {
    const table = (links: MassTable['links']): MassTable => ({ key: 'array:mandats', records: [{ nom: 'ARMANDO', commune: 'Faye' }], mapping: { nom: on('property'), commune: on('property') }, labelTemplate: '', kind: 'Élu', links });
    const kinds = async (t: MassTable) => (await all(linkBatches([t], massContext(opts()), none)))[0]!.elements.map((e) => e.kind);
    expect(await kinds(table({ fromField: 'nom', toField: 'commune', fromTag: 'Élu', toTag: 'Commune' }))).toEqual(['Élu', 'Commune']);
    // A side left empty: no tag on that side
    expect(await kinds(table({ fromField: 'nom', toField: 'commune', toTag: '' }))).toEqual(['Élu', undefined]);
    // A template made before: the table's tag on both
    expect(await kinds(table({ fromField: 'nom', toField: 'commune' }))).toEqual(['Élu', 'Élu']);
  });

  it('asks the tag of its side for an end that was in the mass before, once', async () => {
    const t: MassTable = { key: 'array:mandats', records: [{ nom: 'ARMANDO', commune: 'Faye' }, { nom: 'ARMANDO', commune: 'Thouars' }], mapping: { nom: on('property'), commune: on('property') }, labelTemplate: '', links: { fromField: 'nom', toField: 'commune', fromTag: 'Élu', toTag: 'Commune' } };
    // ARMANDO is in the mass already (an earlier import), the towns are not
    const there = async (ids: string[]) => new Set(ids.filter((id) => id === 'ARMANDO'));
    const [batch] = await all(linkBatches([t], massContext(opts()), there));
    expect(batch!.retag).toEqual([{ id: 'ARMANDO', kind: 'Élu' }]);
    expect(batch!.elements.map((e) => [e.label, e.kind])).toEqual([['Faye', 'Commune'], ['Thouars', 'Commune']]);
  });

  it('without identifying fields, an end stays named by its value alone (as before)', async () => {
    const ctx = massContext(opts());
    const [batch] = await all(linkBatches([calls], ctx, none));
    expect(batch!.elements.map((e) => e.id)).toEqual(['+33 6 01', '+33 6 02', '+33 6 03']);
    expect(ctx.counts.endConflicts).toBe(0);
  });

  it('lays the ends a table of links makes in islands: each end near the other end of its row', async () => {
    // Three towns, their councillors (a town and its councillors: one island), a councillor in two towns
    const rows = [
      ...Array.from({ length: 12 }, (_, i) => ({ nom: `Élu A${i}`, commune: 'Aville' })),
      ...Array.from({ length: 5 }, (_, i) => ({ nom: `Élu B${i}`, commune: 'Bville' })),
      { nom: 'Élu C0', commune: 'Cville' },
      { nom: 'Élu A0', commune: 'Bville' },
    ];
    const table: MassTable = { key: 'array:calls', records: rows, mapping: { nom: on('property'), commune: on('property') }, labelTemplate: '', links: { fromField: 'nom', toField: 'commune' } };
    const ctx = massContext(opts({ cols: 5 }));
    const [batch] = await all(linkBatches([table], ctx, none));
    const at = new Map(batch!.elements.map((e) => [e.label, e.position]));
    const dist = (a: string, b: string) => Math.hypot(at.get(a)!.x - at.get(b)!.x, at.get(a)!.y - at.get(b)!.y);
    // Each councillor near its town, the towns far apart, no two elements on the same place
    for (let i = 0; i < 12; i++) expect(dist(`Élu A${i}`, 'Aville')).toBeLessThan(4 * MASS_SPACING);
    for (let i = 0; i < 5; i++) expect(dist(`Élu B${i}`, 'Bville')).toBeLessThan(3 * MASS_SPACING);
    expect(dist('Aville', 'Bville')).toBeGreaterThan(10 * MASS_SPACING);
    expect(new Set(batch!.elements.map((e) => `${e.position.x},${e.position.y}`)).size).toBe(batch!.elements.length);
    // The box of what was placed covers every element
    const b = ctx.box!;
    expect(batch!.elements.every((e) => e.position.x >= b.minX && e.position.x <= b.maxX && e.position.y >= b.minY && e.position.y <= b.maxY)).toBe(true);
  });

  it('turns the references of an element table into links, one per pair', async () => {
    const ctx = massContext(opts());
    await all(elementBatches([people], ctx, none));
    const batches = await all(linkBatches([people], ctx, none));
    const links = batches.flatMap((b) => b.links);
    expect(links).toEqual([{ id: 'ref:people#1>people#2', fromId: 'people#1', toId: 'people#2' }]);
  });
});

describe('dates of a mass import: days and instants', () => {
  const table = (records: Record<string, unknown>[], extra: Partial<MassTable> = {}): MassTable => ({
    key: 'array:people', records, mapping: { name: on('property'), born: on('date', { propKey: 'born' }), seen: on('date', { propKey: 'seen' }) }, labelTemplate: '{name}', ...extra,
  });

  it('a date without time is stored as YYYY-MM-DD and dates the row at its UTC midnight, whatever the zone', async () => {
    for (const zone of [undefined, 'Pacific/Auckland', 'America/Los_Angeles']) {
      const ctx = massContext(opts({ timeZone: zone }));
      const [batch] = await all(elementBatches([table([{ name: 'A', born: '19/11/1987', seen: '1987-11-19' }], { mapping: { name: on('property'), born: on('date', { propKey: 'born' }), seen: on('date', { propKey: 'seen' }) } })], ctx, none));
      const el = batch!.elements[0]!;
      expect(el.properties).toEqual({ name: 'A', born: '1987-11-19', seen: '1987-11-19' });
      expect(ctx.counts.unreadDates).toBe(0);
    }
    const ctx = massContext(opts({ timeZone: 'America/Los_Angeles' }));
    const [batch] = await all(elementBatches([table([{ name: 'A', born: '19/11/1987' }])], ctx, none));
    expect(batch!.elements[0]!.t).toBeUndefined(); // 'born' alone does not vary: no time field
    const [two] = await all(elementBatches([table([{ name: 'A', born: '19/11/1987' }, { name: 'B', born: '20/11/1987' }])], massContext(opts({ timeZone: 'Pacific/Auckland' })), none));
    expect(two!.elements.map((e) => e.t)).toEqual([Date.UTC(1987, 10, 19), Date.UTC(1987, 10, 20)]);
    // Each row dated by a day carries the marker beside its time field
    expect(two!.elements.map((e) => e.tDay)).toEqual([true, true]);
  });

  it('an instant at exactly 00:00:00.000 UTC is stored unchanged, in its text and its time field, with no marker; a day beside it has the marker', async () => {
    const ctx = massContext(opts({ timeZone: 'Asia/Tokyo' }));
    // 09:00 in Tokyo is midnight UTC; the second row is a day, the third an instant a ms later
    const [batch] = await all(elementBatches([table([
      { name: 'A', born: '2024-03-13 09:00:00' },
      { name: 'B', born: '2024-03-13' },
      { name: 'C', born: '2024-03-13T00:00:00.001Z' },
    ])], ctx, none));
    const [a, b, c] = batch!.elements;
    expect(a!.properties!.born).toBe('2024-03-13T00:00:00.000Z');
    expect(a!.t).toBe(Date.UTC(2024, 2, 13));
    expect(a).not.toHaveProperty('tDay');
    expect(b!.properties!.born).toBe('2024-03-13');
    expect(b!.t).toBe(Date.UTC(2024, 2, 13));
    expect(b!.tDay).toBe(true);
    expect(c!.t).toBe(Date.UTC(2024, 2, 13) + 1);
    expect(c).not.toHaveProperty('tDay');
  });

  it('a date with a time stays an instant: read in the import zone when it has none, untouched when it has its own', async () => {
    const ctx = massContext(opts({ timeZone: 'America/New_York' }));
    const [batch] = await all(elementBatches([table([{ name: 'A', born: '2024-03-01 10:00:00', seen: '2024-03-01T10:00:00+01:00' }, { name: 'B', born: '2024-03-01T10:00:00Z', seen: '2024-03-01 10:00' }])], ctx, none));
    const [a, b] = batch!.elements;
    expect(a!.properties).toMatchObject({ born: '2024-03-01T15:00:00.000Z', seen: '2024-03-01T09:00:00.000Z' });
    expect(b!.properties).toMatchObject({ born: '2024-03-01T10:00:00.000Z', seen: '2024-03-01T15:00:00.000Z' });
    // Without import zone: the system one, as before
    const sys = massContext(opts());
    const [s2] = await all(elementBatches([table([{ name: 'A', born: '2024-03-01 10:00:00' }])], sys, none));
    expect(s2!.elements[0]!.properties!.born).toBe(new Date(2024, 2, 1, 10).toISOString());
  });

  it('a link dated without time takes its day stamp, with a time an instant in the import zone', async () => {
    const mk = (when: string, extra = {}): MassTable => ({ key: 'array:calls', records: [{ a: 'x', b: 'y', when }], mapping: { a: on('property'), b: on('property'), when: on('date') }, labelTemplate: 'appel', links: { fromField: 'a', toField: 'b', dateField: 'when', ...extra } });
    const day = await all(linkBatches([mk('19/11/1987')], massContext(opts({ included: new Set(['array:calls']), timeZone: 'America/Los_Angeles' })), none));
    expect(day[0]!.links[0]!.at).toBe(Date.UTC(1987, 10, 19));
    expect(day[0]!.links[0]!.t).toBe(Date.UTC(1987, 10, 19));
    expect(day[0]!.links[0]!.atDay).toBe(true);
    const inst = await all(linkBatches([mk('2024-03-01 10:00:00')], massContext(opts({ included: new Set(['array:calls']), timeZone: 'America/New_York' })), none));
    expect(inst[0]!.links[0]!.at).toBe(Date.parse('2024-03-01T15:00:00Z'));
    expect(inst[0]!.links[0]).not.toHaveProperty('atDay');
    // A link dated at exactly 00:00:00.000 UTC: an instant, unchanged, no marker
    const sharp = await all(linkBatches([mk('2024-03-01T00:00:00Z')], massContext(opts({ included: new Set(['array:calls']) })), none));
    expect(sharp[0]!.links[0]!.at).toBe(Date.parse('2024-03-01T00:00:00Z'));
    expect(sharp[0]!.links[0]).not.toHaveProperty('atDay');
    // The link's own zone wins over the import's
    const own = await all(linkBatches([mk('2024-03-01 10:00:00', { timeZone: 'UTC' })], massContext(opts({ included: new Set(['array:calls']), timeZone: 'America/New_York' })), none));
    expect(own[0]!.links[0]!.at).toBe(Date.parse('2024-03-01T10:00:00Z'));
  });
});

describe('placement helpers', () => {
  it('puts a new block under the mass and the working graph, left aligned', () => {
    expect(blockOrigin(null, null)).toEqual({ x: 0, y: 0 });
    expect(blockOrigin({ minX: 100, maxY: 500 }, { minX: -40, maxY: 200 })).toEqual({ x: -40, y: 500 + 4 * MASS_SPACING });
  });

  it('names a viewport that shows a rectangle', () => {
    const v = viewportFor({ minX: 0, minY: 0, maxX: 100_000, maxY: 100_000 }, 1000, 800);
    expect(v.zoom).toBeGreaterThanOrEqual(0.005);
    expect(v.zoom).toBeLessThan(0.01);
    // The rectangle's centre at the screen's centre
    expect(50_000 * v.zoom + v.x).toBeCloseTo(500);
    expect(50_000 * v.zoom + v.y).toBeCloseTo(400);
  });

  it('prefixes ids with the table path', () => {
    expect(tablePrefix('array:data.people')).toBe('data.people#');
    expect(tablePrefix('single:')).toBe('root#');
  });
});

describe('batches sent while the next is made', () => {
  const rows = Array.from({ length: 25_000 }, (_, i) => ({ reference: `R${i}`, titre: `Ligne ${i}` }));
  const table: MassTable = { key: 'array:r', records: rows, labelTemplate: '{titre}', mapping: { reference: on('id'), titre: on('property') } };
  /** The base, its bulk load's add slowed down and watched (order, batches at once), failing at `failAt`. */
  const watched = async (failAt = -1, onAdd?: (k: number) => void) => {
    const real = await memoryBase();
    const seen = { order: [] as string[], busy: 0, most: 0, aborts: 0 };
    const base = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop !== 'bulkLoad') return Reflect.get(target, prop, receiver);
        return async (...a: unknown[]) => {
          const load = await (target.bulkLoad as (...x: unknown[]) => Promise<{ add(d: { id: string }[], o?: unknown): Promise<void>; abort(): Promise<void> }>)(...a);
          const add = load.add.bind(load);
          const abort = load.abort.bind(load);
          let n = 0;
          load.add = async (d, o) => {
            const k = n++;
            onAdd?.(k);
            seen.busy++;
            seen.most = Math.max(seen.most, seen.busy);
            try {
              await new Promise((r) => setTimeout(r, 5));
              if (k === failAt) throw Object.assign(new Error('full'), { code: 'QUOTA' });
              seen.order.push(d[0]!.id);
              await add(d, o);
            } finally {
              seen.busy--;
            }
          };
          load.abort = async () => {
            seen.aborts++;
            await abort();
          };
          return load;
        };
      },
    });
    return { real, base, seen };
  };

  /** The table read batch by batch, counting the batches read while the engine writes one. */
  const streamed = (seen: { busy: number }, count = rows.length) => {
    const read = { whileBusy: 0 };
    const t: MassTable = {
      ...table,
      records: rows.slice(0, 100),
      count,
      rows: async function* () {
        for (let a = 0; a < count; a += 5_000) {
          if (seen.busy > 0) read.whileBusy++;
          yield Array.from({ length: Math.min(5_000, count - a) }, (_, j) => ({ reference: `R${a + j}`, titre: `Ligne ${a + j}` }));
        }
      },
    };
    return { t, read };
  };

  it('the next batch made while one is written; in order, one at a time in the engine, all rows written', async () => {
    const { real, base, seen } = await watched();
    const { t, read } = streamed(seen);
    try {
      const r = await writeMass(base, [t], { noLabel: '?', included: new Set(['array:r']), gauge: async () => null });
      expect(r.counts.elements).toBe(25_000);
      expect(read.whileBusy).toBeGreaterThan(0);
      expect(seen.most).toBeLessThanOrEqual(1);
      expect(seen.order).toEqual([...seen.order].sort((a, b) => Number(a.slice(a.indexOf('R') + 1)) - Number(b.slice(b.indexOf('R') + 1))));
      expect((await real.stats()).collections[IMPORTED_ELEMENTS]?.docs).toBe(25_000);
    } finally {
      real.close();
    }
  });

  it('a batch failing on its way: the error comes out, the load is dropped once, nothing kept', async () => {
    const { real, base, seen } = await watched(1);
    try {
      const err = await writeMass(base, [table], { noLabel: '?', included: new Set(['array:r']), gauge: async () => null }).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'QUOTA' });
      expect(seen.aborts).toBe(1);
      expect((await real.stats()).collections[IMPORTED_ELEMENTS]?.docs ?? 0).toBe(0);
    } finally {
      real.close();
    }
  });

  it('cancelled while a batch is on its way: cancelled, the load dropped once, nothing kept', async () => {
    const ac = new AbortController();
    const { real, base, seen } = await watched(-1, (k) => { if (k === 1) ac.abort(); });
    try {
      const err = await writeMass(base, [table], { noLabel: '?', included: new Set(['array:r']), gauge: async () => null, signal: ac.signal }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(MassCancelled);
      expect(seen.aborts).toBe(1);
      expect(seen.busy).toBe(0);
      expect((await real.stats()).collections[IMPORTED_ELEMENTS]?.docs ?? 0).toBe(0);
    } finally {
      real.close();
    }
  });

  it('the room measured with no batch on its way', async () => {
    const { real, base, seen } = await watched();
    const { t } = streamed(seen, 60_000);
    const busyAtMeasure: number[] = [];
    try {
      const r = await writeMass(base, [t], {
        noLabel: '?', included: new Set(['array:r']),
        gauge: async () => { busyAtMeasure.push(seen.busy); return { usage: 1_000_000 + busyAtMeasure.length, quota: 1e12 }; },
      });
      expect(r.counts.elements).toBe(60_000);
      // begin, then the check at 50 000 rows
      expect(busyAtMeasure).toEqual([0, 0]);
    } finally {
      real.close();
    }
  });
});

describe('room check of a bulk load', () => {
  const rows = Array.from({ length: 70_000 }, (_, i) => ({ reference: `R${i}`, titre: `Ligne ${i}` }));
  const table: MassTable = { key: 'array:r', records: rows, labelTemplate: '{titre}', mapping: { reference: on('id'), titre: on('property') } };
  /** A storage that grows by `perRow` bytes for each row written (as the progress tells), out of `quota`. */
  const storage = (perRow: number, quota: number) => {
    let written = 0;
    return {
      progress: (phase: string, done: number) => { if (phase === 'elements') written = done; },
      gauge: async () => ({ usage: 1_000_000 + perRow * written, quota }),
    };
  };

  it('stops early, nothing kept, when the rows left and the final merge will not fit', async () => {
    const base = await memoryBase();
    try {
      const s = storage(500, 1_000_000 + 50_000_000);
      // 70 000 rows of 500 bytes: 35 MB, and as much again for the merge: more than 90 % of 50 MB
      const err = await writeMass(base, [table], { noLabel: '?', included: new Set(['array:r']), gauge: s.gauge }, s.progress).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(MassNoRoom);
      expect(err).toMatchObject({ code: 'QUOTA', neededBytes: 70_000_000, freeBytes: 50_000_000 });
      expect((await base.stats()).collections[IMPORTED_ELEMENTS]?.docs ?? 0).toBe(0);
    } finally {
      base.close();
    }
  });

  it('storage full during the final merge: the load is kept, the import goes on, told by mergeIncomplete', async () => {
    const real = await memoryBase();
    // The engine publishes the load, then its merge fills the storage (QUOTA, committed)
    const base = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop !== 'bulkLoad') return Reflect.get(target, prop, receiver);
        return async (...a: unknown[]) => {
          const load = await (target.bulkLoad as (...x: unknown[]) => Promise<{ commit(o?: unknown): Promise<unknown> }>)(...a);
          const commit = load.commit.bind(load);
          load.commit = async (o?: unknown) => {
            await commit(o);
            throw Object.assign(new Error('full'), { code: 'QUOTA', info: { committed: true } });
          };
          return load;
        };
      },
    });
    try {
      const small: MassTable = { ...table, records: rows.slice(0, 300) };
      const r = await writeMass(base, [small], { noLabel: '?', included: new Set(['array:r']), gauge: async () => null });
      expect(r.mergeIncomplete).toBe(true);
      expect((await real.stats()).collections[IMPORTED_ELEMENTS]?.docs).toBe(300);
    } finally {
      real.close();
    }
  });

  it('goes on when it fits', async () => {
    const base = await memoryBase();
    try {
      const s = storage(500, 1_000_000 + 100_000_000);
      const r = await writeMass(base, [table], { noLabel: '?', included: new Set(['array:r']), gauge: s.gauge }, s.progress);
      expect(r.counts.elements).toBe(70_000);
      expect(r.mergeIncomplete).toBeUndefined();
    } finally {
      base.close();
    }
  });
});

describe('writing into a base', () => {
  it('loads elements and links in bulk, then a second import beside the first without overwriting it', async () => {
    const base = await memoryBase();
    try {
      const first = await writeMass(base, [people, calls], { noLabel: '?', included: new Set(['array:people', 'array:calls']), source: 'fichier.json' });
      expect(first.counts).toMatchObject({ elements: 7, links: 4, existing: 0 });
      const stats = await base.stats();
      expect(stats.collections[IMPORTED_ELEMENTS]?.docs).toBe(7);
      expect(stats.collections[IMPORTED_LINKS]?.docs).toBe(4);
      const alice = (await base.get(IMPORTED_ELEMENTS, 'people#1')) as unknown as ImportedElement;
      expect(alice.label).toBe('Alice');
      expect(alice.properties).toMatchObject({ size: 1.72 });
      expect(alice.source).toBe('fichier.json'); // metadata, not a property
      expect(alice.properties).not.toHaveProperty('source');

      // Same table again, and a new number: the elements there stay, the new block goes under them
      const extent = await massExtent(base);
      expect(extent).not.toBeNull();
      const again: MassTable = { ...calls, records: [{ a: '+33 6 01', b: '+33 6 99', when: '2024-04-01T00:00:00Z' }] };
      const second = await writeMass(base, [people, again], { noLabel: '?', included: new Set(['array:people', 'array:calls']) });
      // people#1 and people#2 found again, and the record repeating id 1 with them; the nameless one has no stable id
      expect(second.counts.existing).toBe(3);
      expect(second.counts.links).toBe(2);
      const after = (await base.get(IMPORTED_ELEMENTS, 'people#1')) as unknown as ImportedElement;
      expect(after.position).toEqual(alice.position);
      expect(after.source).toBe('fichier.json');
      expect(second.rect!.minY).toBeGreaterThan(extent!.maxY);
      const added = (await base.get(IMPORTED_ELEMENTS, '+33 6 99')) as unknown as ImportedElement;
      expect(added.position.y).toBeGreaterThan(extent!.maxY);
      // The new links are readable and dated
      const link = (await base.scan(IMPORTED_LINKS, { limit: 100 })).docs.find((d) => d.toId === '+33 6 99') as unknown as ImportedLink;
      // An instant at an exact UTC midnight is stored as given, with no day marker
      expect(link.at).toBe(Date.parse('2024-04-01T00:00:00Z'));
      expect(link.t).toBe(Date.parse('2024-04-01T00:00:00Z'));
      expect(link).not.toHaveProperty('atDay');
      const box = await base.gridCount(IMPORTED_ELEMENTS, CANVAS_INDEX, second.rect!, { cols: 1, rows: 1 });
      expect(box.total).toBeGreaterThan(0);
    } finally {
      base.close();
    }
  });

  it('a second import with replace updates the elements found again: content, map, search; not their place', async () => {
    const base = await memoryBase();
    const search = (q: string) => (base as unknown as { search(c: string, n: string, q: string, o: object): Promise<{ docs: ImportedElement[] }> })
      .search(IMPORTED_ELEMENTS, IMPORTED_TEXT, q, { limit: 10 });
    const monuments = (rows: Record<string, unknown>[]): MassTable => ({
      key: 'array:mh', records: rows, labelTemplate: '{titre}',
      mapping: { reference: on('id'), titre: on('property'), latitude: on('lat'), longitude: on('lng') },
    });
    const v1 = Array.from({ length: 60 }, (_, i) => ({ reference: `PA${1000 + i}`, titre: `Chapelle ${i}`, latitude: 48 + i / 100, longitude: -3 }));
    try {
      await writeMass(base, [monuments(v1)], { noLabel: '?', included: new Set(['array:mh']) });
      const before = (await base.get(IMPORTED_ELEMENTS, 'mh#PA1005')) as unknown as ImportedElement;
      // The ministry's next version: one notice changed and moved, one monument added
      const v2 = v1.map((r) => (r.reference === 'PA1005' ? { ...r, titre: 'Abbaye restaurée', latitude: 43.5, longitude: 5.4 } : r));
      v2.push({ reference: 'PA2000', titre: 'Moulin', latitude: 47, longitude: 1 });
      const second = await writeMass(base, [monuments(v2)], { noLabel: '?', included: new Set(['array:mh']), replace: true });
      expect(second.counts).toMatchObject({ elements: 1, replaced: 60, existing: 0 });
      expect((await base.stats()).collections[IMPORTED_ELEMENTS]?.docs).toBe(61);
      const after = (await base.get(IMPORTED_ELEMENTS, 'mh#PA1005')) as unknown as ImportedElement;
      expect(after).toMatchObject({ label: 'Abbaye restaurée', geo: { lat: 43.5, lng: 5.4 }, properties: { reference: 'PA1005' } });
      expect(after.position).toEqual(before.position);
      expect((await search('abbaye')).docs.map((d) => d.id)).toEqual(['mh#PA1005']);
      expect((await search('PA1005')).docs.map((d) => d.id)).toEqual(['mh#PA1005']);
      expect((await search('chapelle 5')).docs.map((d) => d.id)).not.toContain('mh#PA1005');
      const south = await base.gridCount(IMPORTED_ELEMENTS, GEO_INDEX, { minX: 5, minY: 43, maxX: 6, maxY: 44 }, { cols: 1, rows: 1 });
      expect(south.total).toBe(1);
      // Without replace, the same file again changes nothing
      const third = await writeMass(base, [monuments(v1)], { noLabel: '?', included: new Set(['array:mh']) });
      expect(third.counts).toMatchObject({ elements: 0, replaced: 0, existing: 60 });
      expect(((await base.get(IMPORTED_ELEMENTS, 'mh#PA1005')) as unknown as ImportedElement).label).toBe('Abbaye restaurée');
    } finally {
      base.close();
    }
  });

  it('loads a table of links alone, then another into the same base', async () => {
    const base = await memoryBase();
    try {
      const first = await writeMass(base, [calls], { noLabel: '?', included: new Set(['array:calls']) });
      expect(first.counts).toMatchObject({ elements: 3, links: 3, skippedLinks: 1 });
      expect((await base.stats()).collections[IMPORTED_LINKS]?.docs).toBe(3);
      expect((await base.stats()).collections[IMPORTED_ELEMENTS]?.docs).toBe(3);
      const second = await writeMass(base, [{ ...calls, records: [{ a: '+33 6 03', b: '+33 6 04' }] }], { noLabel: '?', included: new Set(['array:calls']) });
      expect(second.counts).toMatchObject({ elements: 1, links: 1 });
      expect((await base.stats()).collections[IMPORTED_LINKS]?.docs).toBe(4);
      expect((await base.stats()).collections[IMPORTED_ELEMENTS]?.docs).toBe(4);
    } finally {
      base.close();
    }
  });

  it('writes a reference repeated by several records once, in bulk', async () => {
    const base = await memoryBase();
    try {
      const table: MassTable = {
        key: 'array:people',
        records: [{ pid: 1, boss: [2, 2] }, { pid: 1, boss: 2 }, { pid: 2 }],
        mapping: { pid: on('id'), boss: on('ref') },
        labelTemplate: '{pid}',
      };
      const r = await writeMass(base, [table], { noLabel: '?', included: new Set(['array:people']) });
      expect(r.counts.links).toBe(1);
      expect((await base.stats()).collections[IMPORTED_LINKS]?.docs).toBe(1);
    } finally {
      base.close();
    }
  });

  it('a table read from its file by batches: every record, its references read twice, the sample for the fields only', async () => {
    const base = await memoryBase();
    try {
      const n = MASS_BATCH + 2500;
      const make = (i: number) => ({ pid: i, nom: `Personne ${i}`, boss: i > 0 ? i - 1 : null });
      const readings: number[] = [];
      // Batches of 1 000 as a file gives them, a new reading at each call
      const rows = async function* (signal?: AbortSignal) {
        readings.push(0);
        for (let start = 0; start < n; start += 1000) {
          if (signal?.aborted) throw new Error('aborted');
          readings[readings.length - 1] += 1;
          yield Array.from({ length: Math.min(1000, n - start) }, (_, k) => make(start + k));
        }
      };
      const table: MassTable = {
        key: 'array:people',
        records: Array.from({ length: 50 }, (_, i) => make(i)),
        count: n,
        rows,
        mapping: { pid: on('id'), nom: on('property'), boss: on('ref') },
        labelTemplate: '{nom}',
      };
      const seen: string[] = [];
      const r = await writeMass(base, [table], { noLabel: '?', included: new Set(['array:people']) }, (phase, done, total) => seen.push(`${phase}:${done}/${total}`));
      expect(r.counts.elements).toBe(n);
      expect(r.counts.links).toBe(n - 1);
      expect(readings).toEqual([13, 13]);
      expect((await base.stats()).collections[IMPORTED_ELEMENTS]?.docs).toBe(n);
      expect(await base.get(IMPORTED_ELEMENTS, `${tablePrefix('array:people')}12499`)).toMatchObject({ label: 'Personne 12499' });
      // Every record counted, twice for the references
      expect(seen.at(-1)).toBe(`done:${2 * n}/${2 * n}`);
    } finally {
      base.close();
    }
  });

  it('a table read from its file stops reading when the import is cancelled', async () => {
    const base = await memoryBase();
    try {
      let read = 0;
      const abort = new AbortController();
      const rows = async function* (signal?: AbortSignal) {
        for (let start = 0; start < MASS_BATCH * 5; start += 1000) {
          // As a file reader: the reading itself fails once aborted
          if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
          read += 1000;
          yield Array.from({ length: 1000 }, (_, k) => ({ k: start + k }));
        }
      };
      await expect(writeMass(base, [{ key: 'array:people', records: [{ k: 0 }], count: MASS_BATCH * 5, rows, mapping: { k: on('id') }, labelTemplate: '{k}' }], { noLabel: '?', included: new Set(['array:people']), signal: abort.signal },
        (phase, done) => { if (phase === 'elements' && done >= MASS_BATCH) abort.abort(); })).rejects.toBeInstanceOf(MassCancelled);
      expect(read).toBeLessThan(MASS_BATCH * 5);
    } finally {
      base.close();
    }
  });

  it('a table of links: the fields it puts on its ends are searched, those of the links not', async () => {
    const base = await memoryBase();
    try {
      const rows = Array.from({ length: 60 }, (_, i) => ({ nom: `Élu ${i}`, commune: `Ville ${i}`, code: String(10_000 + i * 7), fonction: `Fonction ${i}` }));
      const table: MassTable = {
        key: 'array:calls',
        records: rows,
        mapping: { nom: on('property'), commune: on('property'), code: on('property', { holder: 'to', identifies: true, propKey: 'Code' }), fonction: on('property', { propKey: 'Fonction' }) },
        labelTemplate: '',
        links: { fromField: 'nom', toField: 'commune' },
      };
      expect(searchableFields(table, new Set(['array:calls'])).map((f) => f.propKey)).toEqual(['Code']);
      await writeMass(base, [table], { noLabel: '?', included: new Set(['array:calls']) });
      const found = await base.search(IMPORTED_ELEMENTS, IMPORTED_TEXT, '10049', { limit: 5 });
      expect(found.docs.map((d) => d.label)).toEqual(['Ville 7']);
      expect((await base.search(IMPORTED_ELEMENTS, IMPORTED_TEXT, 'fonction', { limit: 5 })).docs).toEqual([]);
    } finally {
      base.close();
    }
  });

  it('pivots: a value is the element of the mass that is it (by id, then by its one label), else a new one; links to them', async () => {
    const base = await memoryBase();
    try {
      const inc = (k: string) => new Set([k]);
      // A first import: councillors and their towns (link ends named by value), and two « Saint-Martin » sites
      const mandates: MassTable = { key: 'array:mandats', records: [{ nom: 'A', commune: 'Ville 1' }, { nom: 'B', commune: 'Ville 2' }], mapping: { nom: on('property'), commune: on('property') }, labelTemplate: '', links: { fromField: 'nom', toField: 'commune' } };
      await writeMass(base, [mandates], { noLabel: '?', included: inc('array:mandats') });
      const sites: MassTable = { key: 'array:sites', kind: 'Commune', records: [{ ref: 's1', nom: 'Brest', insee: '29019' }, { ref: 's2', nom: 'Saint-Martin', insee: '05160' }, { ref: 's3', nom: 'Saint-Martin', insee: '65396' }], mapping: { ref: on('id'), nom: on('property'), insee: on('property') }, labelTemplate: '{nom}' };
      await writeMass(base, [sites], { noLabel: '?', included: inc('array:sites') });
      // Someone named « Brest »: another tag, never taken for the town
      const people: MassTable = { key: 'array:gens', kind: 'Personne', records: [{ ref: 'p1', nom: 'Brest' }], mapping: { ref: on('id'), nom: on('property') }, labelTemplate: '{nom}' };
      await writeMass(base, [people], { noLabel: '?', included: inc('array:gens') });
      // Monuments, their town as a pivot (tagged « Commune », as the towns)
      const monuments: MassTable = {
        key: 'array:mh',
        records: [
          { ref: 'm1', nom: 'Église', commune: 'Ville 1' },
          { ref: 'm2', nom: 'Château', commune: 'Brest' },
          { ref: 'm3', nom: 'Moulin', commune: 'Saint-Martin' },
          { ref: 'm4', nom: 'Lavoir', commune: 'Inconnue' },
          { ref: 'm5', nom: 'Pont', commune: 'Inconnue' },
        ],
        mapping: { ref: on('id'), nom: on('property'), commune: on('pivot', { propKey: 'Commune' }) },
        labelTemplate: '{nom}',
      };
      const r = await writeMass(base, [monuments], { noLabel: '?', included: inc('array:mh') });
      const linkOf = async (from: string) => (await base.query(IMPORTED_LINKS, { path: 'fromId', op: 'eq', value: from }, { limit: 10 })).ids;
      const toOf = async (from: string) => Promise.all((await linkOf(from)).map(async (id) => ((await base.get(IMPORTED_LINKS, id)) as unknown as ImportedLink).toId));
      // By id: the town made by the first import
      expect(await toOf(`${tablePrefix('array:mh')}m1`)).toEqual(['Ville 1']);
      // By its one label among the pivot's tag: the town « Brest », not the person
      expect(await toOf(`${tablePrefix('array:mh')}m2`)).toEqual([`${tablePrefix('array:sites')}s1`]);
      // Two « Saint-Martin »: neither, a new element, counted
      expect(await toOf(`${tablePrefix('array:mh')}m3`)).toEqual(['Saint-Martin']);
      expect(r.counts.pivotAmbiguous).toBe(1);
      // Nothing of that name: one new element, shared by the two monuments, tagged with the field's name
      expect(await toOf(`${tablePrefix('array:mh')}m4`)).toEqual(['Inconnue']);
      expect(await toOf(`${tablePrefix('array:mh')}m5`)).toEqual(['Inconnue']);
      expect(await base.get(IMPORTED_ELEMENTS, 'Inconnue')).toMatchObject({ label: 'Inconnue', kind: 'Commune' });
      // The pivot is no property of the monument
      expect(((await base.get(IMPORTED_ELEMENTS, `${tablePrefix('array:mh')}m1`)) as unknown as ImportedElement).properties).toEqual({ ref: 'm1', nom: 'Église' });
      expect(r.counts.links).toBe(5);

      // Matched on a property (the INSEE code): the one element that has it, whatever its label; none: no link
      const more: MassTable = {
        key: 'array:mh2',
        records: [{ ref: 'n1', nom: 'Abbaye', code: '65396' }, { ref: 'n2', nom: 'Tour', code: '99999' }],
        mapping: { ref: on('id'), nom: on('property'), code: on('pivot', { propKey: 'Commune', pivotMatch: 'insee' }) },
        labelTemplate: '{nom}',
      };
      const r2 = await writeMass(base, [more], { noLabel: '?', included: inc('array:mh2') });
      expect(await toOf(`${tablePrefix('array:mh2')}n1`)).toEqual([`${tablePrefix('array:sites')}s3`]);
      expect(await toOf(`${tablePrefix('array:mh2')}n2`)).toEqual([]);
      expect(r2.counts.pivotNotFound).toBe(1);
      expect(await base.get(IMPORTED_ELEMENTS, '99999')).toBeNull();
    } finally {
      base.close();
    }
  });

  it('finds the edges of the mass within a grid cell', async () => {
    const base = await memoryBase();
    try {
      await base.ensureCollection(IMPORTED_ELEMENTS);
      await base.ensurePointIndex(IMPORTED_ELEMENTS, CANVAS_INDEX, { x: 'position.x', y: 'position.y' });
      expect(await massExtent(base)).toBeNull();
      await base.putMany(IMPORTED_ELEMENTS, [
        { id: 'a', label: 'a', position: { x: -1234, y: 10 } },
        { id: 'b', label: 'b', position: { x: 5000, y: 98_765 } },
      ] as never);
      const e = (await massExtent(base))!;
      expect(e.minX).toBeLessThanOrEqual(-1234);
      expect(e.minX).toBeGreaterThan(-1234 - MASS_SPACING);
      expect(e.maxY).toBeGreaterThanOrEqual(98_765);
      expect(e.maxY).toBeLessThan(98_765 + MASS_SPACING);
    } finally {
      base.close();
    }
  });

  it('cancelled between two batches: a first load leaves nothing in the DataLake', async () => {
    const base = await memoryBase();
    try {
      const records = Array.from({ length: MASS_BATCH * 3 }, (_, i) => ({ k: i }));
      const abort = new AbortController();
      await expect(writeMass(base, [{ key: 'array:people', records, mapping: { k: on('id') }, labelTemplate: '{k}' }], { noLabel: '?', included: new Set(['array:people']), signal: abort.signal },
        (phase, done) => { if (phase === 'elements' && done >= MASS_BATCH) abort.abort(); })).rejects.toBeInstanceOf(MassCancelled);
      expect((await base.stats()).collections[IMPORTED_ELEMENTS]?.docs ?? 0).toBe(0);
    } finally {
      base.close();
    }
  });

  it('reports its progress up to every record, and hands the tab back between batches', async () => {
    const base = await memoryBase();
    try {
      const records = Array.from({ length: MASS_BATCH + 10 }, (_, i) => ({ k: i }));
      const seen: string[] = [];
      const steps = new Set<string>();
      await writeMass(base, [{ key: 'array:people', records, mapping: { k: on('id') }, labelTemplate: '{k}' }], { noLabel: '?', included: new Set(['array:people']) },
        (phase, done, total, detail) => (detail ? steps.add(detail.step) : seen.push(`${phase}:${done}/${total}`)));
      expect(seen).toEqual(['elements:0/10010', 'elements:10000/10010', 'elements:10010/10010', 'finishing:10010/10010', 'done:10010/10010']);
      // The engine's steps while it finishes: the last batch written, then its indexes
      expect([...steps].slice(0, 2)).toEqual(['write', 'index']);
      expect((await base.stats()).collections[IMPORTED_ELEMENTS]?.docs).toBe(MASS_BATCH + 10);
    } finally {
      base.close();
    }
  });
});

describe('a referential (sites, with coordinates)', () => {
  // Like the ANFR sites: one row per transmitter, a few operators and technologies, coordinates in one field
  const ops = ['ORANGE', 'SFR', 'FREE MOBILE', 'BOUYGUES TELECOM'];
  const sites: MassTable = {
    key: 'array:sites',
    records: Array.from({ length: 3000 }, (_, i) => ({
      id: i + 1,
      operateur: ops[i % 4],
      systeme: ['LTE 800', 'GSM 900', '5G NR 3500'][i % 3],
      sup_id: String(20000 + Math.floor(i / 3)),
      station: `00${String(32750000 + Math.floor(i / 3))}`,
      commune: `Commune ${Math.floor(i / 9)}`,
      hauteur: `${(i % 40) + 0.5}`,
      coordonnees: `${(45 + (i % 100) / 100).toFixed(4)} , ${(3 + (i % 70) / 100).toFixed(4)}`,
    })),
    mapping: {
      id: on('id'),
      operateur: on('property'),
      systeme: on('property'),
      sup_id: on('number'),
      station: on('property'),
      commune: on('property'),
      hauteur: on('number'),
      coordonnees: on('latlng'),
    },
    labelTemplate: '{station} {systeme}',
  };

  it('searches the fields that tell records apart, identifiers kept as text', () => {
    expect(searchableFields(sites).map((f) => f.propKey).sort()).toEqual(['commune', 'station', 'sup_id']);
    expect(textPaths(['sup_id', 'commune', 'sup_id'])).toEqual(['label', 'properties.commune', 'properties.sup_id']);
  });

  it('places each site on the map, finds it by its support number or commune, then widens the search at a second import', async () => {
    const base = await memoryBase();
    try {
      const r = await writeMass(base, [sites], { noLabel: '?', included: new Set(['array:sites']) });
      expect(r.counts.geo).toBe(3000);
      const one = (await base.get(IMPORTED_ELEMENTS, 'sites#1')) as unknown as ImportedElement & { properties: Record<string, unknown> };
      expect(one.geo).toEqual({ lat: 45, lng: 3 });
      expect(one.properties.coordonnees).toBeUndefined();
      expect(one.properties.sup_id).toBe('20000');
      expect(one.properties.hauteur).toBe(0.5);
      const near = await base.gridCount(IMPORTED_ELEMENTS, GEO_INDEX, { minX: 2.99, minY: 44.99, maxX: 3.001, maxY: 45.001 }, { cols: 1, rows: 1 });
      expect(near.total).toBeGreaterThan(0);
      const search = (base as unknown as { search(c: string, n: string, t: string, q?: object): Promise<{ docs: { id: string }[] }> }).search.bind(base);
      expect((await search(IMPORTED_ELEMENTS, IMPORTED_TEXT, '20001')).docs.map((d) => d.id)).toEqual(['sites#4', 'sites#5', 'sites#6']);
      expect((await search(IMPORTED_ELEMENTS, IMPORTED_TEXT, 'commune 3')).docs.length).toBeGreaterThan(0);
      expect((await search(IMPORTED_ELEMENTS, IMPORTED_TEXT, 'orange')).docs).toEqual([]);

      // A second table bringing another searchable field: the index is rebuilt over the whole mass
      const extra: MassTable = { key: 'array:abonnes', records: Array.from({ length: 200 }, (_, i) => ({ nom: `Dupont${i}` })), mapping: { nom: on('property') }, labelTemplate: 'Abonné' };
      const phases: string[] = [];
      await writeMass(base, [extra], { noLabel: '?', included: new Set(['array:abonnes']) }, (phase) => phases.push(phase));
      expect(phases[0]).toBe('index');
      expect((await search(IMPORTED_ELEMENTS, IMPORTED_TEXT, 'dupont199')).docs.length).toBe(1);
      expect((await search(IMPORTED_ELEMENTS, IMPORTED_TEXT, '20001')).docs.length).toBe(3);
      const info = (await base.collections()).find((c) => c.name === IMPORTED_ELEMENTS)!;
      expect(info.indexes.find((x) => x.kind === 'text')).toMatchObject({ paths: ['label', 'properties.commune', 'properties.nom', 'properties.station', 'properties.sup_id'] });
      // Facets: the operator and the technology, few values, not searched; a word of theirs filters
      const [facets] = await base.getMany('importedMeta', ['facets']);
      expect(Object.keys((facets as unknown as { fields: Record<string, string[]> }).fields).sort()).toEqual(['operateur', 'systeme']);
      const { searchImported } = await import('./importedPromotion');
      const orange = await searchImported(base as never, 'commune 3 orange', 100);
      expect(orange.length).toBeGreaterThan(0);
      for (const h of orange) expect(((await base.get(IMPORTED_ELEMENTS, h.id)) as unknown as { properties: { operateur: string } }).properties.operateur).toBe('ORANGE');
      const fiveG = await searchImported(base as never, '5g commune 3', 100);
      expect(fiveG.length).toBeGreaterThan(0);
      for (const h of fiveG) expect(((await base.get(IMPORTED_ELEMENTS, h.id)) as unknown as { properties: { systeme: string } }).properties.systeme).toBe('5G NR 3500');
      // Without facets the same words found nothing (operator and technology are not in the text index)
      expect((await search(IMPORTED_ELEMENTS, IMPORTED_TEXT, 'commune 3 orange')).docs).toEqual([]);
      // Digits stay words of the text (an identifier), whatever the facets
      expect((await searchImported(base as never, '20001', 10)).length).toBe(3);

      // The same fields again: nothing rebuilt
      const again: string[] = [];
      await writeMass(base, [{ ...extra, key: 'array:abonnes2' }], { noLabel: '?', included: new Set(['array:abonnes2']) }, (phase) => again.push(phase));
      expect(again).not.toContain('index');
    } finally {
      base.close();
    }
  });
});

describe('a word with two meanings', () => {
  it('a value of a facet that is also in the text keeps its meaning as text, and the filters are told', async () => {
    const ops = ['ORANGE', 'SFR', 'FREE MOBILE'];
    const sites: MassTable = {
      key: 'array:sites',
      records: Array.from({ length: 300 }, (_, i) => ({
        commune: i % 100 === 0 ? 'Orange' : `Ville ${i % 100}`,
        cp: i % 100 === 0 ? '84100' : String(10000 + (i % 100)),
        operateur: ops[Math.floor(i / 100)],
        statut: 'En service',
      })),
      mapping: { commune: on('property'), cp: on('property'), operateur: on('property'), statut: on('property') },
      labelTemplate: '{commune} {operateur}',
    };
    const base = await memoryBase();
    try {
      await writeMass(base, [sites], { noLabel: '?', included: new Set(['array:sites']) });
      const { searchImportedWithFilters } = await import('./importedPromotion');
      const props = async (id: string) => ((await base.get(IMPORTED_ELEMENTS, id)) as unknown as { properties: Record<string, string> }).properties;
      // The town of Orange: its three sites, whatever their operator
      const town = await searchImportedWithFilters(base as never, 'orange 84100', 50);
      expect(town.hits.length).toBe(3);
      // One read at a time: the engine's cache serves one read at once (the Worker queues them)
      const operators = new Set<string>();
      for (const h of town.hits) operators.add((await props(h.id)).operateur);
      expect(operators).toEqual(new Set(ops));
      expect(town.filters).toEqual([{ word: 'orange', fields: ['operateur'] }]);
      // Elsewhere, the operator
      const op = await searchImportedWithFilters(base as never, 'ville 7 orange', 50);
      expect(op.hits.length).toBeGreaterThan(0);
      for (const h of op.hits) expect((await props(h.id)).operateur).toBe('ORANGE');
      // A short common word of a facet's value is no filter
      const en = await searchImportedWithFilters(base as never, 'ville 7 en', 50);
      expect(en.filters).toEqual([]);
    } finally {
      base.close();
    }
  });
});

describe('metadata of the imported elements', () => {
  it('fields mapped as source and notes are metadata, as on the canvas, and stay so in the graph', async () => {
    const table: MassTable = {
      key: 'array:fiches',
      records: [{ nom: 'Alice', ref: 'PV 12', obs: 'vue à Lyon', note: 'à revoir' }, { nom: 'Bob' }],
      mapping: { nom: on('property'), ref: on('source'), obs: on('notes'), note: on('notes') },
      labelTemplate: '{nom}',
    };
    const base = await memoryBase();
    try {
      await writeMass(base, [table], { noLabel: '?', included: new Set(['array:fiches']), source: 'fiches.json' });
      const docs = (await base.scan(IMPORTED_ELEMENTS, { limit: 10 })).docs as unknown as ImportedElement[];
      const alice = docs.find((d) => d.label === 'Alice')!;
      const bob = docs.find((d) => d.label === 'Bob')!;
      expect(alice.source).toBe('PV 12');
      expect(alice.notes).toBe('**obs** : vue à Lyon\n\n**note** : à revoir');
      expect(alice.properties).toEqual({ nom: 'Alice' });
      expect(bob.source).toBe('fiches.json'); // the import's source, when no field gives one
      expect(bob.notes).toBeUndefined();
      // Added to the graph: the element's source and notes, not properties
      const { promoteImported } = await import('./importedPromotion');
      const made: Record<string, unknown>[] = [];
      const store = {
        elements: [], links: [],
        createElement: async (label: string, position: unknown, options: Record<string, unknown> = {}) => { const el = { id: `e${made.length}`, label, position, ...options }; made.push(el); return el as never; },
        createLinks: () => [],
      };
      await promoteImported(store as never, DOSSIER_LAKE, base as never, { id: alice.id, label: 'Alice', kind: null }, [], { x: 0, y: 0 });
      expect(made[0]).toMatchObject({ source: 'PV 12', notes: '**obs** : vue à Lyon\n\n**note** : à revoir' });
      expect((made[0]!.properties as { key: string }[]).map((p) => p.key)).toEqual(['DataLake', 'nom']);
    } finally {
      base.close();
    }
  });
});
