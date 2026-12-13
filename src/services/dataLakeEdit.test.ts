// Corrections by hand on the DataLake (dataLakeEdit.ts): the value of origin kept the first time,
// dropped when set back; many elements corrected page by page and given back what they had.
import { describe, it, expect } from 'vitest';
import { IMPORTED_META, STATS_DOC, TAGS_DOC } from '../db/importedData';
import type { Element } from '../types';
import { bulkEdit, copyUpdate, corrected, editElement, keepCorrections, propertyField, restoredField, tracesOf, undoBulkEdit, undoElementEdit, type Doc } from './dataLakeEdit';

function memoryBase(docs: Doc[], meta?: Doc[]) {
  const rows = new Map(docs.map((d) => [d.id, d]));
  // The list of tags and the like: a collection of its own, there only when `meta` is given
  const metaRows = new Map((meta ?? []).map((d) => [d.id, d]));
  const of = (c: string) => (c === IMPORTED_META ? metaRows : rows);
  return {
    rows,
    metaRows,
    collections: async () => (meta ? [{ name: IMPORTED_META }] : []),
    getMany: async (c: string, ids: string[]) => ids.map((id) => of(c).get(id) ?? null),
    putMany: async (c: string, put: Doc[]) => {
      for (const d of put) of(c).set(d.id, d);
    },
    // As NeuroneDB: written only if the documents expected are still as read
    writeMany: async (ops: { collection: string; put?: Doc[]; expect?: { id: string; doc: Doc | null }[] }[]) => {
      for (const op of ops) for (const e of op.expect ?? []) {
        if (JSON.stringify(of(op.collection).get(e.id) ?? null) !== JSON.stringify(e.doc)) throw Object.assign(new Error('conflict'), { code: 'CONFLICT' });
      }
      for (const op of ops) for (const d of op.put ?? []) of(op.collection).set(d.id, d);
    },
  } as unknown as { rows: Map<string, Doc>; metaRows: Map<string, Doc> } & Parameters<typeof editElement>[0];
}

describe('corrected', () => {
  const doc: Doc = { id: 'a', label: 'Dupont', kind: 'Personne', properties: { ville: 'Lyon', age: 40 } };

  it('keeps the value of origin of each field changed, and the date of the correction', () => {
    const after = corrected(doc, new Map<string, unknown>([['label', 'Dupond'], [propertyField('ville'), 'Lille'], [propertyField('tel'), '0600']]), 10);
    expect(after.label).toBe('Dupond');
    expect(after.properties).toEqual({ ville: 'Lille', age: 40, tel: '0600' });
    expect(tracesOf(after)).toEqual({
      label: { before: 'Dupont', at: 10 },
      'properties.ville': { before: 'Lyon', at: 10 },
      'properties.tel': { before: null, absent: true, at: 10 },
    });
    // The row itself untouched
    expect(doc.label).toBe('Dupont');
  });

  it('keeps the first value of origin through several corrections, drops it once set back', () => {
    const once = corrected(doc, new Map([['label', 'Dupond']]), 10);
    const twice = corrected(once, new Map([['label', 'Durand']]), 20);
    expect(tracesOf(twice).label).toEqual({ before: 'Dupont', at: 20 });
    const back = corrected(twice, new Map([['label', 'Dupont']]), 30);
    expect(tracesOf(back)).toEqual({});
    expect(back.edited).toBeUndefined();
  });

  it('removes a field given an empty value; a property added then removed leaves no trace', () => {
    const removed = corrected(doc, new Map<string, unknown>([[propertyField('age'), '']]), 10);
    expect(removed.properties).toEqual({ ville: 'Lyon' });
    expect(tracesOf(removed)['properties.age']).toEqual({ before: 40, at: 10 });
    const added = corrected(doc, new Map<string, unknown>([[propertyField('tel'), '06']]), 10);
    expect(tracesOf(corrected(added, new Map<string, unknown>([[propertyField('tel'), undefined]]), 20))).toEqual({});
  });

  it('gives the same row back when nothing changes', () => {
    expect(corrected(doc, new Map([['label', 'Dupont']]), 10)).toBe(doc);
  });
});

