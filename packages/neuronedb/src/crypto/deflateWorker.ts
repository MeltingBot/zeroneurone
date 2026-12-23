// Worker auxiliaire de compression (`deflatePool.ts`) : compresse en deflate brut les blocs que le
// Worker du moteur lui confie, pour que la compression ne prenne pas son thread (dans le navigateur,
// CompressionStream compresse sur le thread qui l'appelle). Ne voit que des blocs clairs déjà découpés,
// jamais de clé : le scellement reste dans le Worker qui l'a lancé. Ce Worker est celui du moteur, ou un
// auxiliaire de chargement en masse (`bulkWorker.ts`) pendant la fusion d'un paquet de lots.

interface Job {
  id: number;
  data: ArrayBuffer;
  /** Décompresser (inflate) plutôt que compresser : la longueur attendue du clair. */
  inflate?: number;
}

const scope = self as unknown as { onmessage: ((e: MessageEvent<Job>) => void) | null; postMessage(m: unknown, transfer?: Transferable[]): void };

scope.onmessage = async (e) => {
  const { id, data, inflate } = e.data;
  try {
    const stream = new Blob([data]).stream().pipeThrough(inflate === undefined ? new CompressionStream('deflate-raw') : new DecompressionStream('deflate-raw'));
    const parts: Uint8Array[] = [];
    let n = 0;
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      n += value.length;
      if (inflate !== undefined && n > inflate) throw new Error('Bloc compressé plus long que son clair');
    }
    if (inflate !== undefined && n !== inflate) throw new Error('Bloc compressé plus court que son clair');
    const out = new Uint8Array(n);
    let at = 0;
    for (const p of parts) (out.set(p, at), (at += p.length));
    new Uint8Array(data).fill(0);
    scope.postMessage({ id, out: out.buffer }, [out.buffer]);
  } catch (err) {
    new Uint8Array(data).fill(0);
    scope.postMessage({ id, error: String((err as Error)?.message ?? err) });
  }
};
