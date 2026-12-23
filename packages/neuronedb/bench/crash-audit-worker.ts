/// <reference lib="webworker" />
// Audit en lecture seule d'une base du banc de crash (sans le moteur, qui purgerait les orphelins) :
// fichiers présents et référencés, cohérence interne de chaque segment.

import { BlockCache } from '../src/storage/cache';
import { FileNotFoundError, OpfsDir } from '../src/storage/fs';
import { Manifest } from '../src/storage/manifest';
import { FILE_ROLES, indexFileNames, Segment, type SegmentMeta } from '../src/storage/segment';

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = async (ev: MessageEvent<{ key: Uint8Array | null }>) => {
  try {
    const dir = await OpfsDir.at(['neuronedb', 'crash']);
    const files = await dir.list();
    const found = await Manifest.open<{ collections: Record<string, { segments: SegmentMeta[] }>; flushedSeq: number }>(dir, ev.data.key);
    if (found === null) throw new Error('pas de manifeste');
    const { manifest, body } = found;
    const cache = new BlockCache(16 << 20, 65536);
    const report: unknown[] = [];
    const referenced = new Set<string>(['manifest-0', 'manifest-1']);
    for (const meta of body.collections['c']!.segments) {
      const r: Record<string, unknown> = { id: meta.id, docs: meta.docs, edges: meta.edges, n: meta.n, hasBodies: meta.hasBodies };
      for (const role of FILE_ROLES) referenced.add(meta.files[role]);
      for (const f of Object.values(meta.indexes ?? {})) for (const x of indexFileNames(f)) referenced.add(x);
      r.missing = FILE_ROLES.filter((role) => !files.includes(meta.files[role]));
      try {
        const seg = await Segment.open(dir, manifest.ring, cache, meta);
        const ids = await seg.idsAt(0, meta.docs);
        let unsorted = 0;
        for (let i = 1; i < ids.length; i++) if (!(ids[i - 1]! < ids[i]!)) unsorted++;
        const pos = await seg.positions(ids);
        let misplaced = 0;
        pos.forEach((p, i) => p !== i && misplaced++);
        r.unsorted = unsorted;
        r.misplaced = misplaced;
        r.sample = ids.slice(0, 3);
        if (meta.edges > 0) {
          const dp = await seg.docPosAt(0, meta.docs);
          r.docPosOut = Array.from(dp).filter((p) => p >= 2 * meta.edges).length;
        }
        seg.close();
      } catch (err) {
        r.openError = err instanceof FileNotFoundError ? `fichier absent ${err.message}` : String(err);
      }
      report.push(r);
    }
    scope.postMessage({ ok: true, generation: manifest.currentGeneration, flushedSeq: body.flushedSeq, files: files.length, orphans: files.filter((f) => !referenced.has(f)).length, segments: report });
  } catch (err) {
    scope.postMessage({ ok: false, message: String(err) });
  }
};
