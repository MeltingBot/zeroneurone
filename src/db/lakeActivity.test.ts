import { beforeEach, describe, expect, it } from 'vitest';
import type { BaseHandle } from './neuronedbPool';
import { noteRefusedRead, onRefusedRead } from './refusedReads';
import { buildFraction, buildRemainingMs, indexLabel, tracked, useLakeActivity, watchedBase, type IndexBuild } from './lakeActivity';

const reset = () => useLakeActivity.setState({ running: {}, indexing: {} });

/** A handle whose index builds wait for `release`, and whose other reads answer at once. */
function fakeBase() {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const calls: string[] = [];
  const base = {
    marker: 7,
    async ensureIndex(collection: string, path: string) {
      calls.push(`ensureIndex ${collection} ${path}`);
      await gate;
    },
    async ensurePointIndex(collection: string, name: string) {
      calls.push(`ensurePointIndex ${collection} ${name}`);
      await gate;
    },
    async ensureTextIndex(collection: string, name: string, paths: string[], opts?: { onProgress?: (p: { step: string; done: number; total: number }) => void }) {
      calls.push(`ensureTextIndex ${collection} ${name} ${paths.join(',')}`);
      opts?.onProgress?.({ step: 'build', done: 10, total: 100 });
      await gate;
    },
    async ensureCollection(name: string) {
      calls.push(`ensureCollection ${name}`);
    },
    async stats(this: { marker: number }) {
      return this.marker;
    },
  };
  return { base: base as unknown as BaseHandle, calls, release: () => release() };
}

describe('lakeActivity', () => {
  beforeEach(reset);

  it('counts the calls running on a referential, and forgets it once they end (failed ones too)', async () => {
    let end: () => void = () => {};
    const a = tracked('r1', () => new Promise<void>((r) => (end = r)));
    const b = tracked('r1', async () => {
      throw new Error('no');
    }).catch(() => 'failed');
    expect(useLakeActivity.getState().running.r1).toBeGreaterThan(0);
    expect(await b).toBe('failed');
    expect(useLakeActivity.getState().running.r1).toBe(1);
    end();
    await a;
    expect(useLakeActivity.getState().running).toEqual({});
  });

  it('names the indexes being built, by tag or field, and only those', async () => {
    const { base, calls, release } = fakeBase();
    const view = watchedBase('r1', base);
    const field = (view as unknown as { ensureIndex: (c: string, p: string) => Promise<void> }).ensureIndex('importedElements', 'properties.addr_code_insee');
    const tag = (view as unknown as { ensurePointIndex: (c: string, n: string, f: unknown) => Promise<void> }).ensurePointIndex('importedElements', 'tag-geo:NRA', { x: 'geo.lng', y: 'geo.lat', where: { path: 'kind', equals: 'NRA' } });
    await (view as unknown as { ensureCollection: (n: string) => Promise<void> }).ensureCollection('importedMeta');
    expect(useLakeActivity.getState().indexing.r1?.map((b) => b.name)).toEqual(['addr_code_insee', 'NRA']);
    release();
    await Promise.all([field, tag]);
    expect(useLakeActivity.getState().indexing).toEqual({});
    expect(calls).toEqual(['ensureIndex importedElements properties.addr_code_insee', 'ensurePointIndex importedElements tag-geo:NRA', 'ensureCollection importedMeta']);
  });

  it('gives the same view of a base on every call, its methods bound to the base', async () => {
    const { base } = fakeBase();
    const view = watchedBase('r1', base);
    expect(watchedBase('r1', base)).toBe(view);
    expect(await (view as unknown as { stats: () => Promise<number> }).stats()).toBe(7);
    expect((view as unknown as { marker: number }).marker).toBe(7);
  });

  it('tells a read refused on the view with the base itself (the pool compares it)', () => {
    const { base } = fakeBase();
    const view = watchedBase('r1', base);
    const told: object[] = [];
    const stop = onRefusedRead((b) => told.push(b));
    noteRefusedRead(view);
    stop();
    expect(told).toEqual([base]);
    expect(told[0]).not.toBe(view);
  });

  it('labels an index without a tag by its name, and drops the properties prefix', () => {
    expect(indexLabel('ensurePointIndex', ['c', 'tag-canvas:x'])).toBe('tag-canvas:x');
    expect(indexLabel('ensureNgramIndex', ['c', 'properties.nom'])).toBe('nom');
    expect(indexLabel('ensureGeoIndex', ['c', 'geo'])).toBe('geo');
  });

  it('records what the engine reports, hands it to the caller\'s own onProgress too, and forgets the build at its end', async () => {
    let report: (p: { step: string; done: number; total: number }) => void = () => {};
    let end: () => void = () => {};
    const base = {
      ensureIndex: (_c: string, _p: string, opts: { fold?: boolean; onProgress: typeof report }) => {
        report = opts.onProgress;
        expect(opts.fold).toBe(true); // the caller's other options reach the engine
        return new Promise<void>((r) => (end = r));
      },
    } as unknown as BaseHandle;
    const own: number[] = [];
    const build = (watchedBase('r1', base) as unknown as { ensureIndex: (c: string, p: string, o: unknown) => Promise<void> }).ensureIndex('c', 'properties.a', { fold: true, onProgress: (p: { done: number }) => own.push(p.done) });
    expect(useLakeActivity.getState().indexing.r1).toMatchObject([{ name: 'a', done: 0, total: 0 }]);
    report({ step: 'build', done: 0, total: 1000 });
    report({ step: 'build', done: 250, total: 1000 });
    expect(useLakeActivity.getState().indexing.r1).toMatchObject([{ name: 'a', done: 250, total: 1000 }]);
    expect(own).toEqual([0, 250]);
    end();
    await build;
    expect(useLakeActivity.getState().indexing).toEqual({});
  });

  it('passes the options of a text index (fourth argument) to the engine', async () => {
    const { base, release } = fakeBase();
    const view = watchedBase('r1', base) as unknown as { ensureTextIndex: (c: string, n: string, p: string[]) => Promise<void> };
    const build = view.ensureTextIndex('c', 'txt', ['label']);
    expect(useLakeActivity.getState().indexing.r1).toMatchObject([{ name: 'txt', done: 10, total: 100 }]);
    release();
    await build;
  });

  describe('progress and time left', () => {
    const b = (done: number, total: number, startedAt: number): IndexBuild => ({ key: 1, name: 'x', done, total, startedAt });
    it('cumulates documents read over documents to read, ignoring builds that have not reported', () => {
      expect(buildFraction([b(0, 0, 0)])).toBeNull();
      expect(buildFraction([b(100, 1000, 0), b(300, 1000, 0), b(0, 0, 0)])).toBe(0.2);
    });
    it('estimates from the observed rate, only after 3 s and 2 %', () => {
      expect(buildRemainingMs([b(250, 1000, 0)], 10_000)).toBe(30_000);
      expect(buildRemainingMs([b(250, 1000, 0)], 2_900)).toBeNull(); // too early
      expect(buildRemainingMs([b(10, 1000, 0)], 10_000)).toBeNull(); // 1 %
      expect(buildRemainingMs([b(0, 1000, 0)], 10_000)).toBeNull();
      expect(buildRemainingMs([], 10_000)).toBeNull();
    });
    it('adds the time left of each build that reports', () => {
      expect(buildRemainingMs([b(500, 1000, 0), b(250, 1000, 0)], 10_000)).toBe(10_000 + 30_000);
      expect(buildRemainingMs([b(500, 1000, 0), b(0, 0, 0)], 10_000)).toBe(10_000);
    });
  });
});
