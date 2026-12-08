import { describe, expect, it } from 'vitest';
import { IMPORTED_LINKS } from '../db/importedData';
import { importedContactTypes, TYPES_BUDGET, TYPES_PER_CONTACT } from './importedPromotion';

/** A base whose links from `o` to each contact are given by their types (null: none). */
function base(links: Record<string, (string | null)[]>) {
  const docs = new Map<string, Record<string, unknown>>();
  const byContact = new Map<string, string[]>();
  for (const [c, types] of Object.entries(links)) {
    byContact.set(c, types.map((type, i) => {
      const id = `${c}:${i}`;
      docs.set(id, { id, fromId: i % 2 ? c : 'o', toId: i % 2 ? 'o' : c, ...(type ? { type } : { label: 'texte' }) });
      return id;
    }));
  }
  return {
    collections: async () => [{ name: IMPORTED_LINKS }] as never,
    edgesAmong: async (_: string, ids: string[]) => byContact.get(ids[1]!) ?? [],
    getMany: async (_: string, ids: string[]) => ids.map((id) => (docs.get(id) ?? null) as never),
  };
}

async function read(links: Record<string, (string | null)[]>) {
  const out: Record<string, { names: string[]; partial: boolean }> = {};
  await importedContactTypes(base(links), 'o', Object.keys(links), null, (id, names, partial) => {
    out[id] = { names, partial };
  });
  return out;
}

describe('importedContactTypes', () => {
  it('names the types of each contact, the most frequent first, a link without type by its label', async () => {
    expect(await read({ a: ['sms', 'appel', 'appel', null] })).toEqual({ a: { names: ['appel', 'sms', 'texte'], partial: false } });
  });

  it('says a contact read on a sample only is partial', async () => {
    const many = Array.from({ length: TYPES_PER_CONTACT + 5 }, (_, i) => (i === TYPES_PER_CONTACT + 4 ? 'rare' : 'appel'));
    const r = await read({ a: many });
    expect(r.a).toEqual({ names: ['appel'], partial: true });
  });

  it('past the budget, the contacts left get no type, said partial', async () => {
    const full = Array.from({ length: TYPES_PER_CONTACT }, () => 'appel');
    const links: Record<string, string[]> = {};
    const fill = Math.ceil(TYPES_BUDGET / TYPES_PER_CONTACT);
    for (let i = 0; i < fill + 1; i++) links[`c${i}`] = full;
    const r = await read(links);
    expect(r.c0).toEqual({ names: ['appel'], partial: false });
    expect(r[`c${fill}`]).toEqual({ names: [], partial: true });
  });
});
