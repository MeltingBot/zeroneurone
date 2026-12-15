import { test, expect, type Page } from '@playwright/test';
import { writeFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setupCleanEnvironment, waitForAppLoad, openImportedDossier } from './fixtures/test-utils';

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    __znImport(path: string): Promise<any>;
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
      // Absolute: WebKit resolves a path imported from an init script against no page
      return import(/* @vite-ignore */ loaded.length > 0 ? loaded[loaded.length - 1] : new URL(path, location.href).href);
    };
  });

/** Two places in Paris and Lyon linked, and a zone around Marseille */
function dossierJson(): string {
  const now = new Date().toISOString();
  const element = (id: string, label: string, x: number, geo: unknown, shape = 'circle') => ({
    id, label, notes: '', tags: [], properties: [], confidence: null, source: '', date: null, dateRange: null,
    position: { x, y: 0 }, isPositionLocked: false, geo, events: [], assetIds: [], parentGroupId: null,
    isGroup: false, isAnnotation: false, childIds: [],
    visual: { color: '#93c5fd', borderColor: '#a8a29e', shape, size: 'medium', icon: null, image: null },
    createdAt: now, updatedAt: now,
  });
  return JSON.stringify({
    version: '1.0.0',
    dossier: { options: { showLegend: true }, legend: [{ target: 'element', color: '#93c5fd', shape: 'diamond', label: 'Ville étape' }, { target: 'zone', color: '#93c5fd', label: 'Secteur' }] },
    elements: [
      element('a', 'Paris', 0, { type: 'point', lat: 48.8566, lng: 2.3522 }),
      element('b', 'Lyon', 300, { type: 'point', lat: 45.764, lng: 4.8357 }, 'diamond'),
      element('c', 'Marseille', 600, { type: 'polygon', coordinates: [[5.3, 43.25], [5.45, 43.25], [5.45, 43.35], [5.3, 43.35]], center: { lat: 43.3, lng: 5.375 } }),
    ],
    links: [{
      id: 'ab', fromId: 'a', toId: 'b', label: 'livre', notes: '', tags: [], properties: [], confidence: null,
      source: '', date: null, dateRange: null, direction: 'forward', directed: true,
      visual: { color: '#c75d5d', style: 'dashed', thickness: 3 },
      sourceHandle: 'source-right', targetHandle: 'target-left', createdAt: now, updatedAt: now,
    }],
  });
}

/** Import the dossier and switch to the map, once its markers show */
async function openMap(page: Page, json = dossierJson()) {
  await exposeImporter(page);
  await setupCleanEnvironment(page);
  await waitForAppLoad(page);
  const file = join(mkdtempSync(join(tmpdir(), 'zn-')), 'map.json');
  writeFileSync(file, json);
  await page.click('[data-testid="import-button"]');
  await page.setInputFiles('input[type="file"]', file);
  await openImportedDossier(page);
  await page.waitForSelector('.react-flow__node');
  await page.evaluate(async () => {
    const { useViewStore } = await window.__znImport('/src/stores/viewStore.ts');
    useViewStore.getState().setDisplayMode('map');
  });
  await expect(page.locator('.maplibregl-canvas')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(2000);
}

/** Pixels of the map in the zone tools' green (#10b981): a zone drawn or edited shows */
async function greenPixels(page: Page): Promise<number> {
  const png = await page.locator('.maplibregl-canvas').screenshot();
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 16) < 12 && Math.abs(d[i + 1] - 185) < 12 && Math.abs(d[i + 2] - 129) < 12) n++;
    return n;
  }, png.toString('base64'));
}

/** Exported map SVG */
async function exportSvg(page: Page): Promise<string> {
  await page.click('[data-testid="map-export"]');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), page.click('[data-testid="map-export-svg"]')]);
  return readFileSync((await download.path())!, 'utf-8');
}

