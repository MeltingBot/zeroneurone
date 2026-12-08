// Worker du banc de la récupération dans le navigateur : abîme une base fermée comme le banc Node
// (bench/recover.ts) : un octet inversé à la position 40 du fichier `role` de chaque segment de la
// collection, lus dans le manifeste. Dans un Worker : les fichiers OPFS s'y ouvrent en accès synchrone.

import { OpfsDir } from '../src/storage/fs';
import { Manifest } from '../src/storage/manifest';

interface Req {
  name: string;
  key: Uint8Array;
  collection: string;
  role: 'bodyBytes' | 'docBytes' | 'masks';
}

self.onmessage = async (e: MessageEvent<Req>) => {
  try {
    const { name, key, collection, role } = e.data;
    const dir = await OpfsDir.at(['neuronedb', name]);
    type Body = { collections: Record<string, { segments: { files: Record<string, string> }[] }> };
    const opened = await Manifest.open<Body>(dir, key);
    if (opened === null) throw new Error(`Pas de manifeste lisible : ${name}`);
    let n = 0;
    for (const seg of opened.body.collections[collection]!.segments) {
      const f = await dir.open(seg.files[role]!, false);
      try {
        const b = new Uint8Array(1);
        f.read(b, 40);
        b[0] = b[0]! ^ 0xff;
        f.write(b, 40);
        f.flush();
        n++;
      } finally {
        f.close();
      }
    }
    self.postMessage({ ok: true, segments: n });
  } catch (err) {
    self.postMessage({ ok: false, message: (err as Error).message });
  }
};
