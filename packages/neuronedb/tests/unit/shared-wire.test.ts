import { describe, expect, it } from 'vitest';
import { decodeValue, encodeValue, importSharedKey, Session, TO_FOLLOWER, TO_LEADER } from '../../src/sharedWire';

const KEY = new Uint8Array(32).map((_, i) => i + 1);
const OTHER = new Uint8Array(32).fill(7);
const NONCES = { follower: new Uint8Array(32).fill(3), leader: new Uint8Array(32).fill(4) };

/** Les deux côtés d'une session : suiveur et meneur. */
async function pair(followerKey = KEY, leaderKey = KEY): Promise<{ f: Session; l: Session }> {
  const f = await Session.derive(await importSharedKey(followerKey), NONCES, 'client-1', TO_LEADER);
  const l = await Session.derive(await importSharedKey(leaderKey), NONCES, 'client-1', TO_FOLLOWER);
  return { f, l };
}

async function sealed(s: Session, msg: unknown): Promise<{ n: number; data: Uint8Array }> {
  let out!: { n: number; data: Uint8Array };
  await s.seal(msg, (n, data) => (out = { n, data }));
  return out;
}

describe('encodage des messages entre onglets', () => {
  it('garde ce que garde le clonage structuré : tableaux typés, dates, nombres non finis, undefined, bigint', () => {
    const v = {
      counts: new Uint32Array([1, 2, 3]),
      f: new Float64Array([0.5, -1]),
      sub: new Uint8Array([9, 8, 7, 6]).subarray(1, 3),
      buf: new Uint8Array([1, 2]).buffer,
      d: new Date(5),
      n: [NaN, Infinity, -Infinity, -0, 1.5],
      u: [undefined, null],
      b: 12345678901234567890n,
      s: 'Élément « é »',
    };
    const back = decodeValue(encodeValue(v)) as typeof v;
    expect(back.counts).toBeInstanceOf(Uint32Array);
    expect(Array.from(back.counts)).toEqual([1, 2, 3]);
    expect(Array.from(back.f)).toEqual([0.5, -1]);
    expect(Array.from(back.sub)).toEqual([8, 7]);
    expect(new Uint8Array(back.buf)).toEqual(new Uint8Array([1, 2]));
    expect(back.d).toEqual(new Date(5));
    expect(back.n[0]).toBeNaN();
    expect(back.n.slice(1, 3)).toEqual([Infinity, -Infinity]);
    expect(Object.is(back.n[3], -0)).toBe(true);
    expect(back.u).toEqual([undefined, null]);
    expect(back.b).toBe(12345678901234567890n);
    expect(back.s).toBe(v.s);
  });

  it('un document dont une clé ressemble au marqueur interne revient tel quel', () => {
    const v = { '\u0000ndb': 't', k: 'Uint8Array', v: 'AAAA', x: { '\u0000ndb': 'u' } };
    expect(decodeValue(encodeValue(v))).toEqual(v);
  });
});

describe('session chiffrée entre onglets', () => {
  it('preuve de la clé : acceptée avec la même clé, refusée avec une autre', async () => {
    const ok = await pair();
    expect(await ok.l.verify('hello', await ok.f.proof('hello'))).toBe(true);
    const ko = await pair(OTHER, KEY);
    expect(await ko.l.verify('hello', await ko.f.proof('hello'))).toBe(false);
    expect(await ko.l.verify('hello', 'pas des octets')).toBe(false);
  });

  it('preuve d’accueil du meneur distincte de celle du suiveur', async () => {
    const { f, l } = await pair();
    expect(await f.verify('welcome', await l.proof('welcome'))).toBe(true);
    expect(await f.verify('welcome', await f.proof('hello'))).toBe(false);
  });

  it('un autre nonce de suiveur donne une autre clé (un défi rejoué ne redonne pas une clé déjà employée)', async () => {
    const base = await importSharedKey(KEY);
    const f1 = await Session.derive(base, NONCES, 'client-1', TO_LEADER);
    const l2 = await Session.derive(base, { follower: new Uint8Array(32).fill(9), leader: NONCES.leader }, 'client-1', TO_FOLLOWER);
    const m = await sealed(f1, 'secret');
    expect(await l2.open(m.n, m.data)).toBeNull();
  });

  it('messages dans les deux sens, dans l’ordre', async () => {
    const { f, l } = await pair();
    for (let i = 0; i < 5; i++) {
      const m = await sealed(f, { k: 'req', id: i });
      expect(await l.open(m.n, m.data)).toEqual({ k: 'req', id: i });
    }
    const r = await sealed(l, { k: 'reply', counts: new Uint32Array([4]) });
    const back = (await f.open(r.n, r.data)) as { counts: Uint32Array };
    expect(Array.from(back.counts)).toEqual([4]);
  });

  it('un message rejoué, réordonné, altéré, ou renvoyé dans l’autre sens est refusé', async () => {
    const { f, l } = await pair();
    const m1 = await sealed(f, 'un');
    const m2 = await sealed(f, 'deux');
    expect(await l.open(m2.n, m2.data)).toBe('deux');
    expect(await l.open(m1.n, m1.data)).toBeNull(); // en arrière
    expect(await l.open(m2.n, m2.data)).toBeNull(); // rejoué
    const m3 = await sealed(f, 'trois');
    const bad = new Uint8Array(m3.data);
    bad[0]! ^= 1;
    expect(await l.open(m3.n, bad)).toBeNull(); // altéré
    expect(await l.open(m3.n + 1, m3.data)).toBeNull(); // compteur changé : autre nonce
    expect(await l.open(m3.n, m3.data)).toBe('trois');
    // Un message du suiveur renvoyé au suiveur (autre sens) ne se déchiffre pas.
    const m4 = await sealed(f, 'quatre');
    expect(await f.open(m4.n, m4.data)).toBeNull();
    expect(l.rejected).toBe(4);
  });

  it('une autre clé ne déchiffre rien', async () => {
    const { f } = await pair();
    const { l } = await pair(OTHER, OTHER);
    const m = await sealed(f, 'secret');
    expect(await l.open(m.n, m.data)).toBeNull();
  });
});