test('the map exports as SVG: basemap image, vector links, zones and markers', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'no WebGL map in headless Firefox');
  test.setTimeout(120_000);
  await openMap(page);
  // The dossier legend shows on the map too
  await expect(page.locator('[data-legend-box]')).toContainText('Ville étape');
  await expect(page.locator('[data-legend-box]')).toContainText('Secteur');

  await page.click('[data-testid="map-export"]');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), page.click('[data-testid="map-export-svg"]')]);
  expect(download.suggestedFilename()).toMatch(/_carte_.*\.svg$/);
  const svg = readFileSync((await download.path())!, 'utf-8');

  expect(svg).toMatch(/<image href="data:image\/png/);
  for (const label of ['Paris', 'Lyon', 'livre']) expect(svg).toContain(label);
  // Each marker keeps the shape of its element
  expect(svg).toMatch(/<circle [^>]*fill="rgb\(147, 197, 253\)"/);
  expect(svg).toMatch(/<polygon points="[^"]+" fill="rgb\(147, 197, 253\)"/);
  // The legend is drawn under the map
  expect(svg).toContain('<g id="legend">');
  expect(svg).toContain('Ville étape');
  expect(svg).toContain('Secteur');
  // The link as a vector: dashed polyline in its colour, with its arrow
  expect(svg).toMatch(/<polyline [^>]*stroke="#c75d5d"[^>]*stroke-dasharray/);
  expect(svg).toMatch(/<path d="M10 2 L18 18 L10 13 L2 18 Z"/);
  // The zone as a vector path
  expect(svg).toMatch(/<g id="zones"><path d="M/);

  await page.setContent(`<body style="margin:0">${svg}</body>`);
  await page.screenshot({ path: test.info().outputPath('map.png') });
});

/**
 * The zone layers are added whatever the basemap is still loading (they used
 * to wait for a signal a remote basemap may never send), and again after a
 * basemap switch; drawing a zone shows its outline.
 */
test('zones show after a basemap switch, a zone being drawn shows', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'no WebGL map in headless Firefox');
  test.setTimeout(120_000);
  await openMap(page);

  // The basemap is chosen in the display settings of the map
  await page.getByRole('button', { name: 'Views' }).click();
  await page.getByRole('combobox', { name: 'Basemap' }).selectOption('osm');
  await page.waitForTimeout(3000);
  expect(await exportSvg(page)).toMatch(/<g id="zones"><path d="M/);

  // Two clicks of a zone being drawn: its dashed green outline is on the map
  const map = page.locator('.maplibregl-canvas');
  const green = () => greenPixels(page);
  const before = await green();
  // Drawing started while tiles load (just zoomed in)
  const box = (await map.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -600);
  await page.getByRole('button', { name: 'Zone', exact: true }).click();
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.5);
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.6);
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.3);
  await page.waitForTimeout(500);
  expect(await green()).toBeGreaterThan(before + 50);
});

