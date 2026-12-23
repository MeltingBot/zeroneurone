import { afterEach, describe, expect, it } from 'vitest';
import { FOOTER_BYTES } from '../../src/crypto/blocks';
import { CHECKSUM, type BlockCipher } from '../../src/crypto/cipher';
import { KeyRing } from '../../src/crypto/keys';
import { BlockCache } from '../../src/storage/cache';
import { MemoryDir, writeFully, type SyncFile } from '../../src/storage/fs';
import { setBlockCompression, StreamWriter } from '../../src/storage/writer';

const B = 1024; // au moins MIN_COMPRESS_BYTES : les blocs pleins sont compressés
/** Compressible: a short pattern repeated. */
const data = (n: number) => Uint8Array.from({ length: n }, (_, i) => 65 + (i % 17));
/** Not compressible: pseudo-random bytes. */
const noise = (n: number) => {
  let s = 7;
  return Uint8Array.from({ length: n }, () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) >>> 24));
};

/** The whole clear text of a file, read back through the block cache (format 2 or 3). */
async function readBack(dir: MemoryDir, name: string, cipher: BlockCipher): Promise<Uint8Array> {
  const cache = new BlockCache(8 * B, B);
  const pf = await cache.add(await dir.open(name, false), cipher, name);
  const out = new Uint8Array(pf.bytes);
  await cache.read([{ file: pf, from: 0, to: pf.bytes, out, outAt: 0 }]);
  return out;
}

afterEach(() => setBlockCompression(true));

