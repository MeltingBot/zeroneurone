// Registre des Workers du moteur (client) : un Worker est retenu de sa création à son arrêt, pour que
// le navigateur ne le collecte pas pendant un appel (Firefox l'arrêtait alors sans erreur, et `open`
// attendait sans fin). Faux Worker : le registre, pas la collecte, est vérifiable sous Node.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveEngineWorkers, NeuroneDB } from '../../src/client/index';

interface Sent {
  id: number;
  req: { op: string };
}

class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: { message: string; preventDefault(): void }) => void) | null = null;
  readonly sent: Sent[] = [];
  terminated = false;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(msg: Sent): void {
    this.sent.push(msg);
  }
  terminate(): void {
    this.terminated = true;
  }
  /** Le Worker tombe (script en erreur) : événement `error`. */
  fail(): void {
    this.onerror?.({ message: 'tombé', preventDefault() {} });
  }
  /** Répond à la dernière requête `op` reçue. */
  reply(op: string, ok: boolean, result: unknown = null): void {
    const req = [...this.sent].reverse().find((m) => m.req.op === op);
    if (req === undefined) throw new Error(`aucune requête ${op}`);
    this.onmessage?.({ data: ok ? { id: req.id, ok: true, result } : { id: req.id, ok: false, error: { code: 'CORRUPT', message: 'abîmée' } } });
  }
}

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 1));
  expect(cond()).toBe(true);
}

describe('client : Workers du moteur retenus jusqu à leur arrêt', () => {
  let base = 0;
  const live = () => liveEngineWorkers() - base; // relatif : un test en échec ne fait pas échouer les suivants
  beforeEach(() => {
    base = liveEngineWorkers();
    FakeWorker.all = [];
    vi.stubGlobal('Worker', FakeWorker);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('open : retenu pendant l appel, toujours après, libéré à la fermeture', async () => {
    const opening = NeuroneDB.open({ name: 'live-a' });
    await until(() => FakeWorker.all[0]?.sent.some((m) => m.req.op === 'open') === true);
    const w = FakeWorker.all[0]!;
    expect(live()).toBe(1); // seul le registre le désigne, hors du cycle Worker ↔ Rpc
    w.reply('open', true);
    const db = await opening;
    expect(live()).toBe(1);
    const closing = db.close();
    await until(() => w.sent.some((m) => m.req.op === 'close'));
    w.reply('close', true);
    await closing;
    expect(w.terminated).toBe(true);
    expect(live()).toBe(0);
  });

  it('open en échec : Worker arrêté et libéré', async () => {
    const opening = NeuroneDB.open({ name: 'live-b' });
    await until(() => FakeWorker.all[0]?.sent.some((m) => m.req.op === 'open') === true);
    expect(live()).toBe(1);
    FakeWorker.all[0]!.reply('open', false);
    await expect(opening).rejects.toMatchObject({ code: 'CORRUPT' });
    expect(FakeWorker.all[0]!.terminated).toBe(true);
    expect(live()).toBe(0);
  });

  it('copy : retenu pendant la copie, libéré après', async () => {
    const copying = NeuroneDB.copy('live-c', 'live-d');
    await until(() => FakeWorker.all[0]?.sent.some((m) => m.req.op === 'copy') === true);
    expect(live()).toBe(1);
    FakeWorker.all[0]!.reply('copy', true, { files: 1, bytes: 10 });
    expect(await copying).toEqual({ files: 1, bytes: 10 });
    expect(live()).toBe(0);
  });

  it('copy en échec : Worker arrêté et libéré', async () => {
    const copying = NeuroneDB.copy('live-e', 'live-f');
    await until(() => FakeWorker.all[0]?.sent.some((m) => m.req.op === 'copy') === true);
    FakeWorker.all[0]!.reply('copy', false);
    await expect(copying).rejects.toMatchObject({ code: 'CORRUPT' });
    expect(FakeWorker.all[0]!.terminated).toBe(true);
    expect(live()).toBe(0);
  });

  it('recover : retenu pendant la récupération, libéré après, réussie ou non', async () => {
    for (const ok of [true, false]) {
      FakeWorker.all = [];
      const recovering = NeuroneDB.recover('live-g', 'live-h');
      await until(() => FakeWorker.all[0]?.sent.some((m) => m.req.op === 'recover') === true);
      expect(live()).toBe(1);
      FakeWorker.all[0]!.reply('recover', ok, { collections: [] });
      if (ok) await recovering;
      else await expect(recovering).rejects.toMatchObject({ code: 'CORRUPT' });
      expect(FakeWorker.all[0]!.terminated).toBe(true);
      expect(live()).toBe(0);
    }
  });

  it('Worker tombé : les appels sont rejetés tout de suite, close se termine, arrête et libère', async () => {
    const opening = NeuroneDB.open({ name: 'live-i' });
    await until(() => FakeWorker.all[0]?.sent.some((m) => m.req.op === 'open') === true);
    const w = FakeWorker.all[0]!;
    w.reply('open', true);
    const db = await opening;
    w.fail();
    const sent = w.sent.length;
    await expect(db.get('c', 'x')).rejects.toMatchObject({ code: 'CLOSED' });
    expect(w.sent.length).toBe(sent); // rien posté à un Worker mort
    await db.close(); // n'attend pas une réponse qui ne viendra pas
    expect(w.sent.some((m) => m.req.op === 'close')).toBe(false);
    expect(w.terminated).toBe(true);
    expect(live()).toBe(0);
    await db.close(); // une seconde fois : rien
    expect(live()).toBe(0);
  });
});
