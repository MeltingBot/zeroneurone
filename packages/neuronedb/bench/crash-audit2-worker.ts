/// <reference lib="webworker" />
// Audit du moteur sur une base du banc de crash : pour des ids donnés, segments qui les contiennent,
// masques qui les visent, état du miroir du journal. Ouvre le moteur (la purge des orphelins peut s'appliquer).
import { Engine } from '../src/engine';
import { OpfsDir } from '../src/storage/fs';

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = async (ev: MessageEvent<{ key: Uint8Array | null; ids: string[] }>) => {
  try {
    const engine = await Engine.open(await OpfsDir.at(['neuronedb', 'crash']), { key: ev.data.key });
    const e = engine as unknown as { colls: Map<string, any>; journal: any; body: any };
    const c = e.colls.get('c');
    const out: unknown[] = [];
    for (const id of ev.data.ids) {
      const segs = [];
      for (const seg of c.segments) {
        const [p] = await seg.positions([id]);
        const m = c.masks.get(seg.meta.id)?.byId.get(id);
        segs.push({ seg: seg.meta.id, pos: p, masked: m ?? null, carried: seg.masks.filter((x: any) => x.id === id) });
      }
      out.push({ id, segs, inDelta: c.docs.get(id) ?? null, deltaMasks: c.deltaMasks.filter((x: any) => x.id === id) });
    }
    const maskTargets: Record<string, number> = {};
    for (const [seg, ms] of c.masks) maskTargets[seg] = ms.size;
    scope.postMessage({ ok: true, flushedSeq: e.body.flushedSeq, journalSeq: e.journal.lastSeq, journalBytes: e.journal.bytes, maskTargets, segments: c.segments.map((s: any) => s.meta.id), delta: { docs: c.docs.size, masks: c.deltaMasks.length }, out });
  } catch (err) {
    scope.postMessage({ ok: false, message: String(err), stack: (err as Error).stack });
  }
};