describe('StreamWriter (format scellé 3)', () => {
  it('relu par le cache, chiffré ou non, compressé ou non, pour toutes les tailles et tous les découpages', async () => {
    const { ring } = await KeyRing.create(Uint8Array.from({ length: 32 }, (_, i) => i));
    const dir = new MemoryDir();
    for (const compress of [true, false]) {
      setBlockCompression(compress);
      for (const make of [data, noise]) {
        for (const n of [0, 1, B - 1, B, B + 1, 3 * B, 3 * B + 5]) {
          for (const step of [1, 7, B, 1000]) {
            const plain = make(n);
            for (const keyed of [true, false]) {
              const name = `f${compress}-${make.name}-${n}-${step}-${keyed}`;
              const w = await StreamWriter.create(dir, keyed ? ring : null, B, name);
              for (let p = 0; p < n; p += step) await w.write(plain.subarray(p, Math.min(n, p + step)));
              await w.close();
              expect(w.bytes).toBe(n);
              expect(await readBack(dir, name, keyed ? await ring.cipher(name) : CHECKSUM), name).toEqual(plain);
            }
          }
        }
      }
    }
  });

  it('panne d’écriture avec des blocs en cours : rejetée à l’écriture ou à la fermeture, rien d’écrit ensuite, sans rejet orphelin', async () => {
    const { ring } = await KeyRing.create(Uint8Array.from({ length: 32 }, (_, i) => i));
    const orphans: unknown[] = [];
    const onRejection = (e: unknown) => orphans.push(e);
    process.on('unhandledRejection', onRejection);
    try {
      for (const keyed of [true, false]) {
        for (const budget of [0, 10, 3 * B, 7 * B]) {
          const dir = new MemoryDir();
          const name = `panne-${keyed}-${budget}`;
          const w = await StreamWriter.create(dir, keyed ? ring : null, B, name);
          dir.writeBudget = budget;
          let failed = false;
          try {
            for (let k = 0; k < 40; k++) await w.write(noise(B));
            await w.close();
          } catch {
            failed = true;
            w.abort();
          }
          expect(failed, name).toBe(true);
          // Les blocs encore en cours finissent sans rien écrire après l'abandon
          const size = dir.bytes(name).length;
          await new Promise((r) => setTimeout(r, 20));
          expect(dir.bytes(name).length, name).toBe(size);
        }
      }
      await new Promise((r) => setTimeout(r, 20));
      expect(orphans).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  it('stockage plein sans erreur (Firefox : 0 octet écrit) : QUOTA, sans boucle sans fin', async () => {
    // Le fichier accepte `room` octets, par morceaux d'au plus 100, puis n'écrit plus rien sans lever d'erreur.
    const starved = (dir: MemoryDir, room: number): MemoryDir => {
      const open = dir.open.bind(dir);
      dir.open = async (name: string, create: boolean): Promise<SyncFile> => {
        const f = await open(name, create);
        const write = f.write.bind(f);
        f.write = (buf: Uint8Array, at: number) => {
          const n = Math.min(buf.length, 100, Math.max(0, room));
          room -= n;
          return n === 0 ? 0 : write(buf.subarray(0, n), at);
        };
        return f;
      };
      return dir;
    };
    const f = await starved(new MemoryDir(), 250).open('a', true);
    writeFully(f, data(250), 0); // trois écritures partielles, reprises
    expect(() => writeFully(f, data(1), 250)).toThrow(expect.objectContaining({ code: 'QUOTA' }));
    for (const room of [0, 3 * B]) {
      const dir = starved(new MemoryDir(), room);
      const w = await StreamWriter.create(dir, null, B, `plein-${room}`);
      const run = (async () => {
        for (let k = 0; k < 40; k++) await w.write(noise(B));
        await w.close();
      })();
      await expect(run).rejects.toMatchObject({ code: 'QUOTA' });
      w.abort();
    }
  });

  it('compresse ce qui se compresse, garde brut le reste', async () => {
    const dir = new MemoryDir();
    for (const [name, plain] of [['c', data(70_000)], ['n', noise(70_000)]] as const) {
      const w = await StreamWriter.create(dir, null, B, name);
      await w.write(plain);
      await w.close();
    }
    expect(dir.bytes('c').length).toBeLessThan(70_000 / 4);
    // Brut : le clair, son CRC par bloc, la table (8 octets par bloc) et la fin
    const blocks = Math.ceil(70_000 / B);
    expect(dir.bytes('n').length).toBe(70_000 + 4 * blocks + (12 + 8 * blocks + 4) + FOOTER_BYTES);
    expect(dir.bytes('n').subarray(0, B)).toEqual(noise(70_000).subarray(0, B)); // sans clé : rien n'est chiffré
  });

  it('refuse un fichier altéré : blocs échangés, tronqué, table ou fin modifiée, bloc compressé abîmé', async () => {
    const { ring } = await KeyRing.create(Uint8Array.from({ length: 32 }, (_, i) => 255 - i));
    for (const keyed of [true, false]) {
      const dir = new MemoryDir();
      const plain = new Uint8Array(8 * B);
      plain.set(noise(4 * B), 0); // blocs bruts, puis compressés
      plain.fill(42, 4 * B);
      const w = await StreamWriter.create(dir, keyed ? ring : null, B, 'f');
      await w.write(plain);
      await w.close();
      const cipher = keyed ? await ring.cipher('f') : CHECKSUM;
      const good = dir.bytes('f').slice();
      expect(await readBack(dir, 'f', cipher)).toEqual(plain);
      const overhead = cipher.nonceBytes + cipher.tagBytes;
      const raw = B + overhead;
      const bad = async (mutate: (b: Uint8Array) => Uint8Array) => {
        dir.store('f', mutate(good.slice()));
        await expect(readBack(dir, 'f', cipher)).rejects.toMatchObject({ code: 'CORRUPT' });
      };
      // Deux blocs bruts de même longueur échangés
      await bad((b) => {
        const a = b.slice(0, raw);
        b.copyWithin(0, raw, 2 * raw);
        b.set(a, raw);
        return b;
      });
      // Tronqué avant la fin : plus de marque, lu au format 2, refusé
      await bad((b) => b.slice(0, b.length - 1));
      await bad((b) => b.slice(0, 3 * raw));
      // Un octet de la table, puis de la fin (longueur de la table)
      await bad((b) => { b[b.length - FOOTER_BYTES - 3] ^= 1; return b; });
      await bad((b) => { b[b.length - FOOTER_BYTES] ^= 1; return b; });
      // Un octet d'un bloc brut, puis du dernier bloc (compressé)
      await bad((b) => { b[raw + 5] ^= 1; return b; });
      await bad((b) => {
        const tableLen = new DataView(b.buffer).getUint32(b.length - FOOTER_BYTES, true);
        b[b.length - FOOTER_BYTES - tableLen - overhead - 1] ^= 0x40;
        return b;
      });
      dir.store('f', good);
      expect(await readBack(dir, 'f', cipher)).toEqual(plain);
    }
  });
});
