import { readFileSync } from 'node:fs';
import { test, expect, type Page } from './fixtures/test';
import { setupCleanEnvironment, waitForAppLoad, createTestDossier } from './fixtures/test-utils';

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    __znImport(path: string): Promise<any>;
    __tracked: boolean;
    __track: { marker: [number, number]; label: [number, number] | null }[];
  }
}

/** Import an app module as the app loaded it (a reused dev server adds `?t=`) */
const exposeImporter = (page: Page) =>
  page.addInitScript(() => {
    window.__znImport = (path: string) => {
      const loaded = performance
        .getEntriesByType('resource')
        .map((e) => e.name)
        .filter((name) => new URL(name).pathname === path);
      return import(/* @vite-ignore */ loaded.length > 0 ? loaded[loaded.length - 1] : new URL(path, location.href).href);
    };
  });

/** An element seen in Paris then in Marseille, linked to one that stays in Lyon; temporal mode on, at the first date. `depot`: an element that stays in Marseille */
async function openMovingElement(page: Page, { depot = false, linked = true } = {}) {
  await exposeImporter(page);
  await setupCleanEnvironment(page);
  await waitForAppLoad(page);
  await createTestDossier(page, 'Carte glissement');
  await page.evaluate(async ({ depot, linked }) => {
    const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
    const s = useDossierStore.getState();
    const seen = (id: string, date: string, lat: number, lng: number) => ({ id, date: new Date(date), label: id, geo: { type: 'point', lat, lng } });
    const car = await s.createElement('Car', { x: 0, y: 0 }, {
      events: [seen('first', '2026-01-01T10:00:00Z', 48.8566, 2.3522), seen('second', '2026-01-02T10:00:00Z', 43.2965, 5.3698)],
    });
    const dateRange = { start: new Date('2025-12-01T00:00:00Z'), end: new Date('2026-03-01T00:00:00Z') };
    const lyon = await s.createElement('Lyon', { x: 200, y: 0 }, { geo: { type: 'point', lat: 45.764, lng: 4.8357 }, dateRange });
    if (depot) await s.createElement('Depot', { x: 400, y: 0 }, { geo: { type: 'point', lat: 43.2965, lng: 5.3698 }, dateRange });
    if (linked) await s.createLink(car.id, lyon.id, { label: 'near' });
    (await window.__znImport('/src/stores/viewStore.ts')).useViewStore.getState().setDisplayMode('map');
  }, { depot, linked });
  await page.locator('.maplibregl-marker[title="Lyon"]').waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  await page.getByTitle('Temporal mode').click();
  // Second date of the dossier (after the start of Lyon's range): the car in Paris
  await page.locator('input[type="range"]').fill('1');
  await expect(page.locator('.maplibregl-marker[title="Car"]')).toBeVisible();
  await page.waitForTimeout(1000);
}

/** Step forward (then back once the marker has left, with `turnBack`) and record, frame by frame, where the marker and the link's label are */
async function stepAndTrack(page: Page, turnBack = false) {
  await page.evaluate((turnBack) => {
    const at = (selector: string): [number, number] | null => {
      const r = document.querySelector(selector)?.getBoundingClientRect();
      return r && r.width > 0 ? [r.x + r.width / 2, r.y + r.height / 2] : null;
    };
    const press = (title: string) => document.querySelector<HTMLElement>(`button[title="${title}"]`)!.click();
    window.__track = [];
    window.__tracked = false;
    // Until the marker rests (or is gathered), however slow the machine draws
    const start = performance.now();
    let last = '';
    let still = 0;
    const record = () => {
      const marker = at('.maplibregl-marker[title="Car"]');
      if (marker) window.__track.push({ marker, label: at('.link-label-overlay') });
      // Seen on its way (a slow machine draws few frames): turned back from there
      if (turnBack && marker && Math.abs(marker[1] - window.__track[0].marker[1]) > 5) {
        turnBack = false;
        press('Step back');
      }
      still = String(marker) === last ? still + 1 : 0;
      last = String(marker);
      if (performance.now() - start > 1500 && still >= 10) window.__tracked = true;
      else requestAnimationFrame(record);
    };
    record();
    press('Step forward');
  }, turnBack);
  await page.waitForFunction(() => window.__tracked, undefined, { timeout: 30_000 });
  return page.evaluate(() => window.__track);
}

