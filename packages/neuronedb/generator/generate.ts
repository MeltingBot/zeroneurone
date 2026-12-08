import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cellId, imei, personMsisdn, serviceMsisdn } from './ids';
import { haversineMeters, jitter, MEETING_SPOT, round6, URBAN_CENTERS, type LatLon } from './geo';
import { DAY_MS, DAYS, HOUR_MS, PERIOD_START, PRESETS, type SizePreset } from './presets';
import { AliasTable, apportion, createRng, normal, pareto, pick, randInt, randRange, type Rng } from './rng';
import { message, type Theme } from './text';
import type {
  CallRecord,
  CellRecord,
  GroundTruth,
  IdentifierRecord,
  Manifest,
  Meeting,
  MessageRecord,
  PositionRecord,
  SizeName,
} from './types';
import { NdjsonChunkWriter } from './writer';

export interface GenerateOptions {
  size: SizeName;
  seed: string;
  outDir: string;
  /** Remplace les volumes du préréglage (tests). */
  preset?: SizePreset;
  linesPerChunk?: number;
}

const COMMUNITY_SIZE = 30;
const NETWORK_SIZE = 8;
const PHONE_CHANGE_DAY = 194; // 2025-07-14
const SKIPPED_MEETINGS = new Set([17, 31, 51]);
const FIRST_DOW = new Date(PERIOD_START).getUTCDay();

// Rythme jour/nuit des communications (poids par heure UTC).
const CALL_HOURS = [
  0.3, 0.15, 0.1, 0.08, 0.08, 0.15, 0.5, 1.2, 2.2, 2.8, 3, 3.1, 3.3, 3, 2.9, 3, 3.2, 3.6, 4, 4, 3.5, 2.8, 1.8, 0.9,
];
// Les historiques de localisation enregistrent aussi la nuit.
const POSITION_HOURS = CALL_HOURS.map((w) => w + 0.8);
const DOW_WEIGHTS = [0.7, 1, 1, 1, 1, 1, 0.85]; // dimanche … samedi

type Draft<T extends { id: string }> = Omit<T, 'id'>;

interface World {
  n: number;
  relay: number;
  msisdn: string[];
  imei: string[];
  services: string[];
  sites: LatLon[];
  siteRadius: number[];
  homeSite: Int32Array;
  workSite: Int32Array;
  homePt: LatLon[];
  workPt: LatLon[];
  contactStart: Int32Array;
  contacts: Int32Array;
  callers: AliasTable;
  locators: AliasTable;
  degree: Int32Array;
}

