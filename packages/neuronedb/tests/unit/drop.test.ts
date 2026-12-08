// Suppression d'une collection : ses documents, index et fichiers partent, les autres collections
// (delta compris) restent, la base se rouvre sans elle, et elle peut être recréée.

import { describe, expect, it } from 'vitest';
import { Engine } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff);

describe('dropCollection', () => {
  for (const key of [null, KEY]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : la collection et ses fichiers partent, le reste demeure`, async () => {
      const dir = new MemoryDir();
      const opts = { ...(key ? { key } : {}), blockBytes: 256, bulkChunkDocs: 300 };
      let db = await Engine.open(dir, opts);
      await db.ensureCollection('masse');
      await db.ensureIndex('masse', 'ville');
      await db.ensurePointIndex('masse', 'pos', { x: 'x', y: 'y' });
      const load = await db.bulkLoad('masse');
      await load.add(Array.from({ length: 1000 }, (_, i) => ({ id: `m${i}`, ville: i % 2 ? 'Lyon' : 'Lille', x: i, y: i })));
      await load.commit();
      await db.ensureCollection('graphe');
      await db.putMany('graphe', [{ id: 'g1', nom: 'gardé' }]);
      // Des lignes encore dans le delta, pour les deux collections
      await db.putMany('masse', [{ id: 'm-delta', ville: 'Brest', x: 1, y: 1 }]);
      await db.putMany('graphe', [{ id: 'g2', nom: 'gardé aussi' }]);

      expect(await db.dropCollection('masse')).toBe(true);
      expect(await db.dropCollection('masse')).toBe(false);
      expect(db.collections().map((c) => c.name)).toEqual(['graphe']);
      await expect(db.find('masse', { where: { ville: 'Lyon' } })).rejects.toMatchObject({ code: 'INVALID' });
      expect((await db.getMany('graphe', ['g1', 'g2'])).map((d) => d?.nom)).toEqual(['gardé', 'gardé aussi']);
      const files = (await dir.list()).sort();

      // Rouverte : sans elle, et rien à nettoyer (aucun fichier laissé derrière)
      db.close();
      db = await Engine.open(dir, opts);
      expect(db.collections().map((c) => c.name)).toEqual(['graphe']);
      expect((await dir.list()).sort()).toEqual(files);
      expect((await db.get('graphe', 'g2'))?.nom).toBe('gardé aussi');

      // Recréée, vide, et réutilisable
      await db.ensureCollection('masse');
      expect(db.stats().collections['masse']).toMatchObject({ docs: 0 });
      await db.putMany('masse', [{ id: 'n1', ville: 'Nantes' }]);
      expect((await db.get('masse', 'n1'))?.ville).toBe('Nantes');
      expect(await db.get('masse', 'm1')).toBeNull();
      db.close();
    });
  }
});
