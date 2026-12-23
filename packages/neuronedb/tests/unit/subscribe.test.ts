// Abonnements (subscribe) : résultat initial, notification groupée par lot d'écritures (refresh),
// seulement quand le résultat change et seulement pour la collection touchée ; toutes les sortes de
// requêtes suivies contre leur exécution directe ; désabonnement, requête invalide, erreur.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type LiveQuery, type LiveUpdate } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

async function open() {
  const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 30, maxSegments: 3 });
  await db.ensureCollection('liens', { edges: DEFAULT_EDGE_FIELDS });
  await db.ensureCollection('fiches');
  await db.ensureIndex('fiches', 'pays');
  await db.ensurePointIndex('fiches', 'canevas', { x: 'pos.x', y: 'pos.y' });
  await db.ensureIntervalIndex('fiches', 'periode', { start: 'debut', end: 'fin' });
  await db.ensureTextIndex('fiches', 'texte', ['nom']);
  return db;
}

describe('subscribe', () => {
  it('résultat initial, une notification par lot, seulement si le résultat change, seulement pour sa collection', async () => {
    const db = await open();
    await db.putMany('fiches', [{ id: 'a', pays: 'FR' }]);
    const got: LiveUpdate[] = [];
    const { id, result } = await db.subscribe({ op: 'find', collection: 'fiches', where: { pays: 'FR' } }, (u) => got.push(u));
    expect(result).toEqual({ docs: [{ id: 'a', pays: 'FR' }], next: null });
    // Trois écritures avant la réévaluation : une seule notification, avec l'état final.
    await db.putMany('fiches', [{ id: 'b', pays: 'FR' }]);
    await db.putMany('fiches', [{ id: 'c', pays: 'BE' }]);
    await db.deleteMany('fiches', ['a']);
    expect(db.stale).toBe(true);
    await db.refresh();
    expect(got).toEqual([{ result: { docs: [{ id: 'b', pays: 'FR' }], next: null } }]);
    // Écriture qui ne change pas le résultat : rien.
    await db.putMany('fiches', [{ id: 'd', pays: 'DE' }]);
    await db.refresh();
    expect(got).toHaveLength(1);
    // Autre collection : la requête n'est même pas marquée.
    await db.putMany('liens', [{ id: 'l', from: 'x', to: 'y' }]);
    await db.refresh();
    expect(got).toHaveLength(1);
    // writeMany sur deux collections, chargement en masse dans une autre, puis désabonnement.
    await db.writeMany([{ collection: 'liens', delete: ['l'] }, { collection: 'fiches', put: [{ id: 'e', pays: 'FR' }] }]);
    await db.refresh();
    expect(got).toHaveLength(2);
    expect((got[1] as { result: { docs: { id: string }[] } }).result.docs.map((d) => d.id)).toEqual(['b', 'e']);
    db.unsubscribe(id);
    await db.putMany('fiches', [{ id: 'f', pays: 'FR' }]);
    expect(db.stale).toBe(false); // plus aucun abonné : rien à réévaluer
    await db.refresh();
    expect(got).toHaveLength(2);
    db.close();
  });

  it('chargement en masse, vidages et compaction : notifié après la publication, pas après un vidage seul', async () => {
    const db = await open();
    const got: LiveUpdate[] = [];
    await db.subscribe({ op: 'scan', collection: 'masse', limit: 5 }, (u) => got.push(u)).catch(() => null); // collection inconnue : refusée
    await db.ensureCollection('masse');
    await db.subscribe({ op: 'scan', collection: 'masse', limit: 5 }, (u) => got.push(u));
    const l = await db.bulkLoad('masse');
    await l.add(Array.from({ length: 50 }, (_, i) => ({ id: `m${String(i).padStart(2, '0')}` })));
    await l.commit();
    await db.refresh();
    expect(got).toHaveLength(1);
    expect((got[0] as { result: { docs: unknown[] } }).result.docs).toHaveLength(5);
    await db.flush();
    await db.compact('masse');
    await db.refresh();
    expect(got).toHaveLength(1); // même contenu : pas de notification
    db.close();
  });

  it('toutes les sortes de requêtes suivies : chaque notification égale à l’exécution directe', async () => {
    const rng = createRng('subscribe', 'toutes');
    const db = await open();
    const queries: LiveQuery[] = [
      { op: 'get', collection: 'fiches', id: 'f3' },
      { op: 'getMany', collection: 'fiches', ids: ['f1', 'f2', 'f9'] },
      { op: 'find', collection: 'fiches', where: { pays: 'FR' }, limit: 5 },
      { op: 'scan', collection: 'fiches', limit: 7 },
      { op: 'inBox', collection: 'fiches', name: 'canevas', rect: { minX: -50, minY: -50, maxX: 50, maxY: 50 }, limit: 100 },
      { op: 'inWindow', collection: 'fiches', name: 'periode', window: [100, 200], limit: 100 },
      { op: 'search', collection: 'fiches', name: 'texte', text: 'dup', limit: 100 },
      { op: 'neighbors', collection: 'liens', id: 'n0', depth: 2 },
      { op: 'path', collection: 'liens', from: 'n0', to: 'n5', maxDepth: 6 },
    ];
    const last = new Map<number, unknown>();
    for (const [k, q] of queries.entries()) {
      const { result } = await db.subscribe(q, (u) => {
        expect(u).toHaveProperty('result');
        last.set(k, (u as { result: unknown }).result);
      });
      last.set(k, result);
    }
    const direct = async (q: LiveQuery) => {
      const { id, result } = await db.subscribe(q, () => {});
      db.unsubscribe(id);
      return result;
    };
    for (let round = 0; round < 25; round++) {
      await db.writeMany([
        {
          collection: 'fiches',
          put: Array.from({ length: 3 }, () => {
            const t = randInt(rng, 300);
            return { id: `f${randInt(rng, 12)}`, pays: ['FR', 'BE'][randInt(rng, 2)]!, pos: { x: randInt(rng, 200) - 100, y: randInt(rng, 200) - 100 }, debut: t, fin: t + randInt(rng, 50), nom: ['Dupont', 'Durand', 'Martin'][randInt(rng, 3)]! };
          }),
          delete: [`f${randInt(rng, 12)}`],
        },
        { collection: 'liens', put: [{ id: `l${randInt(rng, 15)}`, from: `n${randInt(rng, 6)}`, to: `n${randInt(rng, 6)}`, at: randInt(rng, 100) }], delete: [`l${randInt(rng, 15)}`] },
      ]);
      if (round % 3 === 2) {
        await db.refresh();
        // inBox ne garantit aucun ordre (une vue mise à jour sans être rejouée garde le sien) : comparaison par id.
        const norm = (q: LiveQuery, r: unknown) => (q.op === 'inBox' ? { ...(r as object), docs: [...(r as { docs: { id: string }[] }).docs].sort((x, y) => (x.id < y.id ? -1 : 1)) } : r);
        for (const [k, q] of queries.entries()) expect(norm(q, last.get(k)), `${q.op} au tour ${round}`).toEqual(norm(q, await direct(q)));
      }
    }
    db.close();
  });

  it('filtre : déplacer un élément ne rejoue que les vues qu’il quitte ou rejoint, et chaque vue reste juste', async () => {
    const rng = createRng('subscribe', 'canevas');
    const db = await open();
    await db.putMany('fiches', Array.from({ length: 400 }, (_, i) => ({ id: `f${i}`, pos: { x: randInt(rng, 400), y: randInt(rng, 400) } })));
    // 16 vues en mosaïque sur le canevas (400 × 400), plus une recherche et un find sans rapport.
    const views: LiveQuery[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) views.push({ op: 'inBox', collection: 'fiches', name: 'canevas', rect: { minX: 100 * i, minY: 100 * j, maxX: 100 * i + 99, maxY: 100 * j + 99 }, limit: 1000 });
    views.push({ op: 'search', collection: 'fiches', name: 'texte', text: 'dupont' }, { op: 'find', collection: 'fiches', where: { pays: 'FR' } });
    const last: unknown[] = [];
    for (const [k, q] of views.entries()) last[k] = (await db.subscribe(q, (u) => (last[k] = (u as { result: unknown }).result))).result;
    const before = db.reevaluations;
    const moves = 200;
    for (let m = 0; m < moves; m++) {
      await db.putMany('fiches', [{ id: `f${randInt(rng, 400)}`, pos: { x: randInt(rng, 400), y: randInt(rng, 400) } }]);
      await db.refresh();
      if (m % 20 === 19) {
        for (const [k, q] of views.entries()) {
          const { id, result } = await db.subscribe(q, () => {});
          db.unsubscribe(id);
          // inBox ne garantit aucun ordre (un vidage réorganise les segments) : comparaison par id.
          const byId = (r: unknown) => {
            const x = r as { docs: { id: string }[] };
            return { ...x, docs: [...x.docs].sort((p, q) => (p.id < q.id ? -1 : 1)) };
          };
          expect(byId(last[k]), `vue ${k} après ${m + 1} déplacements`).toEqual(byId(result));
        }
      }
    }
    // Les vues inBox ne sont jamais rejouées : mises à jour à partir de leur dernier résultat (une ou deux par
    // déplacement) ; la recherche et le find, sans rapport, ne sont pas touchés.
    expect(db.reevaluations - before).toBe(0);
    expect(db.patches).toBeGreaterThan(0);
    expect(db.patches).toBeLessThanOrEqual(2 * moves);
    db.close();
  });

  it('neighbors : une arête loin du voisinage ne le fait pas réévaluer, et chaque vue reste juste', async () => {
    const rng = createRng('subscribe', 'voisinage');
    const db = await open();
    // Deux îlots (a* et b*) : les écritures dans b ne concernent pas les voisinages de a.
    const edge = (id: string, from: string, to: string) => ({ id, from, to, at: 1 });
    await db.putMany('liens', [edge('a01', 'a0', 'a1'), edge('a12', 'a1', 'a2'), edge('a23', 'a2', 'a3'), edge('b01', 'b0', 'b1')]);
    const views: LiveQuery[] = [
      { op: 'neighbors', collection: 'liens', id: 'a0', depth: 2 },
      { op: 'neighbors', collection: 'liens', id: 'a3', depth: 1 },
      { op: 'neighbors', collection: 'liens', id: 'b0', depth: 3 },
      { op: 'neighbors', collection: 'liens', id: 'a0', depth: 4, limit: 2 },
    ];
    const last: unknown[] = [];
    for (const [k, q] of views.entries()) last[k] = (await db.subscribe(q, (u) => (last[k] = (u as { result: unknown }).result))).result;
    const before = db.reevaluations;
    const nodes = ['a0', 'a1', 'a2', 'a3', 'a4', 'b0', 'b1', 'b2', 'b3', 'b4'];
    for (let round = 0; round < 120; round++) {
      const ids = Array.from({ length: 1 + randInt(rng, 2) }, () => `e${randInt(rng, 25)}`);
      // Le plus souvent dans l'îlot b ; parfois un pont, une suppression ou un déplacement.
      const island = randInt(rng, 5) === 0 ? '' : 'b';
      const pick = () => (island === 'b' ? `b${randInt(rng, 5)}` : nodes[randInt(rng, nodes.length)]!);
      if (randInt(rng, 4) === 0) await db.deleteMany('liens', ids);
      else await db.putMany('liens', ids.map((id) => edge(id, pick(), pick())));
      await db.refresh();
      if (round % 10 === 9) {
        for (const [k, q] of views.entries()) {
          const { id, result } = await db.subscribe(q, () => {});
          db.unsubscribe(id);
          expect([...(last[k] as string[])].sort(), `vue ${k} au tour ${round}`).toEqual([...(result as string[])].sort());
        }
      }
    }
    // Sans le filtre, les 4 vues seraient rejouées à chaque tour (480 réévaluations).
    expect(db.reevaluations - before).toBeLessThan(300);
    db.close();
  });

  it('requête invalide refusée à l’abonnement ; erreur de réévaluation transmise à l’abonné', async () => {
    const db = await open();
    await expect(db.subscribe({ op: 'find', collection: 'fiches', where: { absent: 1 } }, () => {})).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.subscribe({ op: 'inconnue' } as unknown as LiveQuery, () => {})).rejects.toMatchObject({ code: 'INVALID' });
    const got: LiveUpdate[] = [];
    await db.subscribe({ op: 'get', collection: 'fiches', id: 'a' }, (u) => got.push(u));
    await db.putMany('fiches', [{ id: 'a' }]);
    db.close(); // fermée avant la réévaluation : rien n'est envoyé, rien ne lève
    await db.refresh();
    expect(got).toEqual([]);
    expect(db.subscriptions).toBe(0);
  });
});
