/// <reference lib="webworker" />
// Inspection brute d'OPFS, commune aux bancs : inventaire des fichiers et recherche de marqueurs en clair.

export type PlaintextHit = { path: string; marker: string; offset: number };

/** Parcourt tous les fichiers OPFS à la recherche des marqueurs (ASCII), par tranches qui se chevauchent. */
export async function plaintextScan(markers: string[]): Promise<PlaintextHit[]> {
  const found: PlaintextHit[] = [];
  const overlap = Math.max(...markers.map((m) => m.length));
  const latin1 = new TextDecoder('latin1');
  const walk = async (dir: FileSystemDirectoryHandle, prefix: string): Promise<void> => {
    for await (const [name, handle] of (dir as unknown as AsyncIterable<[string, FileSystemHandle]>)) {
      const path = `${prefix}/${name}`;
      if (handle.kind === 'directory') {
        await walk(handle as FileSystemDirectoryHandle, path);
        continue;
      }
      const file = await (handle as FileSystemFileHandle).getFile();
      const pending = new Set(markers);
      const CHUNK = 8 << 20;
      for (let at = 0; at < file.size && pending.size > 0; at += CHUNK) {
        const start = Math.max(0, at - overlap);
        const text = latin1.decode(new Uint8Array(await file.slice(start, at + CHUNK).arrayBuffer()));
        for (const m of [...pending]) {
          const i = text.indexOf(m);
          if (i >= 0) {
            found.push({ path, marker: m, offset: start + i });
            pending.delete(m);
          }
        }
      }
    }
  };
  await walk(await navigator.storage.getDirectory(), '');
  return found;
}

export async function opfsInventory(): Promise<{ path: string; bytes: number }[]> {
  const out: { path: string; bytes: number }[] = [];
  const walk = async (dir: FileSystemDirectoryHandle, prefix: string): Promise<void> => {
    for await (const [name, handle] of (dir as unknown as AsyncIterable<[string, FileSystemHandle]>)) {
      const path = `${prefix}/${name}`;
      if (handle.kind === 'directory') await walk(handle as FileSystemDirectoryHandle, path);
      else out.push({ path, bytes: (await (handle as FileSystemFileHandle).getFile()).size });
    }
  };
  await walk(await navigator.storage.getDirectory(), '');
  return out;
}
