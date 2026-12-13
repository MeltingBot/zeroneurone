// Worker auxiliaire de compression (`deflatePool.ts`) : compresse en deflate brut les blocs que le
// Worker du moteur lui confie, pour que la compression ne prenne pas son thread (dans le navigateur,
// CompressionStream compresse sur le thread qui l'appelle). Ne voit que des blocs clairs déjà découpés,
// jamais de clé : le scellement reste dans le Worker qui l'a lancé. Ce Worker est celui du moteur, ou un
// auxiliaire de chargement en masse (`bulkWorker.ts`) pendant la fusion d'un paquet de lots.

interface Job {
  id: number;
  data: ArrayBuffer;
}

const scope = self as unknown as { onmessage: ((e: MessageEvent<Job>) => void) | null; postMessage(m: unknown, transfer?: Transferable[]): void };

scope.onmessage = async (e) => {
  const { id, data } = e.data;
  try {
    const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const parts: Uint8Array[] = [];
    let n = 0;
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      n += value.length;
    }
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