/** With no element located, the map stays usable: right-click makes an element or a zone there */
test('right-click on a map with no element located: elements, a link, a zone', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'no WebGL map in headless Firefox');
  test.setTimeout(120_000);
  const data = JSON.parse(dossierJson());
  data.elements = data.elements.slice(0, 1).map((e: Record<string, unknown>) => ({ ...e, geo: null }));
  data.links = [];
  await openMap(page, JSON.stringify(data));
  await expect(page.getByText('No geolocated elements')).toBeVisible();

  const located = (type: string) => page.evaluate(async (t) => {
    const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
    return useDossierStore.getState().elements.filter((e: { geo?: { type?: string } | null }) => e.geo?.type === t).length;
  }, type);
  const box = (await page.locator('.maplibregl-canvas').boundingBox())!;
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;

  // An element located where the map was right-clicked
  await page.mouse.click(...at(0.5, 0.5), { button: 'right' });
  await page.getByRole('menuitem', { name: 'New element' }).click();
  await expect.poll(() => located('point')).toBe(1);
  await expect(page.getByText('No geolocated elements')).toBeHidden();

  // A second one elsewhere: not on top of the first on the canvas
  await page.mouse.click(...at(0.75, 0.35), { button: 'right' });
  await page.getByRole('menuitem', { name: 'New element' }).click();
  await expect.poll(() => located('point')).toBe(2);
  const positions = await page.evaluate(async () => {
    const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
    return useDossierStore.getState().elements.map((e: { position: { x: number; y: number } }) => `${Math.round(e.position.x)},${Math.round(e.position.y)}`);
  });
  expect(new Set(positions).size).toBe(positions.length);

  // Both selected (Shift+click), then linked from the marker menu
  const markers = page.locator('.map-marker-simple');
  await expect(markers).toHaveCount(2);
  await markers.nth(0).click();
  await markers.nth(1).click({ modifiers: ['Shift'] });
  await markers.nth(1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Connect' }).click();
  // The right-click did not start dragging the marker: moving the mouse leaves it in place
  const geos = () => page.evaluate(async () => {
    const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
    return JSON.stringify(useDossierStore.getState().elements.map((e: { geo: unknown }) => e.geo));
  });
  const before = await geos();
  await page.mouse.move(...at(0.4, 0.8), { steps: 5 });
  await page.mouse.click(...at(0.4, 0.8));
  expect(await geos()).toBe(before);
  await expect.poll(() => page.evaluate(async () => {
    const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
    return useDossierStore.getState().links.length;
  })).toBe(1);
  await page.keyboard.press('Escape');

  // Right-click on the link line, halfway between the two markers: the link's menu
  const dots = page.locator('.map-marker-shape');
  const [a, b] = [(await dots.nth(0).boundingBox())!, (await dots.nth(1).boundingBox())!];
  const mid = [(a.x + a.width / 2 + b.x + b.width / 2) / 2, (a.y + a.height / 2 + b.y + b.height / 2) / 2] as const;
  await page.waitForTimeout(500);
  // A click on the line selects the link, drawn with an accent outline
  await page.mouse.click(...mid);
  await expect.poll(() => page.evaluate(async () => {
    const { useSelectionStore } = await window.__znImport('/src/stores/selectionStore.ts');
    return useSelectionStore.getState().selectedLinkIds.size;
  })).toBe(1);
  await page.mouse.click(...mid, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete link' }).click();
  await expect.poll(() => page.evaluate(async () => {
    const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
    return useDossierStore.getState().links.length;
  })).toBe(0);

  // A zone drawn from the same menu
  await page.mouse.click(...at(0.2, 0.7), { button: 'right' });
  await page.getByRole('menuitem', { name: 'Zone' }).click();
  await page.getByRole('menuitem', { name: 'Polygon' }).click();
  await page.mouse.click(...at(0.3, 0.3));
  await page.mouse.click(...at(0.6, 0.3));
  await page.mouse.click(...at(0.5, 0.6));
  await page.mouse.dblclick(...at(0.5, 0.6));
  await expect.poll(() => located('polygon')).toBe(1);
});

/**
 * Over an existing zone: drawing a new one is not taken over by it (no
 * selection, no edit), and the zone is deleted from its menu (right-click in it)
 */