describe('keepCorrections', () => {
  const origin: Doc = { id: 'a', label: 'Dupont', kind: 'Personne', properties: { ville: 'Lyon', age: 40, tel: '0600' } };
  // Corrected by hand: label and city changed, phone removed, a note added
  const old = corrected(origin, new Map<string, unknown>([
    ['label', 'Dupond'], [propertyField('ville'), 'Lille'], [propertyField('tel'), ''], ['notes', 'vu au guichet'],
  ]), 10);

  it('keeps each corrected value over the one written again, which becomes its value of origin', () => {
    const written: Doc = { id: 'a', label: 'DUPONT', kind: 'Personne', properties: { ville: 'Lyon 3e', age: 41, tel: '0600' } };
    const out = keepCorrections(old, written, written, false);
    expect(out.label).toBe('Dupond');
    expect(out.notes).toBe('vu au guichet');
    // Not corrected: the new reading wins
    expect(out.properties).toEqual({ ville: 'Lille', age: 41 });
    expect(tracesOf(out)).toEqual({
      label: { before: 'DUPONT', at: 10 },
      'properties.ville': { before: 'Lyon 3e', at: 10 },
      'properties.tel': { before: '0600', at: 10 },
      notes: { before: null, absent: true, at: 10 },
    });
  });

  it('drops the trace of a field the writer now gives as corrected', () => {
    const written: Doc = { id: 'a', label: 'Dupond', properties: { ville: 'Lille' } };
    const out = keepCorrections(old, written, written, false);
    // The phone, absent from the new reading as from the correction: no trace either
    expect(Object.keys(tracesOf(out)).sort()).toEqual(['notes']);
    expect(out.properties).toEqual({ ville: 'Lille' });
  });

  it('with properties merged, a property the writer does not give again keeps its value of origin', () => {
    const written: Doc = { id: 'a', label: 'Dupont', properties: { age: 41 } };
    const merged: Doc = { ...written, properties: { ...(old.properties as object), age: 41 } };
    const out = keepCorrections(old, written, merged, true);
    expect(out.properties).toEqual({ ville: 'Lille', age: 41 });
    expect(tracesOf(out)['properties.ville']).toEqual({ before: 'Lyon', at: 10 });
    expect(tracesOf(out)['properties.tel']).toEqual({ before: '0600', at: 10 });
  });

  it('gives the row written as it is when nothing was corrected', () => {
    const written: Doc = { id: 'a', label: 'X' };
    expect(keepCorrections(origin, written, written, false)).toBe(written);
  });
});

describe('restoredField (undo of a correction)', () => {
  const origin: Doc = { id: 'a', label: 'Dupont', properties: { ville: 'Lyon' } };
  const was = (doc: Doc, field: string) => ({ value: field === 'label' ? doc.label : (doc.properties as Record<string, unknown>)[field.slice(11)], trace: tracesOf(doc)[field] });

  it('gives back the value of before when nothing came since', () => {
    const after = corrected(origin, new Map([['label', 'Dupond']]), 10);
    const back = restoredField(after, 'label', was(origin, 'label'));
    expect(back.label).toBe('Dupont');
    expect(tracesOf(back)).toEqual({});
  });

  it('after a re-analysis, a field not corrected before takes its value of origin as it is now', () => {
    const after = corrected(origin, new Map([['label', 'Dupond']]), 10);
    const written: Doc = { id: 'a', label: 'DUPONT', properties: { ville: 'Lyon' } };
    const reread = keepCorrections(after, written, written, false);
    const back = restoredField(reread, 'label', was(origin, 'label'));
    expect(back.label).toBe('DUPONT');
    expect(tracesOf(back)).toEqual({});
  });

  it('a correction over a correction: the first comes back, with the value of origin as it is now', () => {
    const once = corrected(origin, new Map([[propertyField('ville'), 'Lille']]), 10);
    const twice = corrected(once, new Map([[propertyField('ville'), 'Lens']]), 20);
    const written: Doc = { id: 'a', label: 'Dupont', properties: { ville: 'Lyon 3e' } };
    const reread = keepCorrections(twice, written, written, false);
    const back = restoredField(reread, 'properties.ville', was(once, 'properties.ville'));
    expect((back.properties as Record<string, unknown>).ville).toBe('Lille');
    expect(tracesOf(back)['properties.ville']).toEqual({ before: 'Lyon 3e', at: 10 });
  });
});

