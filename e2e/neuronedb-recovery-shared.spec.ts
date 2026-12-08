import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { connect } from 'node:net';
import { openDamagedLake, showDamagedLake, bases, graphElements } from './fixtures/damaged-lake';

/**
 * A dossier shared through a local relay, its DataLake damaged: the recovery offered by its panel asks
 * first, as "Back" does, since the session is left. Cancelled, the dossier stays open in its session;
 * confirmed, the recovery runs; given up, the dossier opens again and takes its session back (its share
 * keys kept). Dev server only: drives the stores through Vite's module URLs.
 */

const RELAY_PORT = Number(process.env.RECOVERY_RELAY_PORT ?? 4473);
const SERVER = `ws://localhost:${RELAY_PORT}`;

let relay: ChildProcess;

test.beforeAll(async () => {
  relay = spawn('node', ['relay/index.js'], { stdio: 'ignore', env: { ...process.env, PORT: String(RELAY_PORT) } });
  // Ready once its port accepts connections
  const deadline = Date.now() + 10_000;
  for (;;) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = connect(RELAY_PORT, 'localhost', () => { socket.end(); resolve(true); });
      socket.on('error', () => resolve(false));
    });
    if (open) break;
    if (Date.now() > deadline) throw new Error('relay did not start');
    await new Promise((r) => setTimeout(r, 200));
  }
});

test.afterAll(() => { relay?.kill(); });

const syncMode = (page: Page) => page.evaluate(async () => (await import('/src/stores/syncStore.ts')).useSyncStore.getState().mode);

test('a DataLake damaged in a shared dossier: the recovery asks before leaving the session', async ({ page }) => {
  test.setTimeout(180_000);
  await page.context().addInitScript((server) => localStorage.setItem('zeroneurone-signaling-server', server), SERVER);
  const { dossierId, escaped } = await openDamagedLake(page);
  await page.evaluate(async () => {
    await (await import('/src/stores/syncStore.ts')).useSyncStore.getState().share('Partagé');
  });
  await expect.poll(() => syncMode(page), { timeout: 15_000 }).toBe('shared');
  await showDamagedLake(page);

  // Asked first; cancelled: nothing left, the dossier still in its session
  await page.getByTestId('lake-recover').click();
  const ask = page.getByRole('dialog').filter({ hasText: /Leave collaborative session|Quitter la session collaborative/ });
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: /^(Cancel|Annuler)$/ }).click();
  await expect(ask).toBeHidden();
  expect(await syncMode(page)).toBe('shared');
  await expect(page.getByTestId('imported-corrupt')).toBeVisible();

  // Confirmed: the session left, the recovery run
  await page.getByTestId('lake-recover').click();
  await ask.getByRole('button', { name: /^(Leave|Quitter)$/ }).click();
  await expect(page.getByTestId('recovery-report')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('recovery-cancel').click();
  // Given up: the dossier opens again on its own base, back in its session
  await page.locator('.react-flow__pane').waitFor({ state: 'visible', timeout: 30_000 });
  await expect.poll(() => graphElements(page), { timeout: 15_000 }).toBe(1);
  await expect.poll(() => syncMode(page), { timeout: 15_000 }).toBe('shared');
  expect(await bases(page)).toEqual([`zn-${dossierId}`, `zn-${dossierId}-cassee`]);
  expect(escaped).toEqual([]);
});
