/** Lit un fichier NDJSON en flux et renvoie ses enregistrements par lots. */
export async function* ndjsonBatches<T>(url: string, batchSize: number): AsyncGenerator<T[]> {
  const res = await fetch(url);
  if (!res.ok || res.body === null) throw new Error(`Lecture impossible de ${url} : HTTP ${res.status}`);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  let batch: T[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    const text = done ? rest : rest + value;
    const lines = text.split('\n');
    rest = done ? '' : lines.pop()!;
    for (const line of lines) {
      if (line.length === 0) continue;
      batch.push(JSON.parse(line) as T);
      if (batch.length >= batchSize) {
        yield batch;
        batch = [];
      }
    }
    if (done) break;
  }
  if (batch.length > 0) yield batch;
}

export async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Lecture impossible de ${url} : HTTP ${res.status}`);
  return (await res.json()) as T;
}
