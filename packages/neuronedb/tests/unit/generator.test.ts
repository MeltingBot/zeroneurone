import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generate } from '../../generator/generate';
import { haversineMeters } from '../../generator/geo';
import { isValidImei } from '../../generator/ids';
import { DAY_MS, HOUR_MS } from '../../generator/presets';
import type {
  CallRecord,
  GroundTruth,
  IdentifierRecord,
  Manifest,
  MessageRecord,
  PositionRecord,
} from '../../generator/types';

const SEED = 'test-seed';
let root: string;
let dirA: string;
let manifest: Manifest;
let gt: GroundTruth;
let identifiers: IdentifierRecord[];
let calls: CallRecord[];
let positions: PositionRecord[];
let messages: MessageRecord[];

async function readNdjson<T>(dir: string, files: string[]): Promise<T[]> {
  const out: T[] = [];
  for (const f of files) {
    for (const line of (await readFile(join(dir, f), 'utf8')).split('\n')) if (line) out.push(JSON.parse(line) as T);
  }
  return out;
}

async function digest(dir: string, m: Manifest): Promise<string> {
  const h = createHash('sha256');
  for (const f of [...Object.values(m.files).flat(), m.groundTruth]) h.update(await readFile(join(dir, f)));
  return h.digest('hex');
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'neuronedb-gen-'));
  dirA = join(root, 'a');
  manifest = await generate({ size: 'small', seed: SEED, outDir: dirA, linesPerChunk: 20_000 });
  gt = JSON.parse(await readFile(join(dirA, manifest.groundTruth), 'utf8')) as GroundTruth;
  identifiers = await readNdjson(dirA, manifest.files.identifiers);
  calls = await readNdjson(dirA, manifest.files.calls);
  positions = await readNdjson(dirA, manifest.files.positions);
  messages = await readNdjson(dirA, manifest.files.messages);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('reproductibilité', () => {
  it('produit des fichiers identiques avec la même graine', async () => {
    const dirB = join(root, 'b');
    const m = await generate({ size: 'small', seed: SEED, outDir: dirB, linesPerChunk: 20_000 });
    expect(await digest(dirB, m)).toBe(await digest(dirA, manifest));
  });

  it('produit des fichiers différents avec une autre graine', async () => {
    const dirC = join(root, 'c');
    const m = await generate({ size: 'small', seed: `${SEED}-autre`, outDir: dirC, linesPerChunk: 20_000 });
    expect(await digest(dirC, m)).not.toBe(await digest(dirA, manifest));
  });
});

describe('format', () => {
  it('découpe en plusieurs fichiers et respecte les compteurs du manifeste', () => {
    expect(manifest.files.calls.length).toBeGreaterThan(1);
    expect(identifiers).toHaveLength(manifest.counts.identifiers);
    expect(calls).toHaveLength(manifest.counts.calls);
    expect(positions).toHaveLength(manifest.counts.positions);
    expect(messages).toHaveLength(manifest.counts.messages);
    expect(manifest.counts.identifiers).toBe(2_000);
    expect(manifest.counts.calls).toBeGreaterThanOrEqual(50_000);
  });

  it('utilise des identifiants hors plages réelles', () => {
    for (const r of identifiers) {
      expect(r.msisdn).toMatch(/^\+999(6\d{8}|80000\d{4})$/);
      if (r.imei !== null) expect(isValidImei(r.imei)).toBe(true);
    }
    expect(new Set(identifiers.map((r) => r.msisdn)).size).toBe(identifiers.length);
  });

  it('écrit des enregistrements triés dans le temps, aux identifiants uniques, dans la période', () => {
    for (const records of [calls, positions, messages] as { id: string; ts: number }[][]) {
      expect(new Set(records.map((r) => r.id)).size).toBe(records.length);
      for (let i = 0; i < records.length; i++) {
        const r = records[i]!;
        expect(r.ts).toBeGreaterThanOrEqual(manifest.period.start);
        expect(r.ts).toBeLessThan(manifest.period.end);
        if (i > 0) expect(r.ts).toBeGreaterThanOrEqual(records[i - 1]!.ts);
      }
    }
  });
});

