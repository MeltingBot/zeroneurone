import { describe, it, expect } from 'vitest';
import {
  parseRelayFrame, buildCheckpointFrame, isLiveOnlyMessage, formatSince, isRelayFrame, MARK0, MARK1, FRAME,
} from './relayFrames';
import { RelayCursorStore } from './relayCursor';

function frame(type: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(3 + body.length);
  out.set([MARK0, MARK1, type]);
  out.set(body, 3);
  return out;
}
function u64(n: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n));
  return b;
}
const json = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

describe('relayFrames', () => {
  it('reads the frames of the relay', () => {
    expect(parseRelayFrame(frame(FRAME.HELLO, json({ v: 1, epoch: 'ab', head: 7, maxMessage: 10 }))))
      .toEqual({ type: 'hello', hello: { v: 1, epoch: 'ab', head: 7, maxMessage: 10 } });
    const msg = parseRelayFrame(frame(FRAME.MSG, new Uint8Array([...u64(2 ** 40 + 3), 9, 8])));
    expect(msg).toMatchObject({ type: 'msg', seq: 2 ** 40 + 3 });
    expect(Array.from((msg as { payload: Uint8Array }).payload)).toEqual([9, 8]);
    expect(parseRelayFrame(frame(FRAME.SKIP, u64(12)))).toEqual({ type: 'skip', seq: 12 });
    const live = parseRelayFrame(frame(FRAME.LIVE, new Uint8Array([0xe2, 0xe2, 1])));
    expect(Array.from((live as { payload: Uint8Array }).payload)).toEqual([0xe2, 0xe2, 1]);
    expect(parseRelayFrame(frame(FRAME.CONTROL, json({ type: 'not-kept' })))).toEqual({ type: 'control', control: { type: 'not-kept' } });
    expect(parseRelayFrame(frame(99, new Uint8Array()))).toEqual({ type: 'unknown' });
    expect(parseRelayFrame(frame(FRAME.MSG, new Uint8Array(3)))).toEqual({ type: 'unknown' });
  });

  it('never mistakes a y-websocket or an encrypted message for a frame', () => {
    for (const first of [0, 1, 2, 3, 0xe2]) {
      expect(isRelayFrame(new Uint8Array([first, MARK1, 2, 0, 0]))).toBe(false);
      expect(parseRelayFrame(new Uint8Array([first, 0xe2, 5]))).toBeNull();
    }
  });

  it('writes the checkpoint header in clear, then the message', () => {
    const id = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const out = buildCheckpointFrame({ id, i: 2, n: 5, covers: 123456789 }, new Uint8Array([0xe2, 0xe2, 42]));
    const view = new DataView(out.buffer);
    expect(Array.from(out.subarray(0, 3))).toEqual([MARK0, MARK1, FRAME.CHECKPOINT]);
    expect(Array.from(out.subarray(3, 11))).toEqual(Array.from(id));
    expect(view.getUint32(11)).toBe(2);
    expect(view.getUint32(15)).toBe(5);
    expect(Number(view.getBigUint64(19))).toBe(123456789);
    expect(Array.from(out.subarray(27))).toEqual([0xe2, 0xe2, 42]);
  });

  it('tells messages that only make sense live', () => {
    expect(isLiveOnlyMessage(new Uint8Array([0, 0, 1]))).toBe(true);   // sync step 1
    expect(isLiveOnlyMessage(new Uint8Array([1, 4]))).toBe(true);      // awareness
    expect(isLiveOnlyMessage(new Uint8Array([3]))).toBe(true);         // query awareness
    expect(isLiveOnlyMessage(new Uint8Array([0, 1, 2]))).toBe(false);  // sync step 2
    expect(isLiveOnlyMessage(new Uint8Array([0, 2, 2]))).toBe(false);  // update
    expect(isLiveOnlyMessage(new Uint8Array([2, 0]))).toBe(false);     // auth
  });

  it('formats the resume cursor', () => {
    expect(formatSince(null)).toBe('0');
    expect(formatSince({ epoch: 'abc', seq: 4 })).toBe('abc:4');
  });
});

describe('RelayCursorStore', () => {
  function storage() {
    const map = new Map<string, string>();
    return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
  }

  it('groups writes and keeps one cursor per room', () => {
    const s = storage();
    const store = new RelayCursorStore(s, 10_000);
    store.set('a', { epoch: 'e', seq: 1 });
    store.set('a', { epoch: 'e', seq: 2 });
    store.set('b', { epoch: 'f', seq: 9 });
    expect(s.map.size).toBe(0);
    expect(store.get('a')).toEqual({ epoch: 'e', seq: 2 });
    store.flush();
    expect(s.map.size).toBe(2);
    expect(new RelayCursorStore(s).get('a')).toEqual({ epoch: 'e', seq: 2 });
    store.clear('a');
    expect(store.get('a')).toBeNull();
    expect(store.get('b')).toEqual({ epoch: 'f', seq: 9 });
  });

  it('ignores a damaged cursor', () => {
    const s = storage();
    s.map.set('zeroneurone-relay-cursor:a', '{"epoch":1,"seq":-3}');
    s.map.set('zeroneurone-relay-cursor:b', 'pas du json');
    const store = new RelayCursorStore(s);
    expect(store.get('a')).toBeNull();
    expect(store.get('b')).toBeNull();
  });
});
