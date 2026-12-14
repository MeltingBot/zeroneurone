import { test, expect } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setupCleanEnvironment, openImportedDossier } from './fixtures/test-utils';
import { buildLargeDossierJson } from './fixtures/large-dossier';

/**
 * ZN's queries answered by the dossier's NeuroneDB base (the query panel's
 * answers), checked against ZN's evaluator (development check of queryStore): a dossier imported, then varied by the
 * usual store actions (confidence, dates, tags, properties of mixed key case
 * and value type, geo), so that every write goes the real way to the base;
 * then a set of queries through the query store. No difference allowed: an
 * exact translation gives ZN's ids, an inexact one a superset.
 */

const QUERIES = [
  'label CONTAINS "martin"',
  'label STARTS "jean"',
  'label ENDS "7"',
  'label = "Jean Martin 0"',
  'tag = "tag-3"',
  'tag IN ("tag-1", "TAG-2")',
  'NOT tag = "tag-3"',
  'confidence > 50',
  'confidence <= 10 OR confidence >= 95',
  'confidence = 42',
  'date >= 2024-06-01',
  'date = 2024-03-05',
  'date < 2024-02-01 AND tag = "tag-1"',
  'ville = "ville 3"',
  'VILLE CONTAINS "1"',
  'score > 3',
  'score = "12"',
  'naissance >= 2000-01-01',
  'naissance EXISTS',
  'naissance NOT EXISTS',
  'has_geo = true',
  'geo.lat > 45.5',
  'type = "link"',
  'type = "element" AND NOT confidence EXISTS',
  'label MATCHES /^Jean/',
  // An invalid pattern is a parse error, never run (parser.test.ts)
  '(tag = "tag-1" OR tag = "tag-2") AND confidence > 30',
  'NOT (ville = "ville 1" OR score < 0)',
  'label LIKE "martn"',
  'WITHIN 1 HOPS OF tag = "tag-5"',
  'from.label CONTAINS "jean"',
  'to.tag = "tag-4" OR in_group EXISTS',
  'NOT in_group = "aucun"',
  'created >= 2020-01-01',
];

test('queries run by NeuroneDB give ZN’s answers', async ({ page }) => {
  test.setTimeout(240_000);
  await setupCleanEnvironment(page);
  const file = join(mkdtempSync(join(tmpdir(), 'zn-q-')), 'dossier.json');
  writeFileSync(file, buildLargeDossierJson(300));
  await page.click('[data-testid="import-button"]');
  await page.setInputFiles('input[type="file"]', file);
  await openImportedDossier(page);
  const count = () => page.evaluate(async () => (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements.length);
  await expect.poll(count, { timeout: 120_000 }).toBe(300);

  // Varied by the store's own actions
  await page.evaluate(async () => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    const s = useDossierStore.getState();
    const els = s.elements.slice();
    for (const [i, el] of els.entries()) {
      await useDossierStore.getState().updateElement(el.id, {
        confidence: i % 7 === 0 ? null : i % 101,
        date: i % 5 === 0 ? null : new Date(2024, i % 12, 1 + (i % 28), i % 3 === 0 ? 15 : 0),
        tags: [...el.tags, ...(i % 4 === 0 ? ['Tag-' + (i % 6)] : [])],
        properties: [
          ...el.properties,
          { key: i % 2 === 0 ? 'Score' : 'SCORE', value: i % 9 === 0 ? String(i) : (i % 13) - 3, type: i % 9 === 0 ? 'text' : 'number' },
          ...(i % 3 === 0 ? [{ key: 'Naissance', value: new Date(1950 + (i % 70), i % 12, 1), type: 'date' as const }] : []),
        ],
        geo: i % 6 === 0 ? { type: 'point', lat: 45 + (i % 100) / 100, lng: 4.8 } : null,
      } as never);
    }
  });
  // No wait: the query waits for the writes asked before it (withBase)

  for (const text of QUERIES) {
    const before = await page.evaluate(() => (window as unknown as { __znQueryDual?: { runs: number } }).__znQueryDual?.runs ?? 0);
    await page.evaluate(async (text) => {
      const { useQueryStore } = await import('/src/stores/queryStore.ts');
      useQueryStore.getState().setText(text);
      useQueryStore.getState().execute();
    }, text);
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __znQueryDual?: { runs: number } }).__znQueryDual?.runs ?? 0), { timeout: 20_000 })
      .toBeGreaterThan(before);
  }
  const stats = await page.evaluate(() => (window as unknown as { __znQueryDual: { runs: number; exact: number; divergences: unknown[]; lastMs: number; served: { engine: number; memory: number } } }).__znQueryDual);
  console.log('NDBQUERY', JSON.stringify({ runs: stats.runs, exact: stats.exact, divergences: stats.divergences.length, served: stats.served }));
  expect(stats.divergences).toEqual([]);
  expect(stats.exact).toBeGreaterThan(QUERIES.length / 2);
  // The panel's answers come from the engine (LIKE and NEAR stay in memory for now)
  expect(stats.served.engine).toBeGreaterThan(QUERIES.length / 2);
});