function buildWorld(preset: SizePreset, seed: string): World {
  const n = preset.identifiers - preset.services - 1;
  if (n < 10 * COMMUNITY_SIZE) throw new Error(`Population trop petite : ${n} personnes`);
  const relay = n - 1;
  const rng = createRng(seed, 'world');

  const centers = new AliasTable(URBAN_CENTERS.map((c) => c.weight));
  const sites: LatLon[] = [];
  const siteRadius: number[] = [];
  for (let s = 0; s < preset.sites; s++) {
    const c = URBAN_CENTERS[centers.sample(rng)]!;
    sites.push(jitter(rng, c.center, c.sdKm * 1000));
    siteRadius.push(Math.round(randRange(rng, 800, 3000)));
  }
  const mainCenter = URBAN_CENTERS[0]!.center;
  const workplaces = new AliasTable(sites.map((s) => Math.exp(-haversineMeters(s, mainCenter) / 5000) + 0.05));

  const communities = Math.ceil(n / COMMUNITY_SIZE);
  const anchors = Array.from({ length: communities }, () => randInt(rng, sites.length));
  const homeSite = new Int32Array(n);
  const workSite = new Int32Array(n);
  const homePt: LatLon[] = [];
  const workPt: LatLon[] = [];
  const msisdn: string[] = [];
  const imeis: string[] = [];
  const degree = new Int32Array(n);
  const popularity = new Float64Array(n);
  const activity = new Float64Array(n);
  for (let p = 0; p < n; p++) {
    homeSite[p] = rng() < 0.5 ? anchors[Math.floor(p / COMMUNITY_SIZE)]! : randInt(rng, sites.length);
    workSite[p] = rng() < 0.7 ? workplaces.sample(rng) : -1;
    homePt.push(jitter(rng, sites[homeSite[p]!]!, 400));
    workPt.push(workSite[p]! >= 0 ? jitter(rng, sites[workSite[p]!]!, 300) : homePt[p]!);
    msisdn.push(personMsisdn(p));
    imeis.push(imei(p, randInt(rng, 30)));
    degree[p] = Math.min(400, Math.round(3 + (pareto(rng, 1.8) - 1) * 6));
    popularity[p] = p === relay ? 0 : pareto(rng, 1.3);
    activity[p] = p === relay ? 0 : degree[p]! * randRange(rng, 0.5, 1.5);
  }
  degree[relay] = 0;

  // Liste de contacts : 60 % dans la communauté, 40 % par attachement préférentiel
  // (degrés entrants en loi de puissance), plus quelques numéros de service.
  const popular = new AliasTable(popularity);
  const contactStart = new Int32Array(n + 1);
  const contactList: number[] = [];
  for (let p = 0; p < n; p++) {
    contactStart[p] = contactList.length;
    if (p === relay) continue;
    const chosen = new Set<number>();
    const commStart = Math.floor(p / COMMUNITY_SIZE) * COMMUNITY_SIZE;
    const commSize = Math.min(COMMUNITY_SIZE, relay - commStart);
    for (let attempt = 0; chosen.size < degree[p]! && attempt < degree[p]! * 5; attempt++) {
      const c = rng() < 0.6 ? commStart + randInt(rng, commSize) : popular.sample(rng);
      if (c !== p && c !== relay) chosen.add(c);
    }
    const hubs = rng() < 0.6 ? 1 + randInt(rng, 2) : 0;
    for (let h = 0; h < hubs; h++) chosen.add(-1 - randInt(rng, preset.services));
    for (const c of chosen) contactList.push(c);
  }
  contactStart[n] = contactList.length;

  return {
    n,
    relay,
    msisdn,
    imei: imeis,
    services: Array.from({ length: preset.services }, (_, i) => serviceMsisdn(i)),
    sites,
    siteRadius,
    homeSite,
    workSite,
    homePt,
    workPt,
    contactStart,
    contacts: Int32Array.from(contactList),
    callers: new AliasTable(activity),
    locators: new AliasTable(Array.from(activity, Math.sqrt)),
    degree,
  };
}

function nearestSite(world: World, p: LatLon): number {
  let best = 0;
  let bestDist = Infinity;
  world.sites.forEach((s, i) => {
    const d = haversineMeters(s, p);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  });
  return best;
}

interface DayBucket {
  calls: Draft<CallRecord>[];
  positions: Draft<PositionRecord>[];
  messages: { rec: Draft<MessageRecord>; gt: boolean }[];
}

function emptyBuckets(): DayBucket[] {
  return Array.from({ length: DAYS }, () => ({ calls: [], positions: [], messages: [] }));
}

class Scenario {
  readonly members: number[];
  readonly changer: number;
  readonly newMsisdn: string;
  readonly changeAt = PERIOD_START + PHONE_CHANGE_DAY * DAY_MS;
  readonly spotSite: number;
  readonly relaySite: number;
  /** Présence au rendez-vous : jour -> personne -> [arrivée, départ]. */
  readonly presence = new Map<number, Map<number, [number, number]>>();
  readonly meetings: Meeting[] = [];

