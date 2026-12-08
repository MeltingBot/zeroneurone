// Index de vecteurs et `similar` : un faux fournisseur de plongements (trigrammes de caractères
// projetés au hasard, graine fixe) rend des textes proches voisins ; les réponses sont celles d'un
// calcul direct sur l'état courant (segments, delta, réécritures, suppressions), avant et après
// compaction, après réouverture, avec les préfiltres `among` et `where`. Le moteur ne garde que la
// forme quantifiée du vecteur (décision 29) : le modèle aussi.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { Engine, type Doc } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const DIMS = 32;

/** Plongement factice : trigrammes du texte projetés par une matrice pseudo-aléatoire fixe. */
function embed(text: string): number[] {
  const v = new Array<number>(DIMS).fill(0);
  const t = ` ${text.toLowerCase()} `;
  for (let i = 0; i + 3 <= t.length; i++) {
    let h = 2166136261;
    for (const ch of t.slice(i, i + 3)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    for (let d = 0; d < DIMS; d++) {
      h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
      v[d]! += (h / 2 ** 32) * 2 - 1;
    }
  }
  return v;
}

const cosine = (a: readonly number[], b: readonly number[]) => {
  let d = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) (d += a[i]! * b[i]!), (na += a[i]! ** 2), (nb += b[i]! ** 2);
  return d / Math.sqrt(na * nb);
};

/** Forme gardée par le moteur : direction normalisée, quantifiée sur 127 pas (inchangé si invalide). */
function canon(v: unknown): unknown {
  if (!Array.isArray(v) || v.length !== DIMS) return v;
  const n = Math.sqrt(v.reduce((a: number, x: number) => a + x * x, 0));
  return v.map((x: number) => Math.round((127 * x) / n) / 127 || 0); // -0 : 0, comme int8 et JSON
}

/** Les k plus proches, calculés directement sur les documents (ceux qui ont un vecteur valide). */
function direct(model: Map<string, Doc>, q: number[], k: number, keep: (d: Doc) => boolean = () => true): string[] {
  return [...model.values()]
    .filter((d) => Array.isArray(d.vec) && (d.vec as unknown[]).length === DIMS && keep(d))
    .map((d) => ({ id: d.id, s: cosine(d.vec as number[], q) }))
    .sort((a, b) => b.s - a.s || (a.id < b.id ? -1 : 1))
    .slice(0, k)
    .map((x) => x.id);
}

const WORDS = ['rendez-vous', 'gare', 'livraison', 'paiement', 'colis', 'appel', 'demain', 'soir', 'argent', 'voiture', 'port', 'marché'];

