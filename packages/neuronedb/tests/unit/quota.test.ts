// Stockage plein (quota simulé de MemoryDir) : chaque opération réussit ou rend QUOTA, avec
// `info.committed` juste ; aucun fichier en trop ne reste après un échec ; l'état suit le modèle ;
// la base reste utilisable quand de la place se libère, et se rouvre à l'identique.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type Doc, type EngineOptions, type WriteOp } from '../../src/engine';
import { NeuroneDBError } from '../../src/errors';
import { MemoryDir, OpfsDir } from '../../src/storage/fs';
import { Manifest } from '../../src/storage/manifest';
import { segmentFileNames, type SegmentMeta } from '../../src/storage/segment';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 17 + 29) & 0xff);
interface Body {
  journal: string | null;
  collections: Record<string, { segments: SegmentMeta[] }>;
}

async function referenced(dir: MemoryDir, key: Uint8Array | null): Promise<Set<string>> {
  const body = (await Manifest.open<Body>(dir, key))!.body;
  const live = new Set(['manifest-0', 'manifest-1']);
  if (body.journal !== null) live.add(body.journal);
  for (const c of Object.values(body.collections)) {
    for (const s of c.segments) {
      for (const f of segmentFileNames(s)) live.add(f);
    }
  }
  return live;
}

async function scanAll(db: Engine, c: string): Promise<Doc[]> {
  const out: Doc[] = [];
  for (let after: string | null = null; ; ) {
    const page: { docs: Doc[]; next: string | null } = await db.scan(c, { limit: 1000, after });
    out.push(...page.docs);
    if ((after = page.next) === null) return out;
  }
}

describe('Stockage plein (QUOTA)', () => {
  for (const key of [null, KEY]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : succès ou QUOTA, committed juste, aucun fichier en trop, état du modèle`, async () => {
      const rng = createRng('quota', String(key === null));
      const dir = new MemoryDir();
      const opts: EngineOptions = { key, blockBytes: 1024, deltaMaxRows: 40, maxSegments: 3, bulkChunkDocs: 60 };
      let db = await Engine.open(dir, opts);
      await db.ensureCollection('liens', { edges: DEFAULT_EDGE_FIELDS });
      await db.ensureIndex('liens', 'type');
      await db.ensureCollection('fiches');
      await db.ensureTextIndex('fiches', 'texte', ['nom']);
      const model = new Map<string, Map<string, Doc>>([
        ['liens', new Map()],
        ['fiches', new Map()],
      ]);
      const id = (p: string) => `${p}${randInt(rng, 80)}`;
      let quotas = 0;
      let committedAfter = 0;
      let bulks = 0;
      for (let step = 0; step < 220; step++) {
        // Place restante : le plus souvent serrée.
        dir.quotaBytes = randInt(rng, 4) === 0 ? null : dir.usedBytes + randInt(rng, 6000);
        const k = randInt(rng, 10);
        let op: () => Promise<void>;
        let onCommit: () => void = () => {};
        /** Après un QUOTA non gardé : ce que le modèle doit en retenir. */
        let onLost: () => Promise<void> = async () => {};
        if (k < 6) {
          const ops: WriteOp[] = [
            { collection: 'liens', put: Array.from({ length: randInt(rng, 8) }, () => ({ id: id('l'), from: `n${randInt(rng, 9)}`, to: `n${randInt(rng, 9)}`, at: 1000 * randInt(rng, 50), type: ['a', 'b'][randInt(rng, 2)]! })), delete: [id('l')] },
            { collection: 'fiches', put: Array.from({ length: randInt(rng, 8) }, () => ({ id: id('f'), nom: `Dupont ${randInt(rng, 9)}`, x: 'é'.repeat(randInt(rng, 200)) })), delete: [id('f')] },
          ];
          op = () => db.writeMany(ops);
          onCommit = () => {
            for (const o of ops) {
              const m = model.get(o.collection)!;
              for (const d of o.delete ?? []) m.delete(d);
              for (const d of o.put ?? []) m.set(d.id, d);
            }
          };
        } else if (k === 6) op = () => db.flush();
        else if (k === 7) op = () => db.compact(randInt(rng, 2) === 0 ? 'liens' : 'fiches');
        else if (k === 8) {
          const name = `masse${bulks++}`;
          const docs = Array.from({ length: 150 }, (_, i) => ({ id: `m${i}`, v: 'x'.repeat(randInt(rng, 50)) }));
          op = async () => {
            const l = await db.bulkLoad(name);
            try {
              await l.add(docs);
              await l.commit();
            } catch (err) {
              await l.abort();
              throw err;
            }
          };
          model.set(name, new Map()); // déclarée vide même si le chargement échoue…
          onCommit = () => model.set(name, new Map(docs.map((d) => [d.id, d])));
          // … sauf si le stockage était plein dès la déclaration
          onLost = async () => {
            if (!(await db.collections()).some((c) => c.name === name)) model.delete(name);
          };
        } else op = () => db.ensureIndex('fiches', `champ${step}`);
        try {
          await op();
          onCommit();
        } catch (err) {
          if (!(err instanceof NeuroneDBError && err.code === 'QUOTA')) throw err;
          quotas++;
          if ((err.info as { committed: boolean }).committed) {
            committedAfter++;
            onCommit();
          } else await onLost();
        }
        dir.quotaBytes = null;
        expect(new Set(await dir.list()), `étape ${step} : fichiers en trop`).toEqual(await referenced(dir, key));
        if (step % 20 === 19) {
          for (const [name, m] of model) expect(await scanAll(db, name), `${name} à l'étape ${step}`).toEqual([...m.values()].sort((a, b) => (a.id < b.id ? -1 : 1)));
        }
        if (step % 55 === 54) {
          db.close();
          db = await Engine.open(dir, opts);
        }
      }
      expect(quotas).toBeGreaterThan(20); // le quota a bien servi
      await db.flush();
      for (const name of model.keys()) await db.compact(name);
      db.close();
      db = await Engine.open(dir, opts);
      for (const [name, m] of model) expect(await scanAll(db, name)).toEqual([...m.values()].sort((a, b) => (a.id < b.id ? -1 : 1)));
      expect((await db.search('fiches', 'texte', 'dupont')).docs.length).toBeGreaterThan(0);
      db.close();
      expect(committedAfter).toBeGreaterThanOrEqual(0);
    }, 120_000);
  }
  it('OPFS : créer ou ouvrir un fichier quand le stockage est plein donne QUOTA, pas INTERNAL', async () => {
    const full = () => Object.assign(new Error('The operation failed because it would cause the application to exceed its storage quota.'), { name: 'QuotaExceededError' });
    const refusing = { getFileHandle: async () => { throw full(); } } as unknown as FileSystemDirectoryHandle;
    await expect(new OpfsDir(refusing).open('seg-1', true)).rejects.toMatchObject({ code: 'QUOTA' });
    const noHandle = { getFileHandle: async () => ({ createSyncAccessHandle: async () => { throw full(); } }) } as unknown as FileSystemDirectoryHandle;
    await expect(new OpfsDir(noHandle).open('seg-1', true)).rejects.toMatchObject({ code: 'QUOTA' });
    // Les autres erreurs restent ce qu'elles sont
    const missing = { getFileHandle: async () => { throw Object.assign(new Error('absent'), { name: 'NotFoundError' }); } } as unknown as FileSystemDirectoryHandle;
    await expect(new OpfsDir(missing).open('seg-1', false)).rejects.toMatchObject({ name: 'FileNotFoundError' });
  });
});