  constructor(
    private readonly world: World,
    seed: string,
    readonly buckets: DayBucket[],
  ) {
    const rng = createRng(seed, 'network');
    const used = new Set<number>();
    const members: number[] = [];
    for (let attempt = 0; members.length < NETWORK_SIZE; attempt++) {
      if (attempt > world.n * 10) throw new Error('Impossible de choisir les membres du réseau caché');
      const p = randInt(rng, world.relay);
      const community = Math.floor(p / COMMUNITY_SIZE);
      if (world.degree[p]! < 5 || world.degree[p]! > 40 || used.has(community)) continue;
      // Un membre qui habiterait près du lieu y serait localisé même les jeudis où il est absent.
      if (haversineMeters(world.homePt[p]!, MEETING_SPOT) < 1000) continue;
      used.add(community);
      members.push(p);
    }
    this.members = members;
    this.changer = members[3]!;
    this.newMsisdn = personMsisdn(world.n);
    this.spotSite = nearestSite(world, MEETING_SPOT);
    this.relaySite = randInt(rng, world.sites.length);
    this.plan(rng);
  }

  msisdnAt(p: number, ts: number): string {
    return p === this.changer && ts >= this.changeAt ? this.newMsisdn : this.world.msisdn[p]!;
  }

  atMeeting(p: number, ts: number): boolean {
    const w = this.presence.get(Math.floor((ts - PERIOD_START) / DAY_MS))?.get(p);
    return w !== undefined && ts >= w[0] && ts <= w[1];
  }

  siteAt(p: number, ts: number): number {
    if (p === this.world.relay) return this.relaySite;
    if (this.atMeeting(p, ts)) return this.spotSite;
    const hour = Math.floor((ts % DAY_MS) / HOUR_MS);
    const dow = (FIRST_DOW + Math.floor((ts - PERIOD_START) / DAY_MS)) % 7;
    const working = dow >= 1 && dow <= 5 && hour >= 9 && hour < 18;
    return working && this.world.workSite[p]! >= 0 ? this.world.workSite[p]! : this.world.homeSite[p]!;
  }

  cellAt(rng: Rng, p: number, ts: number): string {
    return cellId(this.siteAt(p, ts), randInt(rng, 3));
  }

  private call(rng: Rng, type: CallRecord['type'], from: number, to: number, ts: number): Draft<CallRecord> {
    return {
      type,
      caller: this.msisdnAt(from, ts),
      callee: this.msisdnAt(to, ts),
      ts,
      duration: type === 'sms' ? 0 : Math.round(randRange(rng, 30, 150)),
      cell: this.cellAt(rng, from, ts),
      imei: this.world.imei[from]!,
    };
  }

  private msg(rng: Rng, from: number, to: number, ts: number, theme: Theme): void {
    this.bucket(ts).messages.push({
      rec: { from: this.msisdnAt(from, ts), to: this.msisdnAt(to, ts), ts, app: 'messagerie', text: message(rng, theme) },
      gt: true,
    });
  }

  private bucket(ts: number): DayBucket {
    return this.buckets[Math.floor((ts - PERIOD_START) / DAY_MS)]!;
  }

