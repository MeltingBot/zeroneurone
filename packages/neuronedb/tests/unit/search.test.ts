// Recherche plein texte (search) contre le modèle logique : mots, débuts de mots, accents et
// majuscules, tableaux de textes, pagination, à travers tout le cycle de vie.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { Engine, type Doc, type EngineOptions } from '../../src/engine';
import { tokenize } from '../../src/indexes/fulltext/tokenize';
import { MemoryDir } from '../../src/storage/fs';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 31 + 2) & 0xff);
const WORDS = ['Dupont', 'Durand', 'société', 'Société', 'véhicule', 'Vehicule', 'rendez-vous', 'Marseille', 'livraison', 'Ötzi', 'nuit', 'dépôt', 'dupe'];

function doc(rng: () => number, id: string): Doc {
  const pick = () => WORDS[randInt(rng, WORDS.length)]!;
  const d: Doc = { id, label: `${pick()} ${pick()}` };
  if (randInt(rng, 2) === 0) d.notes = `Note : ${pick()}, ${pick()} et ${pick()}.`;
  if (randInt(rng, 3) === 0) d.alias = [pick(), pick()];
  return d;
}

function modelSearch(model: Map<string, Doc>, text: string, prefix = true): string[] {
  const terms = tokenize(text);
  if (terms.length === 0) return [];
  const last = terms[terms.length - 1]!;
  const pre = prefix && last.length >= 2;
  const exact = pre ? terms.slice(0, -1) : terms;
  return [...model.values()]
    .filter((d) => {
      const words = tokenize([d.label, d.notes, ...((d.alias as string[] | undefined) ?? [])].filter((x) => typeof x === 'string').join(' '));
      return exact.every((t) => words.includes(t)) && (!pre || words.some((w) => w.startsWith(last)));
    })
    .map((d) => d.id)
    .sort();
}

async function searchAll(db: Engine, text: string, limit: number, prefix = true): Promise<string[]> {
  const out: string[] = [];
  let after: string | null = null;
  do {
    const page: { docs: Doc[]; next: string | null } = await db.search('c', 'texte', text, { limit, after, prefix });
    out.push(...page.docs.map((d) => d.id));
    after = page.next;
  } while (after !== null);
  return out;
}

async function expectModel(db: Engine, model: Map<string, Doc>): Promise<void> {
  const queries: [string, boolean][] = [
    ['dupont', true],
    ['SOCIETE', true],
    ['véhicule marseille', true],
    ['du', true], // début de mot : dupont, durand, dupe
    ['rendez vous', false],
    ['ötzi', false],
    ['dep', true], // dépôt, sans accent
    ['inconnu', true],
    ['   ', true],
  ];
  for (const [q, prefix] of queries) {
    // Ordre : par id, ou par (mot, id) quand le début de mot mène ; un document peut alors ressortir d'une page à l'autre.
    const got = await searchAll(db, q, 7, prefix);
    expect([...new Set(got)].sort(), `« ${q} »`).toEqual(modelSearch(model, q, prefix));
  }
}

