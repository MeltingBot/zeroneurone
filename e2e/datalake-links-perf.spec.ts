// Bench: an add from the DataLake by number of links copied (LINK_ADD_LIMIT was set from it).
// NUMS numbers, N calls over PAIRS pairs; elements then links copied (read, copy, first paint),
// the shared dossier's size (Y.js state) before and after, long tasks for 3 s, frames while
// panning, then the dossier reopened. Chromium; run explicitly, results printed and in OUT:
//
//   BENCH_LINKS=1 NUMS=500 PAIRS=5000 SIZES=1000,10000 OUT=/tmp/links.json npx playwright test datalake-links-perf --project=chromium
import { test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

const NUMS = Number(process.env.NUMS ?? 40);
const PAIRS = Number(process.env.PAIRS ?? 20);
const SIZES = (process.env.SIZES ?? '1000,2500,5000,10000,20000').split(',').map(Number);
const OUT = process.env.OUT ?? '/tmp/datalake-links-perf.json';
const results: unknown[] = [];
test.describe.configure({ mode: 'serial', timeout: 20 * 60 * 1000 });
test.skip(process.env.BENCH_LINKS !== '1', 'bench: BENCH_LINKS=1');

for (const n of SIZES) {
  test(`liens ${n}`, async ({ page }) => {
    await setupCleanEnvironment(page);
    await createTestDossier(page, `Banc ${n}`);
    const url = page.url();
    const dossierId = url.split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
    await page.evaluate(async ([dossierId, n, NUMS_, PAIRS_]) => {
      const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
      await withDossierBase(dossierId as never, async (base) => {
        await base.ensureCollection(d.IMPORTED_ELEMENTS);
        await base.ensurePointIndex(d.IMPORTED_ELEMENTS, d.CANVAS_INDEX, { x: 'position.x', y: 'position.y' });
        await base.ensureTextIndex(d.IMPORTED_ELEMENTS, d.IMPORTED_TEXT, ['label']);
        const nums = Array.from({ length: NUMS_ }, (_, i) => `+336${String(i).padStart(8, '0')}`);
        await base.putMany(d.IMPORTED_ELEMENTS, nums.map((x, i) => ({ id: x, label: x, position: { x: i * 120, y: 0 } })));
        const load = await base.bulkLoad(d.IMPORTED_LINKS, { edges: d.IMPORTED_EDGES });
        const t0 = Date.UTC(2024, 0, 1);
        await load.add(Array.from({ length: n as number }, (_, i) => {
          const p = i % (PAIRS_ as number);
          const x = p % (NUMS_ as number), y = (x + 1 + Math.floor(p / (NUMS_ as number))) % (NUMS_ as number);
          const [a, b] = i % 2 === 0 ? [nums[x], nums[y]] : [nums[y], nums[x]];
          return { id: `c${i}`, fromId: a, toId: b, at: t0 + i * 60_000, type: 'Appel', properties: { 'Durée': i % 600 } };
        }));
        await load.commit();
      });
    }, [dossierId, n, NUMS, PAIRS] as const);
    await page.goto('/');
    await page.goto(url);
    await page.waitForSelector('.react-flow__pane');
    await page.waitForTimeout(1500);
    const r = await page.evaluate(async ([dossierId, limit, NUMS_]) => {
      const w = window as unknown as { __lt: number[] };
      w.__lt = [];
      new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__lt.push(e.duration); }).observe({ type: 'longtask', buffered: false });
      const [{ withDossierBase }, d, rows, promo, { useDossierStore }] = await Promise.all([
        import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts'), import('/src/services/dataLakeRows.ts'),
        import('/src/services/importedPromotion.ts'), import('/src/stores/dossierStore.ts'),
      ]);
      const docs = await withDossierBase(dossierId as never, (b) => b.getMany(d.IMPORTED_ELEMENTS, Array.from({ length: NUMS_ }, (_, i) => `+336${String(i).padStart(8, '0')}`)));
      const [{ syncService }, Y] = await Promise.all([import('/src/services/syncService.ts'), import('/node_modules/.vite/deps/yjs.js').catch(() => import('yjs'))]);
      const ydocBytes = () => { const doc = syncService.getYDoc(); return doc ? Y.encodeStateAsUpdate(doc).byteLength : -1; };
      const before = ydocBytes();
      const s = useDossierStore.getState();
      const t = performance.now();
      const made = rows.addRowsToGraph(s, docs.filter(Boolean).map((x) => rows.rowOf(x as never)), { x: 0, y: 0 });
      const tEl = performance.now();
      const copied = new Map(useDossierStore.getState().elements.map((e) => [promo.importedIdOf(e)!, e]));
      const res = await withDossierBase(dossierId as never, (b) => promo.copyImportedLinks(useDossierStore.getState(), b, copied, new Set(copied.keys()), limit as number));
      const tLinks = performance.now();
      await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
      return { ydocBeforeKB: Math.round(before / 1024), ydocAfterKB: Math.round(ydocBytes() / 1024), elements: made.length, links: res.links.length, elementsMs: Math.round(tEl - t), readAndCopyMs: Math.round(tLinks - tEl), firstPaintMs: Math.round(performance.now() - t) };
    }, [dossierId, 1_000_000, NUMS] as const);
    await page.waitForTimeout(3000);
    const lt = await page.evaluate(() => (window as unknown as { __lt: number[] }).__lt);
    const dom = await page.evaluate(() => document.querySelectorAll('.react-flow__edge').length);
    // Canvas panned: 60 steps
    await page.evaluate(() => {
      const w = window as unknown as { __f: number[]; __on: boolean };
      w.__f = []; w.__on = true; let last = performance.now();
      const tick = () => { const now = performance.now(); w.__f.push(now - last); last = now; if (w.__on) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    const box = (await page.locator('.react-flow__pane').boundingBox())!;
    await page.mouse.move(box.x + 30, box.y + 30);
    await page.mouse.down();
    for (let i = 1; i <= 60; i++) { await page.mouse.move(box.x + 30 + i * 4, box.y + 30 + i * 2); await page.waitForTimeout(16); }
    await page.mouse.up();
    const f = await page.evaluate(() => { const w = window as unknown as { __f: number[]; __on: boolean }; w.__on = false; return w.__f; });
    const sorted = [...f].sort((a, b) => a - b);
    // Reopened: until every link is in the store
    await page.waitForTimeout(2000);
    await page.goto('/');
    const t0 = Date.now();
    await page.goto(url);
    let seen = -1;
    for (let k = 0; k < 240; k++) {
      seen = await page.evaluate(async () => { try { return (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().links.length; } catch { return -2; } });
      if (seen >= r.links) break;
      await page.waitForTimeout(250);
    }
    const reopenMs = Date.now() - t0;
    const out = {
      n, nums: NUMS, pairs: PAIRS, reopenMs, ...r, edgesInDom: dom,
      longTaskTotalMs: Math.round(lt.reduce((a, b) => a + b, 0)), longTaskMaxMs: Math.round(Math.max(0, ...lt)),
      panMedianFrameMs: Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0), panP95FrameMs: Math.round(sorted[Math.floor(sorted.length * 0.95)] ?? 0), panWorstFrameMs: Math.round(sorted.at(-1) ?? 0),
    };
    console.log(JSON.stringify(out));
    results.push(out);
    writeFileSync(OUT, JSON.stringify(results, null, 1));
  });
}
