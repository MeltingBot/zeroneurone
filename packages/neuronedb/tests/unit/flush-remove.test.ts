// Un vidage dont la suppression de l'ancien journal échoue (OPFS : NoModificationAllowedError, par
// exemple) après la publication du manifeste : le segment publié est connu en mémoire, le delta vidé, et
// la base se rouvre sans deux versions visibles d'un document ; l'ancien journal part à l'ouverture.
import { describe, expect, it } from 'vitest';
import { Engine } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

/** Un répertoire dont les `failures` prochaines suppressions échouent. */
class FailingRemoveDir extends MemoryDir {
  failures = 0;
  removedAfterFailure: string[] = [];
  override async remove(name: string): Promise<void> {
    if (this.failures > 0) {
      this.failures--;
      this.removedAfterFailure.push(name);
      throw Object.assign(new Error('suppression refusée (simulée)'), { name: 'NoModificationAllowedError' });
    }
    return super.remove(name);
  }
}

const scanAll = async (db: Engine, c: string) => {
  const out: Record<string, unknown>[] = [];
  for (let after: string | null = null; ; ) {
    const page: { docs: Record<string, unknown>[]; next: string | null } = await db.scan(c, { limit: 100, after });
    out.push(...page.docs);
    if ((after = page.next) === null) return out;
  }
};

describe('vidage dont la suppression de l’ancien journal échoue', () => {
  for (const key of [null, new Uint8Array(32).fill(5)]) {
    it(`${key ? 'chiffrée' : 'en clair'} : la base reste cohérente, en mémoire et à la réouverture`, async () => {
      const dir = new FailingRemoveDir();
      let db = await Engine.open(dir, { key });
      await db.ensureCollection('c');
      await db.putMany('c', [{ id: 'a', v: 1 }, { id: 'b', v: 1 }]);
      dir.failures = 1;
      await db.flush();
      expect(dir.removedAfterFailure).toHaveLength(1);
      expect(db.stats().collections.c).toMatchObject({ segments: 1, docs: 2, deltaDocs: 0 });
      await db.putMany('c', [{ id: 'a', v: 2 }]);
      await db.flush();
      expect(await scanAll(db, 'c')).toEqual([{ id: 'a', v: 2 }, { id: 'b', v: 1 }]);
      db.close();

      db = await Engine.open(dir, { key });
      expect(await scanAll(db, 'c')).toEqual([{ id: 'a', v: 2 }, { id: 'b', v: 1 }]);
      expect((await dir.list()).includes(dir.removedAfterFailure[0]!)).toBe(false); // l'ancien journal, purgé
      db.close();
    });
  }
});