test('drawing over a zone, deleting a zone from the map', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'no WebGL map in headless Firefox');
  test.setTimeout(120_000);
  const data = JSON.parse(dossierJson());
  // Marseille's zone, wide enough to cover the middle of the map
  data.elements = data.elements.map((e: { id: string; geo: unknown }) => e.id === 'c'
    ? { ...e, geo: { type: 'polygon', coordinates: [[-2, 44], [6, 44], [6, 49], [-2, 49]], center: { lat: 46.5, lng: 2 } } }
    : e);
  await openMap(page, JSON.stringify(data));
  const box = (await page.locator('.maplibregl-canvas').boundingBox())!;
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;
  const state = () => page.evaluate(async () => {
    const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
    const { useSelectionStore } = await window.__znImport('/src/stores/selectionStore.ts');
    return {
      zones: useDossierStore.getState().elements.filter((e: { geo?: { type?: string } | null }) => e.geo?.type === 'polygon').length,
      selected: useSelectionStore.getState().selectedElementIds.size,
    };
  });

  await page.getByRole('button', { name: 'Zone', exact: true }).click();
  await page.mouse.click(...at(0.35, 0.4));
  await page.mouse.click(...at(0.55, 0.4));
  await page.mouse.click(...at(0.45, 0.6));
  expect((await state()).selected).toBe(0);
  await page.mouse.dblclick(...at(0.45, 0.6));
  await expect.poll(async () => (await state()).zones).toBe(2);

  // Right-click inside the first zone, away from the new one: its menu, Delete
  await page.keyboard.press('Escape');
  await page.mouse.click(...at(0.2, 0.75), { button: 'right' });
  // Creating there stays offered inside a zone
  await expect(page.getByRole('menuitem', { name: 'New element' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect.poll(async () => (await state()).zones).toBe(1);
});

/** A zone's outline is edited on the map from its menu: a point dragged changes it */
test('a zone outline is edited on the map from its menu', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'no WebGL map in headless Firefox');
  test.setTimeout(120_000);
  await openMap(page);
  const zoneGeo = () => page.evaluate(async () => {
    const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
    return JSON.stringify(useDossierStore.getState().elements.find((e: { label: string }) => e.label === 'Marseille').geo.coordinates);
  });
  const before = await zoneGeo();
  // The map framed on Marseille first: in the opening frame its marker is below the map's edge, which
  // Chromium scrolls to and WebKit does not
  await page.evaluate(async () => {
    const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
    const zone = useDossierStore.getState().elements.find((e: { label: string }) => e.label === 'Marseille');
    window.dispatchEvent(new CustomEvent('map:flyToPolygon', { detail: { coordinates: zone.geo.coordinates } }));
  });
  await page.waitForTimeout(1500);

  // Marseille's marker: its menu, Edit shape (the map frames the zone)
  const editShape = async () => {
    await page.locator('.map-marker-simple', { hasText: 'Marseille' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Edit shape' }).click();
    await page.waitForTimeout(1500);
  };
  await editShape();
  // Where the outline's first point is on screen in that frame, from the map's
  // SVG export (the zone being edited is not in its layer: Escape first)
  await page.keyboard.press('Escape');
  const svg = await exportSvg(page);
  const [, x, y] = svg.match(/<g id="zones"><path d="M([\d.]+),([\d.]+)/)!.map(Number);
  await editShape();
  const frame = (await page.locator('.maplibregl-canvas').boundingBox())!;
  await page.mouse.move(frame.x + x, frame.y + y);
  await page.mouse.down();
  await page.mouse.move(frame.x + x - 40, frame.y + y - 40, { steps: 8 });
  await page.mouse.up();
  // A click away from the zone saves the outline
  await page.mouse.click(frame.x + 20, frame.y + frame.height - 20);
  await expect.poll(zoneGeo).not.toBe(before);
});

/**
 * A zone just drawn is edited from its detail: its outline and points show.
 * The edit layers used to wait for a style signal a remote basemap may never
 * send, and the zone, hidden while edited, then vanished.
 */
test('a zone just drawn shows while edited from its detail', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'no WebGL map in headless Firefox');
  test.setTimeout(120_000);
  const data = JSON.parse(dossierJson());
  data.elements = data.elements.slice(0, 1);
  data.links = [];
  await openMap(page, JSON.stringify(data));
  const box = (await page.locator('.maplibregl-canvas').boundingBox())!;
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;
  await page.mouse.click(...at(0.5, 0.5), { button: 'right' });
  await page.getByRole('menuitem', { name: 'Zone' }).click();
  await page.getByRole('menuitem', { name: 'Polygon' }).click();
  await page.mouse.click(...at(0.3, 0.3));
  await page.mouse.click(...at(0.6, 0.3));
  await page.mouse.click(...at(0.5, 0.6));
  await page.mouse.dblclick(...at(0.5, 0.6));
  // The new zone is selected: its detail, Location section
  await page.getByText('Location', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit shape' })).toBeVisible();

  await page.getByRole('button', { name: 'Edit shape' }).click();
  await page.waitForTimeout(1500);
  // Its dashed outline and points (the fill is translucent): none when it vanished
  expect(await greenPixels(page)).toBeGreaterThan(80);
});

/** A zone and an element linked from the map: the element, Shift+click in the zone, Connect */
test('a zone and an element are linked from the map', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'no WebGL map in headless Firefox');
  test.setTimeout(120_000);
  const data = JSON.parse(dossierJson());
  data.elements = data.elements.map((e: { id: string; geo: unknown }) => e.id === 'c'
    ? { ...e, geo: { type: 'polygon', coordinates: [[-2, 44], [6, 44], [6, 49], [-2, 49]], center: { lat: 46.5, lng: 2 } } }
    : e);
  await openMap(page, JSON.stringify(data));
  const box = (await page.locator('.maplibregl-canvas').boundingBox())!;
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;
  const links = () => page.evaluate(async () => {
    const { useDossierStore } = await window.__znImport('/src/stores/dossierStore.ts');
    return useDossierStore.getState().links.length;
  });
  const linksBefore = await links();

  await page.locator('.map-marker-simple', { hasText: 'Lyon' }).click();
  await page.keyboard.down('Shift');
  await page.mouse.click(...at(0.2, 0.75));
  await page.keyboard.up('Shift');
  await expect.poll(() => page.evaluate(async () => {
    const { useSelectionStore } = await window.__znImport('/src/stores/selectionStore.ts');
    return useSelectionStore.getState().selectedElementIds.size;
  })).toBe(2);
  await page.mouse.click(...at(0.2, 0.75), { button: 'right' });
  await page.getByRole('menuitem', { name: 'Connect' }).click();
  await expect.poll(links).toBe(linksBefore + 1);
});

