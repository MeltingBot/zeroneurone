import { beforeEach, describe, expect, it } from 'vitest';
import type { BaseHandle } from './neuronedbPool';
import { indexLabel, tracked, useLakeActivity, watchedBase } from './lakeActivity';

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
    expect(useLakeActivity.getState().indexing.r1).toEqual(['addr_code_insee', 'NRA']);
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

  it('labels an index without a tag by its name, and drops the properties prefix', () => {
    expect(indexLabel('ensurePointIndex', ['c', 'tag-canvas:x'])).toBe('tag-canvas:x');
    expect(indexLabel('ensureNgramIndex', ['c', 'properties.nom'])).toBe('nom');
    expect(indexLabel('ensureGeoIndex', ['c', 'geo'])).toBe('geo');
  });
});
