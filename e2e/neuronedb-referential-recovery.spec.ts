import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage, openDataLakes, openDataLake } from './fixtures/test-utils';

/**
 * A shared DataLake (referential) whose base no longer opens (CORRUPT: its segments' Bloom filters
 * damaged): its preview offers the recovery on its page; the report, kept: its rows read
 * again, on its other base name, the raw copy of the broken base kept.
 */
test('a shared DataLake whose base is damaged: recovered from its window, kept, read again', async ({ page }) => {
  test.setTimeout(150_000);
  const escaped: string[] = [];
  page.on('pageerror', (err) => escaped.push(err.message));
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Enquête');
  const id = await page.evaluate(async () => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const ref = await s.createReferential('Antennes');
    await s.withReferentialBase(ref, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await writeRows(base as never, { elements: [Array.from({ length: 300 }, (_, i) => ({ id: `a${i}`, label: `Antenne ${i}`, kind: 'Antenne', properties: { insee: String(79000 + i) } })) as never] }, {});
      await base.flush();
      await s.setReferentialCounts(ref, { elements: 300, links: 0 });
    });
    return ref;
  });
  // A new session: no base open; its Bloom filters damaged, as the manifest lists them
  await page.reload();
  // The dossier shown again before going on: WebKit reports the module imports a navigation cuts as errors of the page
  await page.waitForSelector('[data-testid="canvas"]', { timeout: 30_000 });
  const blooms = await page.evaluate(async (id) => {
    const dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('neuronedb')).getDirectoryHandle(`znref-${id}`);
    const read = async (name: string) => new Uint8Array(await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer());
    const files = new Set<string>();
    for (const slot of ['manifest-0', 'manifest-1']) {
      const raw = await read(slot).catch(() => null);
      if (raw === null) continue;
      const headerLen = new DataView(raw.buffer).getUint32(4, true);
      const body = JSON.parse(new TextDecoder().decode(raw.subarray(8 + headerLen, raw.length - 32))) as { collections: Record<string, { segments: { files: { bloom: string } }[] }> };
      for (const seg of body.collections.importedElements?.segments ?? []) files.add(seg.files.bloom);
    }
    let n = 0;
    for (const name of files) {
      const bytes = await read(name).catch(() => null);
      if (bytes === null) continue;
      bytes[0] ^= 0xff;
      const out = await (await dir.getFileHandle(name)).createWritable();
      await out.write(bytes);
      await out.close();
      n++;
    }
    return n;
  }, id);
  expect(blooms).toBeGreaterThan(0);

  await goToHomePage(page);
  await openDataLakes(page);
  await openDataLake(page);
  // Its preview refused: unreadable said, the recovery offered
  await expect(page.getByTestId('referential-corrupt')).toBeVisible({ timeout: 30_000 });
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/referential-corrupt.png` });
  await page.getByTestId('referential-recovery-start').click();
  const report = page.getByTestId('referential-recovery-report');
  await expect(report).toBeVisible({ timeout: 60_000 });
  await expect(report).toContainText(/300 (of|sur) 300/);
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/referential-report.png` });
  await page.getByTestId('referential-recovery-keep').click();

  // Kept: previewed again, its rows there
  await expect(page.locator('[data-testid^="referential-recovery"], [data-testid="referential-corrupt"]')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId('datalake-tag-bar')).toHaveText(/Antenne\s*300/, { timeout: 30_000 });
  await expect(page.getByTestId('datalake-table')).toHaveAttribute('data-known', '100');
  const bases = await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('neuronedb');
    const names: string[] = [];
    for await (const [name] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) names.push(name);
    return names.filter((n) => n.startsWith('znref-')).sort();
  });
  expect(bases).toEqual([`znref-${id}-b`, `znref-${id}-cassee`]);
  expect(escaped).toEqual([]);
});
