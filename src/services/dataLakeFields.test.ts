import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FACETS_DOC, IMPORTED_ELEMENTS, IMPORTED_TEXT } from '../db/importedData';

/** A base counting its reads: the DataLake's metadata documents, and the sample's scan and inBox. */
const calls = { scan: 0, inBox: 0, getMany: 0, collections: 0 };
let docs: Record<string, Record<string, unknown>> = {};
let fake: Record<string, unknown>;

vi.mock('../db/storageSelect', () => ({
  withLakeBase: async (_key: string, fn: (base: unknown) => Promise<unknown>) => fn(fake),
}));

import { forgetLakeFields, lakeKeys, lakeSample, lakeTags } from './dataLakeFields';
import { dataLakeTags } from './dataLakeTagDensity';
import { recordedKeys } from './query/ndb/importedRun';

beforeEach(() => {
  forgetLakeFields();
  Object.assign(calls, { scan: 0, inBox: 0, getMany: 0, collections: 0 });
  docs = {};
  fake = {
    scan: async () => {
      calls.scan++;
      return { docs: [{ id: 'a', kind: 'Site', properties: { city: 'Lyon' } }], next: null };
    },
    inBox: async () => {
      calls.inBox++;
      return { docs: [{ id: 'b', kind: 'Relais', properties: { power: 3 } }], truncated: false };
    },
    getMany: async (_c: string, ids: string[]) => {
      calls.getMany++;
      await Promise.resolve();
      return ids.map((id) => docs[id] ?? null);
    },
    collections: async () => {
      calls.collections++;
      return [{ name: IMPORTED_ELEMENTS, indexes: [{ kind: 'text', name: IMPORTED_TEXT, paths: ['label', 'properties.operator'] }] }];
    },
  };
});

describe('the tags and the property keys of a DataLake', () => {
  it('reads the tags recorded by the imports, without sampling', async () => {
    docs.tags = { id: 'tags', list: ['Relais', 'Site'] };
    expect((await dataLakeTags(fake as never)).sort()).toEqual(['Relais', 'Site']);
    expect(calls.scan + calls.inBox).toBe(0);
  });

  it('samples the elements only when no list of tags was recorded', async () => {
    expect((await dataLakeTags(fake as never)).sort()).toEqual(['Relais', 'Site']);
    expect(calls.scan).toBe(1);
    expect(calls.inBox).toBe(1);
  });

  it('reads the keys from the facets and the text index, without sampling', async () => {
    docs[FACETS_DOC] = { id: FACETS_DOC, fields: { status: ['on', 'off'] } };
    expect((await recordedKeys(fake as never)).sort()).toEqual(['operator', 'status']);
    expect((await lakeKeys('lake')).sort()).toEqual(['operator', 'status']);
    expect(calls.scan + calls.inBox).toBe(0);
  });

  it('falls back on the sample when nothing was recorded', async () => {
    fake.collections = async () => [{ name: IMPORTED_ELEMENTS, indexes: [] }];
    expect((await lakeKeys('lake')).sort()).toEqual(['city', 'power']);
    expect(calls.scan).toBe(1);
  });

  it('answers three concurrent callers with one read, until the mass changes', async () => {
    docs.tags = { id: 'tags', list: ['Site'] };
    const three = await Promise.all([lakeTags('lake'), lakeTags('lake'), lakeTags('lake')]);
    expect(three.every((t) => t.join() === 'Site')).toBe(true);
    expect(calls.getMany).toBe(1);
    await lakeTags('lake');
    expect(calls.getMany).toBe(1);
    // Keys and sample: one scan for the callers that ask while it runs
    fake.collections = async () => [{ name: IMPORTED_ELEMENTS, indexes: [] }];
    await Promise.all([lakeKeys('lake'), lakeKeys('lake'), lakeSample('lake')]);
    expect(calls.scan).toBe(1);
    forgetLakeFields('lake');
    docs.tags = { id: 'tags', list: ['Site', 'Relais'] };
    expect((await lakeTags('lake')).sort()).toEqual(['Relais', 'Site']);
  });
});
