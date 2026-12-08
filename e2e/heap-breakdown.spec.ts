import { test, expect } from '@playwright/test';
import { createWriteStream, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setupCleanEnvironment } from './fixtures/test-utils';
import { buildLargeDossierJson } from './fixtures/large-dossier';

/**
 * Where an open dossier's memory goes (Chromium). ZN_HEAP_STEPS=1: the heap
 * after a garbage collection with the dossier open, then after releasing in
 * turn the search index, the store's arrays and the Y.Doc (one line HEAP).
 * ZN_HEAP_OUT=file.heapsnapshot: a heap snapshot instead. ZN_HEAP_SIZE
 * elements (10 000 by default). On demand only.
 */
test.skip(!process.env.ZN_HEAP_OUT && process.env.ZN_HEAP_STEPS !== '1', 'heap breakdown: ZN_HEAP_STEPS=1 or ZN_HEAP_OUT=<file>');
test.setTimeout(600_000);

test('heap snapshot with a dossier open', async ({ page }) => {
  const size = Number(process.env.ZN_HEAP_SIZE ?? 10_000);
  await setupCleanEnvironment(page);
  const file = join(mkdtempSync(join(tmpdir(), 'zn-heap-')), 'dossier.json');
  writeFileSync(file, buildLargeDossierJson(size));
  const count = () => page.evaluate(async () => (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().elements.length);
  await page.click('[data-testid="import-button"]');
  await page.setInputFiles('input[type="file"]', file);
  await expect.poll(count, { timeout: 300_000, intervals: [200] }).toBe(size);
  const url = page.url();
  await page.waitForTimeout(3000);
  await page.goto(url);
  await expect.poll(count, { timeout: 300_000, intervals: [200] }).toBe(size);
  await page.waitForTimeout(3000);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.collectGarbage');
  if (process.env.ZN_HEAP_STEPS === '1') {
    const heap = async () => {
      await page.waitForTimeout(500);
      await cdp.send('HeapProfiler.collectGarbage');
      const { usedSize } = (await cdp.send('Runtime.getHeapUsage')) as { usedSize: number };
      return Math.round(usedSize / 1e5) / 10;
    };
    const steps: Record<string, number> = { open: await heap() };
    // The Y.Doc alone: from the home page, opened by the sync service, no view, no store
    const dossierId = url.split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
    await page.goto('/');
    await page.waitForTimeout(2000);
    steps.home = await heap();
    const maps = await page.evaluate(async (id) => {
      const { syncService } = await import('/src/services/syncService.ts');
      const doc = await syncService.openLocal(id);
      (window as unknown as { __heldDoc: unknown }).__heldDoc = doc;
      // The whole state as one update: what a joining peer receives in one message (relay limit 100 Mo)
      const Y = (await import('/node_modules/yjs/dist/yjs.mjs' as string)) as typeof import('yjs');
      const updateBytes = Y.encodeStateAsUpdate(doc).byteLength;
      return { elements: doc.getMap('elements').size, updateBytes };
    }, dossierId);
    steps.yDocAlone = await heap();
    steps.yDocElements = maps.elements;
    steps.yDocUpdateMb = Math.round(maps.updateBytes / 1e5) / 10;
    await page.evaluate(async () => {
      const { syncService } = await import('/src/services/syncService.ts');
      await syncService.close();
      (window as unknown as { __heldDoc: unknown }).__heldDoc = null;
    });
    steps.yDocClosed = await heap();
    await page.goto(url);
    await expect.poll(count, { timeout: 300_000, intervals: [200] }).toBe(size);
    await page.waitForTimeout(3000);
    steps.reopened = await heap();
    await page.evaluate(async () => (await import('/src/services/searchService.ts')).searchService.clear());
    steps.withoutSearchIndex = await heap();
    // The store's copies: emptied (the views have nothing to show any more)
    await page.evaluate(async () => {
      const { useDossierStore } = await import('/src/stores/dossierStore.ts');
      useDossierStore.setState({ elements: [], links: [] } as never);
    });
    steps.withoutStoreArrays = await heap();
    // The Y.Doc: closed and destroyed
    await page.evaluate(async () => (await import('/src/services/syncService.ts')).syncService.close());
    steps.withoutYDoc = await heap();
    await page.goto('about:blank').catch(() => {});
    steps.blankPage = await heap();
    console.log('HEAP', JSON.stringify({ size, ...steps }));
    return;
  }
  const out = createWriteStream(process.env.ZN_HEAP_OUT!);
  cdp.on('HeapProfiler.addHeapSnapshotChunk', (e: { chunk: string }) => out.write(e.chunk));
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  await new Promise<void>((resolve) => out.end(resolve));
});