  private plan(rng: Rng): void {
    const relay = this.world.relay;
    // Premier rendez-vous le jeudi 9 janvier, pour que sa convocation tombe dans la période.
    for (let k = 1; k < 52; k++) {
      if (SKIPPED_MEETINGS.has(k)) continue;
      const day = 1 + 7 * k; // le 2 janvier 2025 est un jeudi
      const dayStart = PERIOD_START + day * DAY_MS;
      const organizer = this.members[k % NETWORK_SIZE]!;
      const attendees = this.members.filter((m) => m === organizer || rng() < 0.85);
      const absent = this.members.filter((m) => !attendees.includes(m));

      // Convocation la veille ou l'avant-veille : l'organisateur appelle le relais, qui prévient les autres.
      const invite = dayStart - (1 + randInt(rng, 2)) * DAY_MS + Math.floor(randRange(rng, 18, 21) * HOUR_MS);
      this.bucket(invite).calls.push(this.call(rng, 'voice', organizer, relay, invite));
      this.msg(rng, organizer, relay, invite + 60_000, 'rendez-vous');
      for (const m of this.members) {
        if (m === organizer) continue;
        const t = invite + Math.floor(randRange(rng, 2, 20) * 60_000);
        this.bucket(t).calls.push(this.call(rng, 'sms', relay, m, t));
        this.msg(rng, relay, m, t + 5_000, rng() < 0.7 ? 'rendez-vous' : 'logistique');
      }

      // Le jeudi après-midi, un ou deux présents règlent la logistique avec le relais.
      for (let i = 0, calls = 1 + randInt(rng, 2); i < calls; i++) {
        const who = pick(rng, attendees);
        const t = dayStart + Math.floor(randRange(rng, 15, 19) * HOUR_MS);
        this.bucket(t).calls.push(this.call(rng, 'voice', who, relay, t));
        this.msg(rng, who, relay, t + 120_000, 'logistique');
      }

      // Le soir, présence sur le lieu de rendez-vous.
      const windows = new Map<number, [number, number]>();
      for (const m of attendees) {
        const arrive = dayStart + Math.floor((21.25 + rng() * 0.5) * HOUR_MS);
        const leave = dayStart + Math.floor((22.67 + rng() * 0.5) * HOUR_MS);
        windows.set(m, [arrive, leave]);
        for (let t = arrive; t <= leave; t += Math.floor(randRange(rng, 8, 15) * 60_000)) {
          const pt = jitter(rng, MEETING_SPOT, 25);
          this.bucket(t).positions.push(position(this.msisdnAt(m, t), t, pt, Math.round(randRange(rng, 5, 20)), 'gps_history'));
        }
      }
      if (rng() < 0.2) {
        const who = pick(rng, attendees);
        const t = dayStart + Math.floor((22 + rng() * 0.5) * HOUR_MS);
        const pt = jitter(rng, MEETING_SPOT, 10);
        this.bucket(t).positions.push(position(this.msisdnAt(who, t), t, pt, Math.round(randRange(rng, 3, 15)), 'exif'));
      }
      this.presence.set(day, windows);
      const at = dayStart + 21 * HOUR_MS;
      this.meetings.push({
        date: at,
        organizer: this.msisdnAt(organizer, at),
        attendees: attendees.map((m) => this.msisdnAt(m, at)),
        absent: absent.map((m) => this.msisdnAt(m, at)),
      });
    }

    // Chaque mois, un membre règle les comptes avec le relais.
    for (let month = 0; month < 12; month++) {
      const first = new Date(Date.UTC(2025, month, 1));
      const monday = first.getTime() + ((8 - first.getUTCDay()) % 7) * DAY_MS;
      const who = pick(rng, this.members);
      const t = monday + Math.floor(randRange(rng, 10, 20) * HOUR_MS);
      this.msg(rng, who, relay, t, 'argent');
      this.msg(rng, relay, who, t + Math.floor(randRange(rng, 5, 60) * 60_000), 'argent');
    }
  }
}

function position(
  msisdn: string,
  ts: number,
  pt: LatLon,
  acc: number,
  source: PositionRecord['source'],
  cell?: string,
): Draft<PositionRecord> {
  const rec: Draft<PositionRecord> = { msisdn, ts, lat: round6(pt.lat), lon: round6(pt.lon), acc, source };
  if (cell !== undefined) rec.cell = cell;
  return rec;
}

function pickTheme(rng: Rng): Theme {
  const r = rng();
  if (r < 0.85) return 'banal';
  if (r < 0.92) return 'rendez-vous';
  if (r < 0.96) return 'logistique';
  return 'argent';
}

function contactOf(world: World, rng: Rng, p: number): number | null {
  const start = world.contactStart[p]!;
  const len = world.contactStart[p + 1]! - start;
  if (len === 0) return null;
  // Biais vers les premiers contacts de la liste : on appelle surtout ses proches.
  return world.contacts[start + Math.floor(len * rng() * rng())]!;
}