/** While a marker is dragged its links follow it, before the position is saved */
test('links follow a marker while it is dragged', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'no WebGL map in headless Firefox');
  test.setTimeout(120_000);
  await openMap(page);
  const center = async (label: string) => {
    const b = (await page.locator('.map-marker-simple', { hasText: label }).locator('.map-marker-shape').boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const paris = await center('Paris');
  const lyon = await center('Lyon');
  const to = { x: lyon.x - 200, y: lyon.y };

  await page.mouse.move(lyon.x, lyon.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.waitForTimeout(300);
  // The link's red (#c75d5d) around the new line's middle, the button still held
  const mid = { x: (paris.x + to.x) / 2, y: (paris.y + to.y) / 2 };
  const png = await page.screenshot({ clip: { x: mid.x - 20, y: mid.y - 20, width: 40, height: 40 } });
  await page.mouse.up();
  const red = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 199) < 20 && Math.abs(d[i + 1] - 93) < 20 && Math.abs(d[i + 2] - 93) < 20) n++;
    return n;
  }, png.toString('base64'));
  expect(red).toBeGreaterThan(5);
});

/**
 * The map's display settings sit in the Views tab, not in its toolbar:
 * marker names (a selected marker keeps its own), links and their labels.
 */
test('map display settings: marker names, links and link labels', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'no WebGL map in headless Firefox');
  test.setTimeout(120_000);
  await openMap(page);
  await expect(page.getByRole('button', { name: '3D', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Views' }).click();
  await expect(page.getByText('Map display')).toBeVisible();

  const names = page.locator('.map-marker-label');
  await expect(names).toHaveCount(3); // the zone's marker too
  await page.getByRole('switch', { name: 'Marker names' }).click();
  await expect(names).toHaveCount(0);
  const hidden = await exportSvg(page);
  expect(hidden).not.toContain('>Paris<');
  expect(hidden).not.toContain('>Lyon<');
  // A selected marker keeps its name
  await page.getByTitle('Lyon', { exact: true }).click({ timeout: 10_000 });
  await expect(names).toHaveCount(1);

  const linkLabel = page.locator('.link-label-overlay');
  await expect(linkLabel).toHaveCount(1);
  await page.getByRole('switch', { name: 'Link labels' }).click();
  await expect(linkLabel).toHaveCount(0);
  await page.getByRole('switch', { name: 'Link labels' }).click();
  await expect(linkLabel).toHaveCount(1);

  // Links hidden: neither lines nor labels, in the map or its export
  await page.getByRole('switch', { name: 'Links', exact: true }).click();
  await expect(linkLabel).toHaveCount(0);
  await expect(page.getByRole('switch', { name: 'Link labels' })).toHaveCount(0);
  expect(await exportSvg(page)).not.toMatch(/<polyline [^>]*stroke="#c75d5d"/);
});

/**
 * A view saved on the map keeps its framing (centre, zoom, tilt, rotation):
 * opened again, from the canvas, the map goes back to it. Canvas positions,
 * meaningless there, are not offered.
 */
test('a view saved on the map brings the map back to its framing', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'no WebGL map in headless Firefox');
  test.setTimeout(120_000);
  await openMap(page);
  const camera = () => page.evaluate(async () => {
    const { useViewStore } = await window.__znImport('/src/stores/viewStore.ts');
    return useViewStore.getState().mapCamera;
  });

  // Frame Lyon closely, tilted and turned
  const lyon = { lng: 4.8357, lat: 45.764, zoom: 12, pitch: 30, bearing: 20 };
  await page.evaluate(async (c) => {
    const { useViewStore } = await window.__znImport('/src/stores/viewStore.ts');
    useViewStore.setState({ pendingMapCamera: c });
  }, lyon);
  await expect.poll(async () => (await camera())?.zoom).toBeCloseTo(12, 1);

  await page.getByRole('button', { name: 'Views' }).click();
  await page.getByRole('button', { name: 'Save current view' }).click();
  await expect(page.getByText(/Include positions/)).toHaveCount(0);
  await page.getByPlaceholder('View name...').fill('Lyon proche');
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  // Elsewhere, then on the canvas
  await page.evaluate(async () => {
    const { useViewStore } = await window.__znImport('/src/stores/viewStore.ts');
    useViewStore.setState({ pendingMapCamera: { lng: 2.35, lat: 48.85, zoom: 5, pitch: 0, bearing: 0 } });
  });
  await expect.poll(async () => (await camera())?.zoom).toBeCloseTo(5, 1);
  await page.getByRole('button', { name: 'Canvas', exact: true }).click();
  await page.waitForSelector('.react-flow__node');

  // Opening the view: map again, on its framing
  await page.getByRole('button', { name: 'Views' }).click();
  await page.getByText('Lyon proche').click();
  await expect(page.locator('.maplibregl-canvas')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await camera())?.zoom, { timeout: 15_000 }).toBeCloseTo(12, 1);
  const back = (await camera())!;
  expect(back.lng).toBeCloseTo(lyon.lng, 2);
  expect(back.lat).toBeCloseTo(lyon.lat, 2);
  expect(back.pitch).toBeCloseTo(30, 0);
  expect(back.bearing).toBeCloseTo(20, 0);
});

