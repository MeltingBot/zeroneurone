import { test, expect, type Page } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier, createElementOnCanvas } from './fixtures/test-utils';

/**
 * A dossier past its retention, by policy: warned (a notice), read only, or read only and its deletion or
 * redaction asked. The confirmation, dismissed, is not asked again while the days stay the same; asked
 * again when they change. A policy changed while the dossier is open applies at once.
 */

const DAY = 86_400_000;

/** The open dossier created `age` days ago, its retention of one day, under `policy` (none: no retention). */
const retention = (page: Page, policy: string | null, age: number) =>
  page.evaluate(async ({ policy, age, DAY }) => {
    const { useDossierStore } = await import('/src/stores/dossierStore.ts');
    const cur = useDossierStore.getState().currentDossier!;
    useDossierStore.setState({
      currentDossier: { ...cur, createdAt: new Date(Date.now() - age * DAY), retentionDays: policy === null ? undefined : 1, retentionPolicy: (policy ?? undefined) as never },
    });
  }, { policy, age, DAY });

const readOnly = (page: Page) => page.evaluate(async () => (await import('/src/stores/dossierStore.ts')).useDossierStore.getState().isReadOnly);

const deleteAsked = (page: Page) => page.getByText('This dossier will be permanently deleted.', { exact: false });
const redactAsked = (page: Page) => page.getByText('Redaction will permanently erase', { exact: false });

test('a dossier past its retention: notice, read only, deletion and redaction asked once per day count', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Rétention');
  await createElementOnCanvas(page, 300, 250);

  // Warned: a notice, still writable
  await retention(page, 'warn', 10);
  await expect(page.getByText('Retention expired 10 day(s) ago')).toBeVisible();
  expect(await readOnly(page)).toBe(false);

  // Deletion asked, read only; dismissed, not asked again by a change of the dossier
  await retention(page, 'delete', 10);
  await expect(deleteAsked(page)).toBeVisible();
  await expect.poll(() => readOnly(page)).toBe(true);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(deleteAsked(page)).toHaveCount(0);
  await retention(page, 'delete', 10);
  await page.waitForTimeout(500);
  await expect(deleteAsked(page)).toHaveCount(0);
  expect(await readOnly(page)).toBe(true);
  // A day later: asked again
  await retention(page, 'delete', 11);
  await expect(deleteAsked(page)).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(deleteAsked(page)).toHaveCount(0);

  // Redaction asked, read only, dismissed
  await retention(page, 'redact', 12);
  await expect(redactAsked(page)).toBeVisible();
  expect(await readOnly(page)).toBe(true);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(redactAsked(page)).toHaveCount(0);

  // Read only, nothing asked
  await retention(page, 'readonly', 13);
  await page.waitForTimeout(500);
  await expect(deleteAsked(page)).toHaveCount(0);
  await expect(redactAsked(page)).toHaveCount(0);
  expect(await readOnly(page)).toBe(true);

  // No retention: writable again
  await retention(page, null, 13);
  await expect.poll(() => readOnly(page)).toBe(false);
});
