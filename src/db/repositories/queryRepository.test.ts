// A saved query read back from a NeuroneDB base (JSON: a Date is stored as its ISO text) keeps the
// Dates the parser put in it. The engine runs in-process on a memory directory, from the NeuroneDB
// checkout next to this one (see neuronedbStorage.test.ts).
import { afterEach, describe, it, expect } from 'vitest';
import { createNeuroneDBStorage, prepareNeuroneDBStorage, type NeuroneDBHandle } from '../neuronedbStorage';
import { setStorage } from '../storage';
import { queryRepository } from './queryRepository';
import { parseQuery } from '../../services/query/parser';
import { serializeQuery } from '../../services/query/serializer';
import type { QueryNode } from '../../services/query/types';

const SOURCES = new URL('../../../packages/neuronedb/src', import.meta.url).href;

async function useNeuroneDB() {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown): Promise<unknown> } }, { MemoryDir: new () => unknown }];
  const db = (await Engine.open(new MemoryDir())) as NeuroneDBHandle;
  await prepareNeuroneDBStorage(db);
  setStorage(createNeuroneDBStorage(db));
}

afterEach(() => setStorage(null));

const save = (text: string) => {
  const { ast } = parseQuery(text);
  return queryRepository.create('d' as never, { name: 'q', ast, queryText: text, defaultOutput: 'canvas', tableColumns: [] } as never);
};

describe('queryRepository: Dates of a saved query', () => {
  it('come back as Dates, so the query reads and runs as saved', async () => {
    await useNeuroneDB();
    const text = 'date >= 2024-03-05 AND (NOT date < 2024-01-01 OR WITHIN 1 HOPS OF (date = 2024-02-01))';
    const saved = await save(text);
    const back = await queryRepository.getById('d' as never, saved.id);
    expect(serializeQuery(back!.ast as QueryNode)).toBe(serializeQuery(parseQuery(text).ast!));
    const and = back!.ast as { children: [{ value: unknown }, { children: [{ child: { value: unknown } }, { target: { value: unknown } }] }] };
    expect(and.children[0].value).toBeInstanceOf(Date);
    expect(and.children[1].children[0].child.value).toBeInstanceOf(Date);
    expect(and.children[1].children[1].target.value).toBeInstanceOf(Date);
    const [listed] = await queryRepository.getByDossierId('d' as never);
    expect((listed.ast as { children: [{ value: unknown }] }).children[0].value).toBeInstanceOf(Date);
  });

  it('leave other text values as they are', async () => {
    await useNeuroneDB();
    const saved = await save('label = "2024-03-05" OR notes CONTAINS "x"');
    const back = await queryRepository.getById('d' as never, saved.id);
    expect((back!.ast as { children: [{ value: unknown }] }).children[0].value).toBe('2024-03-05');
  });
});