describe('vecteurs', () => {
  it('le faux fournisseur rapproche des textes proches', () => {
    const a = embed('rendez-vous à la gare demain soir');
    expect(cosine(a, embed('rendez-vous gare demain soir'))).toBeGreaterThan(cosine(a, embed('paiement du colis au marché')));
  });

  it('similar : les k plus proches du calcul direct, à travers segments, delta, réécritures et suppressions ; préfiltres ; compaction ; réouverture', async () => {
    const rng = createRng('vecteurs', 'similar');
    const dir = new MemoryDir();
    let db = await Engine.open(dir, { deltaMaxRows: 150, maxSegments: 6 });
    await db.ensureCollection('m');
    await db.ensureIndex('m', 'lot');
    await db.ensureVectorIndex('m', 'sens', { path: 'vec', dims: DIMS });
    const model = new Map<string, Doc>();
    const text = () => Array.from({ length: 2 + randInt(rng, 4) }, () => WORDS[randInt(rng, WORDS.length)]!).join(' ');
    for (let round = 0; round < 5; round++) {
      const docs = Array.from({ length: 200 }, (): Doc => {
        const t = text();
        const id = `m${String(randInt(rng, 700)).padStart(3, '0')}`;
        // Quelques documents sans vecteur valide : jamais rendus
        const vec = randInt(rng, 15) === 0 ? embed(t).slice(1) : embed(t);
        return { id, t, lot: randInt(rng, 4), vec };
      });
      await db.putMany('m', docs);
      for (const d of docs) model.set(d.id, { ...d, vec: canon(d.vec) as Doc['vec'] });
      const gone = Array.from({ length: 15 }, () => `m${String(randInt(rng, 700)).padStart(3, '0')}`);
      await db.deleteMany('m', gone);
      for (const id of gone) model.delete(id);
    }
    // Quelques écritures encore dans le delta, dont des réécritures de documents des segments
    const late = Array.from({ length: 40 }, (_, i): Doc => {
      const t = text();
      return { id: `m${String(i * 17).padStart(3, '0')}`, t, lot: i % 4, vec: embed(t) };
    });
    await db.putMany('m', late);
    for (const d of late) model.set(d.id, { ...d, vec: canon(d.vec) as Doc['vec'] });
    expect(db.stats().collections.m!.segments).toBeGreaterThan(1);
    expect(db.stats().collections.m!.deltaDocs).toBeGreaterThan(0);
    const check = async () => {
      for (const words of ['rendez-vous gare soir', 'paiement argent colis', 'voiture port marché demain']) {
        const q = embed(words);
        const r = await db.similar('m', 'sens', q, { k: 10 });
        expect(r.ids).toEqual(direct(model, q, 10));
        expect(r.scores[0]!).toBeCloseTo(cosine(model.get(r.ids[0]!)!.vec as number[], q), 10);
        // Le vecteur rendu : sa forme gardée, la même avant et après le vidage, la fusion, la réouverture
        for (const id of r.ids.slice(0, 3)) expect(await db.get('m', id)).toEqual(model.get(id));
        const among = [...model.keys()].filter((_, i) => i % 3 === 0);
        expect((await db.similar('m', 'sens', q, { k: 5, among })).ids).toEqual(direct(model, q, 5, (d) => among.includes(d.id)));
        const where = { path: 'lot', op: 'eq' as const, value: 2 };
        expect((await db.similar('m', 'sens', q, { k: 7, where })).ids).toEqual(direct(model, q, 7, (d) => d.lot === 2));
        expect((await db.similar('m', 'sens', q, { k: 7, where, among })).ids).toEqual(direct(model, q, 7, (d) => d.lot === 2 && among.includes(d.id)));
      }
    };
    await check();
    await db.compact('m');
    expect(db.stats().collections.m!.segments).toBe(1);
    await check();
    db.close();
    db = await Engine.open(dir, { deltaMaxRows: 150 });
    await check();
    db.close();
  });

  it('déclaré sur une collection déjà remplie ; vecteurs refusés ; index retiré', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 50 });
    await db.ensureCollection('m');
    const docs: Doc[] = WORDS.map((w, i) => ({ id: `d${i}`, vec: embed(w) }));
    docs.push({ id: 'nul', vec: new Array(DIMS).fill(0) }, { id: 'infini', vec: [Infinity, ...embed('x').slice(1)] }, { id: 'texte', vec: 'non' as never }, { id: 'sans' });
    for (let i = 0; i < 4; i++) await db.putMany('m', docs.map((d) => ({ ...d, id: `${d.id}-${i}` })));
    await db.ensureVectorIndex('m', 'sens', { path: 'vec', dims: DIMS });
    const r = await db.similar('m', 'sens', embed('livraison'), { k: 1000 });
    expect(r.ids).toHaveLength(WORDS.length * 4);
    expect(r.ids.slice(0, 4).sort()).toEqual(['d2-0', 'd2-1', 'd2-2', 'd2-3']);
    await expect(db.similar('m', 'sens', [1, 2, 3])).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.similar('m', 'sens', new Array(DIMS).fill(0))).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureVectorIndex('m', 'v2', { path: 'vec', dims: 0 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureVectorIndex('m', 'sens', { path: 'vec', dims: 16 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.similar('m', 'absent', embed('x'))).rejects.toMatchObject({ code: 'INVALID' });
    expect(await db.dropIndex('m', 'sens', { kind: 'vector' })).toBe(true);
    await expect(db.similar('m', 'sens', embed('x'))).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });
});