describe('structure du graphe', () => {
  it('a des degrés à queue lourde et des services très connectés', () => {
    const neighbors = new Map<string, Set<string>>();
    const link = (a: string, b: string) => {
      if (!neighbors.has(a)) neighbors.set(a, new Set());
      neighbors.get(a)!.add(b);
    };
    for (const c of calls) {
      link(c.caller, c.callee);
      link(c.callee, c.caller);
    }
    const services = new Set(gt.services);
    const personDegrees = [...neighbors].filter(([k]) => !services.has(k)).map(([, v]) => v.size).sort((a, b) => a - b);
    const median = personDegrees[Math.floor(personDegrees.length / 2)]!;
    expect(personDegrees.at(-1)!).toBeGreaterThan(5 * median);
    const hubDegree = Math.max(...gt.services.map((s) => neighbors.get(s)?.size ?? 0));
    expect(hubDegree).toBeGreaterThan(0.1 * identifiers.length);
  });
});

describe('vérité de terrain', () => {
  const contactsOf = (msisdn: string) =>
    new Set(calls.flatMap((c) => (c.caller === msisdn ? [c.callee] : c.callee === msisdn ? [c.caller] : [])));

  it('relie les 8 membres par le relais, sans appel direct entre eux', () => {
    const { members, relay } = gt.network;
    expect(new Set(members).size).toBe(8);
    const memberNumbers = new Set([...members, gt.phoneChange.newMsisdn]);
    const relayContacts = contactsOf(relay);
    for (const m of members) expect(relayContacts.has(m)).toBe(true);
    for (const c of relayContacts) expect(memberNumbers.has(c)).toBe(true);
    for (const c of calls) expect(memberNumbers.has(c.caller) && memberNumbers.has(c.callee)).toBe(false);
  });

  it('place les présents au lieu de rendez-vous, et pas les absents', () => {
    const { meetings, spot } = gt.network;
    expect(meetings.length).toBeGreaterThanOrEqual(40);
    for (const meeting of meetings) {
      const window = (r: PositionRecord) => r.ts >= meeting.date && r.ts <= meeting.date + 2.5 * HOUR_MS;
      const near = new Set(
        positions.filter((r) => window(r) && r.source !== 'cell' && haversineMeters(r, spot) < 500).map((r) => r.msisdn),
      );
      for (const a of meeting.attendees) expect(near.has(a)).toBe(true);
      for (const a of meeting.absent) expect(near.has(a)).toBe(false);
    }
  });

  it('fait suivre aux présents un contact avec le relais dans la semaine', () => {
    for (const meeting of gt.network.meetings) {
      const week = calls.filter((c) => c.ts >= meeting.date - 3 * DAY_MS && c.ts <= meeting.date);
      const contacted = new Set(
        week.flatMap((c) => (c.caller === gt.network.relay ? [c.callee] : c.callee === gt.network.relay ? [c.caller] : [])),
      );
      for (const a of meeting.attendees) expect(contacted.has(a)).toBe(true);
    }
  });

  it("change de numéro en gardant l'IMEI et les contacts", () => {
    const { oldMsisdn, newMsisdn, imei, at } = gt.phoneChange;
    const uses = (r: { ts: number }, n: string, fields: string[]) =>
      fields.some((f) => (r as unknown as Record<string, unknown>)[f] === n);
    for (const c of calls) {
      if (uses(c, oldMsisdn, ['caller', 'callee'])) expect(c.ts).toBeLessThan(at);
      if (uses(c, newMsisdn, ['caller', 'callee'])) expect(c.ts).toBeGreaterThanOrEqual(at);
      if (c.caller === newMsisdn) expect(c.imei).toBe(imei);
    }
    for (const p of positions) if (p.msisdn === oldMsisdn) expect(p.ts).toBeLessThan(at);
    for (const m of messages) if (uses(m, oldMsisdn, ['from', 'to'])) expect(m.ts).toBeLessThan(at);

    const before = contactsOf(oldMsisdn);
    const after = contactsOf(newMsisdn);
    const shared = [...after].filter((c) => before.has(c)).length;
    expect(shared).toBeGreaterThanOrEqual(Math.min(3, after.size));
  });

  it('référence des messages du réseau qui existent', () => {
    const ids = new Set(messages.map((m) => m.id));
    expect(gt.network.messageIds.length).toBeGreaterThan(100);
    for (const id of gt.network.messageIds) expect(ids.has(id)).toBe(true);
  });
});