describe('bulkEdit', () => {
  it('corrects every element found page by page, then gives each back its value and trace of before', async () => {
    const docs: Doc[] = Array.from({ length: 12_000 }, (_, i) => ({ id: `e${i}`, label: `E ${i}`, properties: i % 2 === 0 ? { statut: 'brut' } : {} }));
    // One already corrected before: its trace of origin comes back as it was
    docs[0] = corrected(docs[0]!, new Map([[propertyField('statut'), 'relu']]), 5);
    const base = memoryBase(docs);
    const ids = docs.map((d) => d.id).concat(['absent']);
    const seen: number[] = [];
    const undo = await bulkEdit(base, ids, { kind: 'setProperty', key: 'statut', value: 'vérifié' }, 50, (n) => seen.push(n));
    expect(seen).toEqual([5000, 10000, 12001]);
    expect(undo.ids).toHaveLength(12_000);
    expect(base.rows.get('e1')!.properties).toEqual({ statut: 'vérifié' });
    expect(tracesOf(base.rows.get('e1'))['properties.statut']).toEqual({ before: null, absent: true, at: 50 });
    expect(tracesOf(base.rows.get('e0'))['properties.statut']).toEqual({ before: 'brut', at: 50 });
    await undoBulkEdit(base, undo);
    expect(base.rows.get('e1')!.properties).toEqual({});
    expect(tracesOf(base.rows.get('e1'))).toEqual({});
    expect(base.rows.get('e2')!.properties).toEqual({ statut: 'brut' });
    expect(base.rows.get('e0')!.properties).toEqual({ statut: 'relu' });
    expect(tracesOf(base.rows.get('e0'))['properties.statut']).toEqual({ before: 'brut', at: 5 });
  });

  it('gives a tag, or removes a property, leaving those already so untouched', async () => {
    const base = memoryBase([{ id: 'a', kind: 'Site' }, { id: 'b', kind: 'Antenne', properties: { x: 1 } }]);
    const tagged = await bulkEdit(base, ['a', 'b'], { kind: 'setTag', tag: 'Site' }, 1);
    expect(tagged.ids).toEqual(['b']);
    expect(base.rows.get('b')!.kind).toBe('Site');
    const removed = await bulkEdit(base, ['a', 'b'], { kind: 'removeProperty', key: 'x' }, 2);
    expect(removed.ids).toEqual(['b']);
    expect(base.rows.get('b')!.properties).toEqual({});
  });
});

describe('time of the write and dossier of the correction (docs/datalake-commun-v1.md §3.1)', () => {
  const origin: Doc = { id: 'a', label: 'Dupont', properties: { ville: 'Lyon' } };

  it('a correction stamps the row with the time of the write, its trace with the dossier it came from', () => {
    const after = corrected(origin, new Map([['label', 'Dupond']]), 10, 'D1', 99);
    expect(after.rev).toBe(99);
    expect(tracesOf(after).label).toEqual({ before: 'Dupont', at: 10, dossierId: 'D1' });
    // Out of a dossier: no dossier kept; nothing changed: no write, no time
    expect(tracesOf(corrected(origin, new Map([['label', 'Dupond']]), 10)).label).toEqual({ before: 'Dupont', at: 10 });
    expect(corrected(origin, new Map([['label', 'Dupont']]), 10, 'D1', 99)).toBe(origin);
    // Corrected again from another dossier: the last one named
    expect(tracesOf(corrected(after, new Map([['label', 'Durand']]), 20, 'D2', 120)).label).toEqual({ before: 'Dupont', at: 20, dossierId: 'D2' });
  });

  it('a re-analysis and an undo keep the dossier of the correction; the undo stamps the row', async () => {
    const once = corrected(origin, new Map([['label', 'Dupond']]), 10, 'D1');
    const twice = corrected(once, new Map([['label', 'Durand']]), 20, 'D2');
    const written: Doc = { id: 'a', label: 'DUPONT', properties: { ville: 'Lyon' } };
    const reread = keepCorrections(twice, written, written, false);
    expect(tracesOf(reread).label).toEqual({ before: 'DUPONT', at: 20, dossierId: 'D2' });
    const back = restoredField(reread, 'label', { value: once.label, trace: tracesOf(once).label }, 300);
    expect(back.label).toBe('Dupond');
    expect(tracesOf(back).label).toEqual({ before: 'DUPONT', at: 10, dossierId: 'D1' });
    expect(back.rev).toBe(300);
    // Through the base: the bulk correction names its dossier and stamps each row written
    const base = memoryBase([{ id: 'b', label: 'B', properties: {} }]);
    const t0 = Date.now();
    await bulkEdit(base, ['b'], { kind: 'setTag', tag: 'Personne' }, 40, undefined, 'D3');
    expect(tracesOf(base.rows.get('b')).kind).toEqual({ before: null, absent: true, at: 40, dossierId: 'D3' });
    expect(base.rows.get('b')!.rev as number).toBeGreaterThanOrEqual(t0);
  });
});