const between = (y: number, a: number, b: number) => y > Math.min(a, b) + 5 && y < Math.max(a, b) - 5;

test('in temporal mode an element glides to its next position, its link with it', async ({ page }) => {
  test.setTimeout(120_000);
  await openMovingElement(page);
  const track = await stepAndTrack(page);

  const ys = track.map((f) => f.marker[1]);
  const [from, to] = [ys[0], ys[ys.length - 1]];
  expect(to - from).toBeGreaterThan(50);
  // Seen on the way, never backwards nor past the end
  expect(ys.filter((y) => between(y, from, to)).length).toBeGreaterThan(0);
  for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThanOrEqual(ys[i - 1] - 1);

  const labels = track.map((f) => f.label![1]);
  expect(labels.filter((y) => between(y, labels[0], labels[labels.length - 1])).length).toBeGreaterThan(0);
});

test('with reduced motion asked for, the element goes straight to its next position', async ({ page }) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openMovingElement(page);
  const ys = (await stepAndTrack(page)).map((f) => f.marker[1]);
  const [from, to] = [ys[0], ys[ys.length - 1]];
  expect(to - from).toBeGreaterThan(50);
  expect(ys.filter((y) => between(y, from, to))).toEqual([]);
});

test('a step taken during a glide leaves from where the element is', async ({ page }) => {
  test.setTimeout(120_000);
  await openMovingElement(page);
  const ys = (await stepAndTrack(page, true)).map((f) => f.marker[1]);
  const full = (await stepAndTrack(page)).map((f) => f.marker[1]);
  const [paris, marseille] = [full[0], full[full.length - 1]];

  // Turned back on the way: Marseille never reached, Paris found again
  expect(ys.filter((y) => between(y, paris, marseille)).length).toBeGreaterThan(0);
  expect(Math.max(...ys)).toBeLessThan(marseille - 5);
  expect(Math.abs(ys[ys.length - 1] - paris)).toBeLessThan(2);
});

test('an element joining a cluster is seen on the way, then gathered', async ({ page }) => {
  test.setTimeout(120_000);
  await openMovingElement(page, { depot: true });
  await expect(page.locator('.cluster-icon')).toHaveCount(0);
  const ys = (await stepAndTrack(page)).map((f) => f.marker[1]);
  // Hidden once gathered: the last place recorded is on the way
  expect(ys[ys.length - 1] - ys[0]).toBeGreaterThan(5);

  await expect(page.locator('.maplibregl-marker[title="Car"]')).toBeHidden();
  await expect(page.locator('.cluster-icon')).toHaveText('2');
});

test('an export started during a glide shows the element at its true position', async ({ page }) => {
  test.setTimeout(120_000);
  // Unlinked: nothing redraws the map on the way, the export does not wait
  await openMovingElement(page, { linked: false });
  const exported = async (step: boolean) => {
    await page.click('[data-testid="map-export"]');
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 30_000 }),
      page.evaluate((step) => {
        if (step) document.querySelector<HTMLElement>('button[title="Step forward"]')!.click();
        setTimeout(() => document.querySelector<HTMLElement>('[data-testid="map-export-svg"]')!.click(), 100);
      }, step),
    ]);
    return readFileSync((await download.path())!, 'utf-8').replace(/<image [^>]*>/, '');
  };
  const before = await exported(false);
  const during = await exported(true);
  await page.waitForTimeout(1500);
  const settled = await exported(false);
  expect(settled).toContain('Car');
  expect(settled).not.toBe(before);
  expect(during).toBe(settled);
});

test('with the trace shown, the links stay on the current position', async ({ page }) => {
  test.setTimeout(120_000);
  await openMovingElement(page);
  const label = page.locator('.link-label-overlay');
  await page.getByTitle('Step forward', { exact: true }).click();
  await page.waitForTimeout(1500);
  const without = (await label.boundingBox())!;
  await page.locator('button[title*="trace"]').click();
  await expect(page.locator('.maplibregl-marker[title="Car"]')).toHaveCount(2);
  await page.waitForTimeout(500);
  const shown = (await label.boundingBox())!;
  expect(Math.hypot(shown.x - without.x, shown.y - without.y)).toBeLessThan(2);
});
