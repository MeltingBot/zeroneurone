import { ENGINE_NAMES, type EngineName } from './engines/types';
import type { BenchRequest, BenchResult, WorkerMessage } from './worker';

declare global {
  interface Window {
    __benchResult?: { ok: true; result: BenchResult } | { ok: false; message: string; stack?: string };
  }
}

const params = new URLSearchParams(location.search);
// Un nom inconnu est une erreur : retomber sur un autre moteur écrirait ses résultats sous le mauvais nom.
function engineParam(): EngineName {
  const name = params.get('engine') ?? 'sqlite';
  const found = ENGINE_NAMES.find((e) => e === name);
  if (found === undefined) {
    const message = `Moteur inconnu : ${name}`;
    window.__benchResult = { ok: false, message };
    throw new Error(message);
  }
  return found;
}
const req: BenchRequest = {
  engine: engineParam(),
  reuse: params.get('reuse') === '1',
  size: params.get('size') ?? 'small',
  runs: Number(params.get('runs') ?? 20),
  budgetMs: Number(params.get('budget') ?? 120_000),
  cacheMiB: params.get('cache') === null ? null : Number(params.get('cache')),
  blockKiB: params.get('block') === null ? null : Number(params.get('block')),
  segments: Number(params.get('segments') ?? 0),
};
const out = document.getElementById('log')!;
const print = (text: string) => {
  out.textContent += text + '\n';
  console.log(`[bench] ${text}`);
};

print(`banc ${req.engine}${req.cacheMiB === null ? '' : ` (cache ${req.cacheMiB} Mio)`}${req.blockKiB === null ? '' : ` (blocs de ${req.blockKiB} Kio)`}, jeu ${req.size}, ${req.runs} cas par requête`);
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
worker.onmessage = (ev: MessageEvent<WorkerMessage>) => {
  const m = ev.data;
  if (m.type === 'log') print(m.text);
  else if (m.type === 'done') {
    print('terminé');
    window.__benchResult = { ok: true, result: m.result };
  } else {
    print(`erreur : ${m.message}`);
    window.__benchResult = { ok: false, message: m.message, stack: m.stack };
  }
};
worker.onerror = (ev) => {
  print(`erreur du Worker : ${ev.message}`);
  window.__benchResult = { ok: false, message: ev.message };
};
worker.postMessage(req);
