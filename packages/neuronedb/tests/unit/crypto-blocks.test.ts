import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { blockAad, openFile, sealFile } from '../../src/crypto/blocks';
import { aesGcm, CHECKSUM, DecryptError, xchacha, type BlockCipher } from '../../src/crypto/cipher';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i);
const B = 1024;

function data(n: number): Uint8Array {
  return Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 0xff);
}

/** Cas communs à tous les chiffres : aller-retour et refus des altérations ; `secret` : un vrai chiffre (pas le contrôle CRC). */
function blockCipherSuite(name: string, make: () => Promise<BlockCipher>, secret = true): void {
  describe(`fichier scellé par blocs (${name})`, () => {
    it('aller-retour, fichier vide, bloc exact et bloc final court', async () => {
      const c = await make();
      for (const n of [0, 1, B - 1, B, B + 1, 5 * B, 5 * B + 17]) {
        const plain = data(n);
        const sealed = await sealFile(c, 'f', plain, B);
        expect(sealed.length).toBe(n + Math.max(1, Math.ceil(n / B)) * (c.nonceBytes + c.tagBytes));
        expect(await openFile(c, 'f', sealed, B)).toEqual(plain);
      }
    });

    it.skipIf(!secret)("le texte chiffré ne contient pas le clair, et deux scellés diffèrent (nonce aléatoire)", async () => {
      const c = await make();
      const plain = new TextEncoder().encode('+999649662258 '.repeat(200));
      const a = await sealFile(c, 'f', plain, B);
      const b = await sealFile(c, 'f', plain, B);
      expect(new TextDecoder('latin1').decode(a)).not.toContain('+999649662258');
      expect(a).not.toEqual(b);
    });

    it('refuse un bit modifié, un bloc échangé, un fichier renommé, un fichier tronqué, une mauvaise clé', async () => {
      const c = await make();
      const plain = data(4 * B);
      const sealed = await sealFile(c, 'f', plain, B);
      const full = B + c.nonceBytes + c.tagBytes;

      const flipped = sealed.slice();
      flipped[full + 40]! ^= 1;
      await expect(openFile(c, 'f', flipped, B)).rejects.toThrow(DecryptError);

      const swapped = sealed.slice();
      swapped.set(sealed.subarray(0, full), full);
      swapped.set(sealed.subarray(full, 2 * full), 0);
      await expect(openFile(c, 'f', swapped, B)).rejects.toThrow(DecryptError);

      await expect(openFile(c, 'g', sealed, B)).rejects.toThrow(DecryptError);
      await expect(openFile(c, 'f', sealed.subarray(0, 3 * full), B)).rejects.toThrow(DecryptError);
      await expect(openFile(c, 'f', sealed.subarray(0, sealed.length - 1), B)).rejects.toThrow(DecryptError);

      // Allongé d'un bloc valide d'un autre scellé du même fichier (même id, même clé) : refusé, car
      // l'ancien dernier bloc a été scellé comme dernier.
      const longer = await sealFile(c, 'f', data(5 * B), B);
      const extended = new Uint8Array(sealed.length + full);
      extended.set(sealed, 0);
      extended.set(longer.subarray(4 * full, 5 * full), sealed.length);
      await expect(openFile(c, 'f', extended, B)).rejects.toThrow(DecryptError);
      // Tronqué au début du scellé plus long : son 4e bloc n'est pas un dernier bloc.
      await expect(openFile(c, 'f', longer.subarray(0, 4 * full), B)).rejects.toThrow(DecryptError);

    });
  });
}

blockCipherSuite('AES-256-GCM', () => aesGcm(KEY));
blockCipherSuite('sans clé, CRC-32', async () => CHECKSUM, false);

// Module construit par npm run build:crypto.
const WASM = new URL('../../rust/neuronedb-crypto/neuronedb_crypto.wasm', import.meta.url);
blockCipherSuite('XChaCha20-Poly1305, Rust/WASM', async () => xchacha(KEY, await readFile(WASM)));

describe('clé et données associées', () => {
  it('mauvaise clé refusée (AES-256-GCM)', async () => {
    const sealed = await sealFile(await aesGcm(KEY), 'f', data(3000), B);
    const wrong = await aesGcm(Uint8Array.from(KEY, (b) => b ^ 0xff));
    await expect(openFile(wrong, 'f', sealed, B)).rejects.toThrow(DecryptError);
  });

  it('mauvaise clé refusée (XChaCha20-Poly1305)', async () => {
    const wasm = await readFile(WASM);
    const sealed = await sealFile(await xchacha(KEY, wasm), 'f', data(3000), B);
    await expect(openFile(await xchacha(Uint8Array.from(KEY, (b) => b ^ 0xff), wasm), 'f', sealed, B)).rejects.toThrow(DecryptError);
  });

  it('XChaCha20-Poly1305 : même résultat que le vecteur de test de draft-irtf-cfrg-xchacha (A.3.1)', async () => {
    // Vecteur publié : https://datatracker.ietf.org/doc/html/draft-irtf-cfrg-xchacha-03#appendix-A.3.1
    const h = (s: string) => Uint8Array.from(s.match(/../g)!.map((b) => parseInt(b, 16)));
    const key = h('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f');
    const nonce = h('404142434445464748494a4b4c4d4e4f5051525354555657');
    const aad = h('50515253c0c1c2c3c4c5c6c7');
    const plain = new TextEncoder().encode("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.");
    const c = await xchacha(key, await readFile(WASM));
    const sealed = new Uint8Array(24 + plain.length + 16);
    sealed.set(nonce, 0);
    // seal tire son propre nonce : on vérifie donc le déchiffrement du texte chiffré publié.
    const ct = h(
      'bd6d179d3e83d43b9576579493c0e939572a1700252bfaccbed2902c21396cbb731c7f1b0b4aa6440bf3a82f4eda7e39ae64c6708c54c216cb96b72e1213b4522f8c9ba40db5d945b11b69b982c1bb9e3f3fac2bc369488f76b2383565d3fff921f9664c97637da9768812f615c68b13b52e',
    );
    const tag = h('c0875924c1c7987947deafd8780acf49');
    sealed.set(ct, 24);
    sealed.set(tag, 24 + ct.length);
    const out = new Uint8Array(plain.length);
    await c.open(sealed, aad, out);
    expect(out).toEqual(plain);
  });

  it('refuse une clé qui ne fait pas 32 octets', async () => {
    await expect(aesGcm(new Uint8Array(16))).rejects.toThrow(RangeError);
  });

  it('données associées distinctes par fichier, bloc et drapeau de dernier bloc', () => {
    const all = [blockAad('a', 0, 2), blockAad('a', 1, 2), blockAad('a', 0, 1), blockAad('b', 0, 2), blockAad('ab', 0, 2)];
    expect(new Set(all.map((x) => x.join(','))).size).toBe(all.length);
    // Le nombre de blocs n'entre plus dans les données associées : seul compte « dernier ou non ».
    expect(blockAad('a', 0, 2)).toEqual(blockAad('a', 0, 3));
  });
});