describe('copyUpdate', () => {
  const el = { id: 'g1', label: 'Dupont', tags: ['Personne', 'Suspect'], source: '', notes: '', geo: null, properties: [{ key: 'ville', value: 'Lyon', type: 'text' }, { key: 'note', value: 'x', type: 'text' }] } as unknown as Element;

  it('carries the fields corrected to the graph copy: label, tag replaced among its tags, place, properties changed', () => {
    const before: Doc = { id: 'a', label: 'Dupont', kind: 'Personne', properties: { ville: 'Lyon' } };
    const after: Doc = { id: 'a', label: 'Dupond', kind: 'Témoin', geo: { lat: 45, lng: 4 }, properties: { ville: 'Lille', age: 3 } };
    const u = copyUpdate(el, before, after, ['label', 'kind', 'geo', 'properties.ville', 'properties.age', 't'])!;
    expect(u.after.label).toBe('Dupond');
    expect(u.after.tags).toEqual(['Suspect', 'Témoin']);
    expect(u.after.geo).toEqual({ type: 'point', lat: 45, lng: 4 });
    expect(u.after.properties).toEqual([{ key: 'note', value: 'x', type: 'text' }, { key: 'ville', value: 'Lille', type: 'text' }, { key: 'age', value: 3, type: 'number' }]);
    expect(u.before).toEqual({ label: 'Dupont', tags: ['Personne', 'Suspect'], geo: null, properties: el.properties });
  });

  it('gives nothing for a date only (not copied to the graph)', () => {
    expect(copyUpdate(el, { id: 'a' }, { id: 'a', t: 1 }, ['t'])).toBeNull();
  });
});

describe('the list of tags (TAGS_DOC) follows the corrections', () => {
  const tagsOf = (b: { metaRows: Map<string, Doc> }) => (b.metaRows.get(TAGS_DOC) as unknown as { list: string[] }).list;

  it('adds the tag a correction or a bulk correction sets, in the write of the rows, and never removes one', async () => {
    const base = memoryBase([{ id: 'a', kind: 'Personne' }, { id: 'b', kind: 'Personne' }], [{ id: TAGS_DOC, list: ['Personne'] }]);
    const done = await editElement(base, 'a', new Map([['kind', 'Site']]), 1);
    expect(tagsOf(base)).toEqual(['Personne', 'Site']);
    const undone = await undoElementEdit(base, 'a', done!.before, ['kind']);
    expect(undone).toBe(true);
    expect(base.rows.get('a')!.kind).toBe('Personne');
    // Undone: the tag stays
    expect(tagsOf(base)).toEqual(['Personne', 'Site']);
    const undo = await bulkEdit(base, ['a', 'b'], { kind: 'setTag', tag: 'Relais' }, 2);
    expect(tagsOf(base)).toEqual(['Personne', 'Site', 'Relais']);
    await undoBulkEdit(base, undo);
    expect(tagsOf(base)).toEqual(['Personne', 'Site', 'Relais']);
    // A tag already listed: the list is not written again
    const before = base.metaRows.get(TAGS_DOC);
    await editElement(base, 'b', new Map([['kind', 'Site']]), 3);
    expect(base.metaRows.get(TAGS_DOC)).toBe(before);
  });

  it('reads again on a conflict over the list, and adds to what the other write brought', async () => {
    const base = memoryBase([{ id: 'a', kind: 'Personne' }], [{ id: TAGS_DOC, list: ['Personne'] }]);
    const real = base.writeMany.bind(base);
    let first = true;
    (base as unknown as { writeMany: typeof base.writeMany }).writeMany = async (ops) => {
      if (first) {
        first = false;
        // Another writer lists a tag between the read and the write
        base.metaRows.set(TAGS_DOC, { id: TAGS_DOC, list: ['Personne', 'Lieu'] });
      }
      return real(ops);
    };
    await editElement(base, 'a', new Map([['kind', 'Site']]), 1);
    expect(tagsOf(base)).toEqual(['Personne', 'Lieu', 'Site']);
    expect(base.rows.get('a')!.kind).toBe('Site');
  });

  it('adds nothing, and fails nothing, when the base has no list or no meta collection', async () => {
    const none = memoryBase([{ id: 'a', kind: 'Personne' }]);
    await editElement(none, 'a', new Map([['kind', 'Site']]), 1);
    expect(none.rows.get('a')!.kind).toBe('Site');
    expect(none.metaRows.size).toBe(0);
    const empty = memoryBase([{ id: 'a', kind: 'Personne' }], []);
    await bulkEdit(empty, ['a'], { kind: 'setTag', tag: 'Site' }, 1);
    expect(empty.metaRows.size).toBe(0);
  });

  it('makes the list from the statistics\' tags when the base has none yet, never from the new tag alone', async () => {
    const base = memoryBase([{ id: 'a', kind: 'Personne' }], [{ id: STATS_DOC, tags: [{ tag: 'Personne', count: 1 }, { tag: 'Lieu', count: 3 }] }]);
    await editElement(base, 'a', new Map([['kind', 'Site']]), 1);
    expect(tagsOf(base)).toEqual(['Personne', 'Lieu', 'Site']);
  });
});
