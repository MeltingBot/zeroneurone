import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, goToHomePage } from './fixtures/test-utils';

/**
 * D7 of docs/datalake-commun-v1.md, on the real engine: a referential's base cannot change key while
 * another tab holds it. Encryption turned on from either of two tabs reading the same referential is
 * refused before any copy (ReferentialBusyError, nothing written); the other tab closed, it goes through
 * and the referential reads under the new key.
 */

type Outcome = { ok: true } | { ok: false; code: string | null; message: string };

/** The referential's elements, read from `p` (its base opened there, shared). */
const readDocs = (p: Page) =>
  p.evaluate(async () => {
    // The app's own instance of each module: the dev server serves an edited one with `?t=…`
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const s = (await import(/* @vite-ignore */ loaded('/src/db/storageSelect.ts'))) as typeof import('../src/db/storageSelect');
    const d = (await import(/* @vite-ignore */ loaded('/src/db/importedData.ts'))) as typeof import('../src/db/importedData');
    const [ref] = await s.listReferentials();
    return s.withReferentialBase(ref.id, async (base) => (await base.stats()).collections[d.IMPORTED_ELEMENTS]?.docs ?? 0);
  });

/** The referential's record: its base, encrypted or not. */
const record = (p: Page) =>
  p.evaluate(async () => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const s = (await import(/* @vite-ignore */ loaded('/src/db/storageSelect.ts'))) as typeof import('../src/db/storageSelect');
    const [ref] = await s.referentialRegistry.all();
    return { base: ref.base, encrypted: ref.encrypted };
  });

/** Every base moved under `key` (32 bytes, given as numbers) from `p`. */
const reencrypt = (p: Page, key: number[]) =>
  p.evaluate(async (bytes): Promise<Outcome> => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const s = (await import(/* @vite-ignore */ loaded('/src/db/storageSelect.ts'))) as typeof import('../src/db/storageSelect');
    try {
      await s.reencryptStorage(null, new Uint8Array(bytes));
      return { ok: true };
    } catch (err) {
      return { ok: false, code: (err as { code?: string }).code ?? null, message: String((err as Error).message ?? err) };
    }
  }, key);

test('encryption waits for the other tabs to let go of a referential', async ({ page, context }) => {
  test.setTimeout(120_000);
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Enquête');
  await goToHomePage(page);
  await page.locator('[data-testid="view-dossiers-link"]').click();
  await page.getByTestId('referentials-button').click();
  await page.getByTestId('referential-name').fill('Sociétés');
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('referential-file').click();
  await (await chooser).setFiles({ name: 'societes.csv', mimeType: 'text/csv', buffer: Buffer.from('nom,ville\nAlpha,Paris\nBeta,Lyon\nGamma,Nantes\n') });
  await page.getByTestId('json-mapping-import').click();
  await expect(page.getByTestId('referential-row')).toHaveCount(1);
  const before = await record(page);
  expect(before.encrypted).toBe(false);

  // A second tab reads the referential: both hold its base, one leading, the other following
  const other = await context.newPage();
  await other.goto('/');
  await other.waitForLoadState('networkidle');
  expect(await readDocs(other)).toBe(3);
  expect(await readDocs(page)).toBe(3);

  const key = Array.from({ length: 32 }, (_, i) => (i * 37 + 11) % 256);

  // Encryption turned on: refused before anything is migrated, no key made
  const enabled = await page.evaluate(async (): Promise<Outcome & { meta: number }> => {
    const loaded = (file: string) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => new URL(n).pathname === file) ?? file;
    const [m, { db }] = (await Promise.all([
      import(/* @vite-ignore */ loaded('/src/services/encryption/migrationService.ts')),
      import(/* @vite-ignore */ loaded('/src/db/database.ts')),
    ])) as [typeof import('../src/services/encryption/migrationService'), typeof import('../src/db/database')];
    try {
      await m.enableEncryption('mot de passe de test');
      return { ok: true, meta: await db._encryptionMeta.count() };
    } catch (err) {
      return { ok: false, code: (err as { code?: string }).code ?? null, message: String((err as Error).message ?? err), meta: await db._encryptionMeta.count() };
    }
  });
  expect(enabled).toMatchObject({ ok: false, code: 'REFERENTIAL_BUSY', meta: 0 });
  expect(await record(page)).toEqual(before);

  // From the first tab: refused, nothing copied
  const fromFirst = await reencrypt(page, key);
  expect(fromFirst).toMatchObject({ ok: false, code: 'REFERENTIAL_BUSY' });
  expect(await record(page)).toEqual(before);

  // From the second, the first holding it again: refused the same
  expect(await readDocs(page)).toBe(3);
  const fromOther = await reencrypt(other, key);
  expect(fromOther).toMatchObject({ ok: false, code: 'REFERENTIAL_BUSY' });
  expect(await record(other)).toEqual(before);
  expect(await readDocs(other)).toBe(3);

  // The second tab closed: the first is alone, encryption goes through
  await other.close();
  await expect.poll(async () => (await reencrypt(page, key)).ok, { timeout: 30_000 }).toBe(true);
  const after = await record(page);
  expect(after.encrypted).toBe(true);
  expect(after.base).not.toBe(before.base);
  expect(await readDocs(page)).toBe(3);
});