function generateDay(world: World, sc: Scenario, seed: string, day: number, quotas: [number, number, number]): DayBucket {
  const rng = createRng(seed, 'day', day);
  const dayStart = PERIOD_START + day * DAY_MS;
  const out = sc.buckets[day]!;
  const callHours = new AliasTable(CALL_HOURS);
  const posHours = new AliasTable(POSITION_HOURS);
  const tsIn = (hours: AliasTable) => dayStart + hours.sample(rng) * HOUR_MS + Math.floor(rng() * HOUR_MS);

  for (let i = 0; i < quotas[0]; ) {
    const ts = tsIn(callHours);
    if (rng() < 0.02) {
      // SMS émis par un service : cellule et IMEI sont ceux du destinataire.
      const to = randInt(rng, world.relay);
      out.calls.push({
        type: 'sms',
        caller: pick(rng, world.services),
        callee: sc.msisdnAt(to, ts),
        ts,
        duration: 0,
        cell: sc.cellAt(rng, to, ts),
        imei: world.imei[to]!,
      });
      i++;
      continue;
    }
    const from = world.callers.sample(rng);
    const to = contactOf(world, rng, from);
    if (to === null) continue;
    const voice = rng() < 0.55;
    out.calls.push({
      type: voice ? 'voice' : 'sms',
      caller: sc.msisdnAt(from, ts),
      callee: to >= 0 ? sc.msisdnAt(to, ts) : world.services[-1 - to]!,
      ts,
      duration: voice ? Math.min(7200, Math.max(1, Math.round(Math.exp(Math.log(60) + 1.1 * normal(rng))))) : 0,
      cell: sc.cellAt(rng, from, ts),
      imei: world.imei[from]!,
    });
    i++;
  }

  for (let i = 0; i < quotas[1]; i++) {
    const p = world.locators.sample(rng);
    const ts = tsIn(posHours);
    const msisdn = sc.msisdnAt(p, ts);
    const r = rng();
    if (r >= 0.75) {
      const site = sc.siteAt(p, ts);
      const sector = randInt(rng, 3);
      out.positions.push(
        position(msisdn, ts, world.sites[site]!, world.siteRadius[site]!, 'cell', cellId(site, sector)),
      );
      continue;
    }
    let pt: LatLon;
    if (sc.atMeeting(p, ts)) pt = jitter(rng, MEETING_SPOT, 25);
    else if (rng() < 0.15) pt = jitter(rng, pick(rng, world.sites), 300);
    else {
      const site = sc.siteAt(p, ts);
      pt = jitter(rng, site === world.homeSite[p] ? world.homePt[p]! : world.workPt[p]!, 30);
    }
    const exif = r >= 0.6;
    out.positions.push(
      position(msisdn, ts, pt, Math.round(exif ? randRange(rng, 3, 15) : randRange(rng, 5, 50)), exif ? 'exif' : 'gps_history'),
    );
  }

  for (let i = 0; i < quotas[2]; ) {
    const from = world.callers.sample(rng);
    let to = contactOf(world, rng, from);
    if (to === null) continue;
    if (to < 0) to = Math.floor(from / COMMUNITY_SIZE) * COMMUNITY_SIZE + randInt(rng, COMMUNITY_SIZE);
    if (to === from || to >= world.relay) continue;
    const ts = tsIn(callHours);
    out.messages.push({
      rec: {
        from: sc.msisdnAt(from, ts),
        to: sc.msisdnAt(to, ts),
        ts,
        app: rng() < 0.4 ? 'sms' : 'messagerie',
        text: message(rng, pickTheme(rng)),
      },
      gt: false,
    });
    i++;
  }

  out.calls.sort((a, b) => a.ts - b.ts);
  out.positions.sort((a, b) => a.ts - b.ts);
  out.messages.sort((a, b) => a.rec.ts - b.rec.ts);
  return out;
}

function dailyQuotas(total: number): number[] {
  return apportion(
    total,
    Array.from({ length: DAYS }, (_, d) => DOW_WEIGHTS[(FIRST_DOW + d) % 7]!),
  );
}

