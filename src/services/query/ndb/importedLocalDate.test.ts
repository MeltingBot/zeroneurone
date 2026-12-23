// A date written as the interface language shows it (15/01/1982) is the day an imported date property holds
// (1982-01-15): found by ZN's evaluator and by the engine, as the ISO date is.
import { describe, it, expect } from 'vitest';
import { IMPORTED_ELEMENTS } from '../../../db/importedData';
import type { NeuroneDBHandle } from '../../../db/neuronedbStorage';
import { parseQuery } from '../parser';
import { keysByCase, matchingDirectly, translateImported, type ImportedDoc } from './imported';

const SOURCES = new URL('../../../../packages/neuronedb/src', import.meta.url).href;
type Base = NeuroneDBHandle & { close(): void };

async function openBase(): Promise<Base> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown): Promise<Base> } }, { MemoryDir: new () => unknown }];
  const b = await Engine.open(new MemoryDir());
  await b.ensureCollection(IMPORTED_ELEMENTS);
  return b;
}

const docs: ImportedDoc[] = [
  { id: 'a', label: 'Dupont', properties: { 'Date de naissance': '1982-01-15' } },
  { id: 'b', label: 'Martin', properties: { 'Date de naissance': '1990-06-01' } },
  { id: 'c', label: 'Durand', properties: { 'Date de naissance': '1982-01-16' } },
];

async function engineIds(b: Base, text: string, lang: string): Promise<string[]> {
  const { ast, error } = parseQuery(text, lang);
  expect(error).toBeNull();
  const t = translateImported(ast!, keysByCase(['Date de naissance']));
  expect(t.refused).toEqual([]);
  const page = await b.query(IMPORTED_ELEMENTS, t.expr, { limit: 1000, after: null });
  return [...page.ids].sort();
}

describe('a date in the language of the interface, on the imported mass', () => {
  it('is found by ZN’s evaluator as the ISO date is', () => {
    const fr = parseQuery('"Date de naissance" = 15/01/1982', 'fr').ast!;
    const en = parseQuery('"Date de naissance" = 01/15/1982', 'en').ast!;
    const iso = parseQuery('"Date de naissance" = 1982-01-15', 'fr').ast!;
    expect(matchingDirectly(iso, docs)).toEqual(['a']);
    expect(matchingDirectly(fr, docs)).toEqual(['a']);
    expect(matchingDirectly(en, docs)).toEqual(['a']);
    expect(matchingDirectly(parseQuery('"Date de naissance" >= 16/01/1982', 'fr').ast!, docs).sort()).toEqual(['b', 'c']);
    // Quoted, it is text: it is not the day
    expect(matchingDirectly(parseQuery('"Date de naissance" = "15/01/1982"', 'fr').ast!, docs)).toEqual([]);
  });

  it('is found by the engine as the ISO date is', async () => {
    const b = await openBase();
    try {
      await b.putMany(IMPORTED_ELEMENTS, docs as never);
      expect(await engineIds(b, '"Date de naissance" = 1982-01-15', 'fr')).toEqual(['a']);
      expect(await engineIds(b, '"Date de naissance" = 15/01/1982', 'fr')).toEqual(['a']);
      expect(await engineIds(b, '"Date de naissance" = 01/15/1982', 'en')).toEqual(['a']);
      expect(await engineIds(b, '"Date de naissance" < 15.01.1982', 'fr')).toEqual([]);
      expect(await engineIds(b, '"Date de naissance" > 15/01/1982', 'fr')).toEqual(['b', 'c']);
    } finally {
      b.close();
    }
  });
});