describe('search', () => {
  for (const key of [null, KEY]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : identique au modèle à travers tout le cycle de vie`, async () => {
      const rng = createRng('search', key === null ? 'clair' : 'clé');
      const dir = new MemoryDir();
      const opts: EngineOptions = { key, blockBytes: 256, cacheBytes: 16_384, deltaMaxRows: 80, maxSegments: 3, bulkChunkDocs: 250 };
      let db = await Engine.open(dir, opts);
      await db.ensureCollection('c');
      await db.ensureTextIndex('c', 'texte', ['label', 'notes', 'alias']);
      const model = new Map<string, Doc>();
      const base = Array.from({ length: 700 }, (_, i) => doc(rng, `d${String((i * 37) % 700).padStart(3, '0')}-${i}`));
      const l = await db.bulkLoad('c');
      await l.add(base);
      await l.commit();
      for (const d of base) model.set(d.id, d);
      await expectModel(db, model);
      let fresh = 0;
      for (let round = 0; round < 6; round++) {
        const ids = [...model.keys()];
        const puts = [...Array.from({ length: 40 }, () => doc(rng, `n${fresh++}`)), ...Array.from({ length: 30 }, () => doc(rng, ids[randInt(rng, ids.length)]!))];
        await db.putMany('c', puts);
        for (const d of puts) model.set(d.id, d);
        const now = [...model.keys()];
        const dels = Array.from({ length: 20 }, () => now[randInt(rng, now.length)]!);
        await db.deleteMany('c', dels);
        for (const id of dels) model.delete(id);
        await expectModel(db, model);
        if (round % 2 === 1) {
          db.close();
          db = await Engine.open(dir, opts);
          await expectModel(db, model);
        }
      }
      await db.compact('c');
      await expectModel(db, model);
      db.close();
    }, 60_000); // blocs de 256 octets et petit cache : beaucoup de déchiffrements
  }

  it('déclaration : index déclaré après les données ; erreurs', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.putMany('c', [{ id: 'a', label: 'Émilie Dupont' }, { id: 'b', label: 'Zoé' }]);
    await db.flush();
    await db.ensureTextIndex('c', 'texte', ['label']);
    expect((await db.search('c', 'texte', 'emilie')).docs.map((d) => d.id)).toEqual(['a']);
    await expect(db.ensureTextIndex('c', 'texte', ['autre'])).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureTextIndex('c', 'x', [])).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.search('c', 'absent', 'a')).rejects.toMatchObject({ code: 'INVALID' });
    // Un mot très fréquent : lu en flux, page par page (jamais de refus), dans l'ordre des ids.
    await db.putMany('c', Array.from({ length: 50 }, (_, i) => ({ id: `f${String(i).padStart(2, '0')}`, label: 'fréquent rare' + (i < 3 ? ' unique' : '') })));
    await db.flush();
    const p1 = await db.search('c', 'texte', 'frequent', { limit: 20, prefix: false });
    expect(p1.docs.map((d) => d.id)).toEqual(Array.from({ length: 20 }, (_, i) => `f${String(i).padStart(2, '0')}`));
    const p2 = await db.search('c', 'texte', 'frequent', { limit: 40, prefix: false, after: p1.next });
    expect(p2.docs).toHaveLength(30);
    expect(p2.next).toBeNull();
    expect((await db.search('c', 'texte', 'frequent unique', { prefix: false })).docs.map((d) => d.id)).toEqual(['f00', 'f01', 'f02']); // le plus rare mène
    db.close();
  });
  it('dropIndex retire un index plein texte ; redéclaré sur d\'autres champs, il répond sur eux, segments et delta, après réouverture', async () => {
    const dir = new MemoryDir();
    let db = await Engine.open(dir, { deltaMaxRows: 1000 });
    await db.ensureCollection('c');
    await db.ensureTextIndex('c', 'texte', ['label']);
    await db.putMany('c', [{ id: 'a', label: 'Site A', p: { commune: 'Vendat' } }, { id: 'b', label: 'Site B', p: { commune: 'Rennes' } }]);
    await db.flush();
    await db.putMany('c', [{ id: 'c', label: 'Site C', p: { commune: 'Vendat' } }]);
    expect((await db.search('c', 'texte', 'vendat')).docs).toEqual([]);
    await expect(db.ensureTextIndex('c', 'texte', ['label', 'p.commune'])).rejects.toMatchObject({ code: 'INVALID' });
    const before = (await dir.list()).length;
    expect(await db.dropIndex('c', 'texte', { kind: 'text' })).toBe(true);
    expect(await db.dropIndex('c', 'texte', { kind: 'text' })).toBe(false);
    expect((await dir.list()).length).toBeLessThan(before);
    await expect(db.search('c', 'texte', 'site')).rejects.toMatchObject({ code: 'INVALID' });
    await db.ensureTextIndex('c', 'texte', ['label', 'p.commune']);
    expect((await db.search('c', 'texte', 'vendat')).docs.map((d) => d.id)).toEqual(['a', 'c']);
    expect((await db.search('c', 'texte', 'site b')).docs.map((d) => d.id)).toEqual(['b']);
    db.close();
    db = await Engine.open(dir);
    expect((await db.search('c', 'texte', 'vend')).docs.map((d) => d.id)).toEqual(['a', 'c']);
    db.close();
  });
});

describe('search classé (rank, BM25)', () => {
  async function base(docs: Doc[], flushed = true): Promise<Engine> {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 100_000 });
    await db.ensureCollection('c');
    await db.ensureTextIndex('c', 't', ['label']);
    for (let i = 0; i < docs.length; i += 5000) await db.putMany('c', docs.slice(i, i + 5000));
    if (flushed) await db.flush();
    return db;
  }
  // Un fond de documents : « site » partout, « du » dans un sur deux, « dupont » une seule fois
  const filler = Array.from({ length: 2000 }, (_, i): Doc => ({ id: `f${String(i).padStart(4, '0')}`, label: `site ${i}${i % 2 === 0 ? ' du nord' : ''} commune ${i % 40}` }));

  it('à mots égaux, le libellé court d’abord ; un mot complété rare avant un mot fréquent ; sans rank, l’ordre des ids', async () => {
    const db = await base([
      ...filler,
      { id: 'a-long', label: 'Relais 30007 de la commune de Brest sur la route du port' },
      { id: 'b-court', label: 'Relais 30007' },
      { id: 'c-dupont', label: 'Jean Dupont' },
    ]);
    const r = await db.search('c', 't', '30007', { rank: true });
    expect(r.docs.map((d) => d.id)).toEqual(['b-court', 'a-long']);
    expect(r.scores![0]!).toBeGreaterThan(r.scores![1]!);
    expect(r.partial).toBeUndefined();
    // « du » complète « dupont » (une fois) et « du » (un document sur deux) : le rare d'abord
    const p = await db.search('c', 't', 'du', { rank: true, limit: 3 });
    expect(p.docs[0]!.id).toBe('c-dupont');
    // Sans rank : inchangé, par ids
    expect((await db.search('c', 't', '30007')).docs.map((d) => d.id)).toEqual(['a-long', 'b-court']);
    db.close();
  });

  it('pages jointives, sans doublon, comme la liste entière ; une écriture entre deux pages la refait', async () => {
    const db = await base(filler, false);
    const whole = await db.search('c', 't', 'site commune 7', { rank: true, limit: 10_000 });
    expect(whole.docs.length).toBe(50);
    const pages: string[] = [];
    let after: string | null = null;
    do {
      const r: Awaited<ReturnType<Engine['search']>> = await db.search('c', 't', 'site commune 7', { rank: true, limit: 7, after });
      pages.push(...r.docs.map((d) => d.id));
      after = r.next;
    } while (after !== null);
    expect(pages).toEqual(whole.docs.map((d) => d.id));
    // Scores décroissants, ids croissants à score égal
    for (let i = 1; i < whole.scores!.length; i++) {
      const [a, b] = [whole.scores![i - 1]!, whole.scores![i]!];
      expect(a > b || (a === b && whole.docs[i - 1]!.id < whole.docs[i]!.id)).toBe(true);
    }
    // Un document de plus entre deux pages (aussi court que les premiers, premier par son id) : la page
    // suivante est prise sur la liste refaite
    const first = await db.search('c', 't', 'site commune 7', { rank: true, limit: 5 });
    await db.putMany('c', [{ id: 'a-court', label: 'site 7 commune 7' }]);
    const again = await db.search('c', 't', 'site commune 7', { rank: true, limit: 100 });
    expect(again.docs[0]!.id).toBe('a-court');
    const second = await db.search('c', 't', 'site commune 7', { rank: true, limit: 5, after: first.next });
    expect(second.docs.map((d) => d.id)).toEqual(again.docs.slice(5, 10).map((d) => d.id));
    await expect(db.search('c', 't', 'site', { rank: true, after: 'f0001' })).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });

  it('au-delà de 20 000 candidats : classés sur les 20 000 premiers, et dit', async () => {
    const db = await base(Array.from({ length: 20_050 }, (_, i): Doc => ({ id: `m${String(i).padStart(5, '0')}`, label: `message ${i % 3 === 0 ? 'court' : 'un peu plus long que les autres'}` })));
    const r = await db.search('c', 't', 'message', { rank: true, limit: 10 });
    expect(r.partial).toBe(true);
    expect(r.docs).toHaveLength(10);
    expect(r.docs.every((d) => (d.label as string) === 'message court')).toBe(true);
    db.close();
  });
});