export async function generate(opts: GenerateOptions): Promise<Manifest> {
  const preset = opts.preset ?? PRESETS[opts.size];
  const chunk = opts.linesPerChunk ?? 500_000;
  await mkdir(opts.outDir, { recursive: true });

  const world = buildWorld(preset, opts.seed);
  const sc = new Scenario(world, opts.seed, emptyBuckets());

  const identifiers = new NdjsonChunkWriter(opts.outDir, 'identifiers', chunk);
  for (let p = 0; p < world.n; p++) {
    await identifiers.write({ msisdn: world.msisdn[p]!, imei: world.imei[p]!, kind: 'person' } satisfies IdentifierRecord);
  }
  await identifiers.write({ msisdn: sc.newMsisdn, imei: world.imei[sc.changer]!, kind: 'person' } satisfies IdentifierRecord);
  for (const s of world.services) await identifiers.write({ msisdn: s, imei: null, kind: 'service' } satisfies IdentifierRecord);

  const cells = new NdjsonChunkWriter(opts.outDir, 'cells', chunk);
  for (let s = 0; s < world.sites.length; s++) {
    for (let sector = 0; sector < 3; sector++) {
      await cells.write({
        cell: cellId(s, sector),
        site: s,
        sector,
        lat: round6(world.sites[s]!.lat),
        lon: round6(world.sites[s]!.lon),
        radius: world.siteRadius[s]!,
      } satisfies CellRecord);
    }
  }

  const calls = new NdjsonChunkWriter(opts.outDir, 'calls', chunk);
  const positions = new NdjsonChunkWriter(opts.outDir, 'positions', chunk);
  const messages = new NdjsonChunkWriter(opts.outDir, 'messages', chunk);
  const callQuotas = dailyQuotas(preset.calls);
  const posQuotas = dailyQuotas(preset.positions);
  const msgQuotas = dailyQuotas(preset.messages);
  const networkMessageIds: string[] = [];
  const pad = (prefix: string, i: number) => prefix + String(i).padStart(8, '0');

  for (let day = 0; day < DAYS; day++) {
    const b = generateDay(world, sc, opts.seed, day, [callQuotas[day]!, posQuotas[day]!, msgQuotas[day]!]);
    for (const c of b.calls) await calls.write({ id: pad('c', calls.count), ...c } satisfies CallRecord);
    for (const p of b.positions) await positions.write({ id: pad('p', positions.count), ...p } satisfies PositionRecord);
    for (const m of b.messages) {
      const id = pad('m', messages.count);
      if (m.gt) networkMessageIds.push(id);
      await messages.write({ id, ...m.rec } satisfies MessageRecord);
    }
    sc.buckets[day] = { calls: [], positions: [], messages: [] };
  }

  const groundTruth: GroundTruth = {
    network: {
      members: sc.members.map((m) => world.msisdn[m]!),
      relay: world.msisdn[world.relay]!,
      spot: MEETING_SPOT,
      meetings: sc.meetings,
      messageIds: networkMessageIds,
    },
    phoneChange: {
      oldMsisdn: world.msisdn[sc.changer]!,
      newMsisdn: sc.newMsisdn,
      imei: world.imei[sc.changer]!,
      at: sc.changeAt,
    },
    services: world.services,
  };
  await writeFile(join(opts.outDir, 'ground-truth.json'), JSON.stringify(groundTruth, null, 2) + '\n');

  const manifest: Manifest = {
    format: 'neuronedb-sim',
    formatVersion: 1,
    size: opts.size,
    seed: opts.seed,
    period: { start: PERIOD_START, end: PERIOD_START + DAYS * DAY_MS },
    counts: {
      identifiers: identifiers.count,
      cells: cells.count,
      calls: calls.count,
      positions: positions.count,
      messages: messages.count,
    },
    files: {
      identifiers: await identifiers.close(),
      cells: await cells.close(),
      calls: await calls.close(),
      positions: await positions.close(),
      messages: await messages.close(),
    },
    groundTruth: 'ground-truth.json',
  };
  await writeFile(join(opts.outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}