/**
 * Tag icons on the map: an element with an icon is drawn as it, in a larger
 * shape, its name under it; the SVG export writes the icon in its colour.
 */
test('map display settings: elements drawn as their tag icon', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'no WebGL map in headless Firefox');
  test.setTimeout(120_000);
  const dossier = JSON.parse(dossierJson());
  Object.assign(dossier.elements[0].visual, { icon: 'User', iconColor: '#dc2626' });
  await openMap(page, JSON.stringify(dossier));
  await page.getByRole('button', { name: 'Views' }).click();

  const icons = page.locator('.map-marker-icon svg');
  await expect(icons).toHaveCount(0);
  await page.getByRole('switch', { name: 'Tag icons' }).click();
  await expect(icons).toHaveCount(1);
  await expect(icons).toHaveAttribute('stroke', '#dc2626');
  // Larger shape, name kept under it
  await expect(page.locator('.map-marker-shape').filter({ has: icons })).toHaveCSS('width', '28px');
  await expect(page.locator('.map-marker-label').filter({ hasText: 'Paris' })).toHaveCount(1);

  const svg = await exportSvg(page);
  expect(svg).toMatch(/<g transform="translate\([-\d.]+ [-\d.]+\)"><svg [^>]*stroke="#dc2626"/);
  expect(svg).toContain('>Paris<');
});
