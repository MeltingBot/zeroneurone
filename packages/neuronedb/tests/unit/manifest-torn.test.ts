// Une publication du manifeste coupée à n'importe quel octet (panne, onglet fermé) : la base se rouvre
// sur l'emplacement précédent, valide. Un emplacement chiffré dont l'en-tête est complet mais le corps plus
// court que le nonce et l'étiquette levait une RangeError au lieu de céder la place à l'autre emplacement.
import { describe, expect, it } from 'vitest';
import { Engine } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

async function copyOf(src: MemoryDir): Promise<MemoryDir> {
  const dst = new MemoryDir();
  for (const name of await src.list()) dst.store(name, src.bytes(name));
  return dst;
}

describe('publication du manifeste coupée', () => {
  for (const key of [null, new Uint8Array(32).fill(9)]) {
    it(`${key ? 'chiffrée' : 'en clair'} : rouverte sur l'état précédent, quel que soit l'octet de la coupure`, async () => {
      const base = new MemoryDir();
      const db = await Engine.open(base, { key });
      await db.ensureCollection('c');
      await db.putMany('c', [{ id: 'a', v: 1 }]);
      await db.flush();
      db.close();
      const failures: string[] = [];
      let cut = 0;
      for (let budget = 0; budget < 1200; budget++) {
        const dir = await copyOf(base);
        const open = await Engine.open(dir, { key });
        dir.writeBudget = budget;
        const done = await open.ensureCollection('z').then(() => true, () => false);
        open.close();
        dir.writeBudget = null;
        if (!done) cut++;
        try {
          const again = await Engine.open(dir, { key });
          expect((await again.get('c', 'a'))?.v).toBe(1);
          again.close();
        } catch (err) {
          failures.push(`${budget}: ${(err as Error).name} ${(err as Error).message}`);
        }
        if (done) break;
      }
      expect(cut).toBeGreaterThan(0);
      expect(failures).toEqual([]);
    }, 120_000); // ~1 200 coupures, chacune une copie et deux ouvertures : 13 s chiffrée sous Node, seule
  }
});
