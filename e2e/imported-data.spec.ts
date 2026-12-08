import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * Palier 2, step (c): a dossier's imported mass worked on by hand, from the
 * side panel. A small mass is written straight into the dossier's base (as an
 * import would), then: the tab appears, a number is found by its first
 * digits, its correspondents are listed with their number of calls, the
 * number and one correspondent are added to the working graph (labelled,
 * dated, keeping their origin), and one undo removes them.
 */

test('imported data: search, correspondents, added to the graph, undone at once', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Appels');
  const dossierUrl = page.url();
  const dossierId = dossierUrl.split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';
  await page.evaluate(async (dossierId) => {
    const [{ withDossierBase }, d] = await Promise.all([import('/src/db/storageSelect.ts'), import('/src/db/importedData.ts')]);
    await withDossierBase(dossierId as never, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await base.ensurePointIndex(d.IMPORTED_ELEMENTS, d.CANVAS_INDEX, { x: 'position.x', y: 'position.y' });
      await base.ensureTextIndex(d.IMPORTED_ELEMENTS, d.IMPORTED_TEXT, ['label']);
      const numbers = ['+33611000001', '+33622000002', '+33633000003', '+44700000004'];
      await base.putMany(d.IMPORTED_ELEMENTS, numbers.map((n, i) => ({ id: n, label: n, position: { x: 5000 + i * 120, y: 5000 } })));
      const load = await base.bulkLoad(d.IMPORTED_LINKS, { edges: d.IMPORTED_EDGES });
      await load.add([
        { id: 'c1', fromId: numbers[0], toId: numbers[1], at: Date.UTC(2024, 0, 3), type: 'Appel', properties: { 'Durée': 42 } },
        { id: 'c2', fromId: numbers[1], toId: numbers[0], at: Date.UTC(2024, 0, 1) },
        { id: 'c3', fromId: numbers[0], toId: numbers[1], at: Date.UTC(2024, 0, 2) },
        { id: 'c4', fromId: numbers[0], toId: numbers[2], at: Date.UTC(2024, 1, 1) },
        { id: 'c5', fromId: numbers[1], toId: numbers[2], at: Date.UTC(2024, 1, 2) },
      ]);
      await load.commit();
    });
  }, dossierId);
  await page.goto('/');
  await page.goto(dossierUrl);

  const graph = () => page.evaluate(async () => {
    const s = (await import('/src/stores/dossierStore.ts')).useDossierStore.getState();
    const origin = (id: string) => s.elements.find((e) => e.id === id)?.properties.find((p) => p.key === 'DataLake')?.value;
    return {
      elements: s.elements.map((e) => ({ label: e.label, origin: e.properties.find((p) => p.key === 'DataLake')?.value })),
      links: s.links.map((l) => ({
        from: origin(l.fromId), to: origin(l.toId), direction: l.direction, label: l.label,
        start: l.dateRange?.start ? new Date(l.dateRange.start).toISOString() : null,
        imported: l.properties.find((p) => p.key === 'DataLake')?.value,
        duree: l.properties.find((p) => p.key === 'Durée')?.value,
      })),
    };
  });

  // The tab, only because the dossier has imported data
  await page.locator('button[title="DataLake"]').first().click();
  await page.getByTestId('imported-search').fill('3361');
  await expect(page.getByTestId('imported-hit')).toHaveCount(1);
  await page.getByTestId('imported-hit').click();
  const rows = page.getByTestId('imported-contact');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('+33622000002');
  await expect(rows.first()).toContainText(/3/);

  // Its links with a correspondent, unfolded: direction, type, date, fields
  await rows.first().getByTestId('imported-contact-links-toggle').click();
  const linkRows = rows.first().getByTestId('imported-contact-link');
  await expect(linkRows).toHaveCount(3);
  await expect(linkRows.last()).toContainText('+33611000001 → +33622000002 · Appel');
  // Its properties folded under it, one key per line
  await expect(linkRows.last().getByTestId('imported-contact-link-properties')).toHaveCount(0);
  await linkRows.last().getByTestId('imported-contact-link-toggle').click();
  await expect(linkRows.last().getByTestId('imported-contact-link-properties')).toContainText('Durée');
  await expect(linkRows.last().getByTestId('imported-contact-link-properties')).toContainText('42');
  await expect(linkRows.first()).toContainText('+33622000002 → +33611000001');
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/imported-links-unfolded.png` });
  await rows.first().getByTestId('imported-contact-links-toggle').click();
  await expect(linkRows).toHaveCount(0);

  // Elements linked to much the same elements: +33622 and +33633 share +33611 and each other
  await page.getByTestId('imported-near-toggle').click();
  await expect(page.getByTestId('imported-near-item')).toHaveCount(2);
  await expect(page.getByTestId('imported-near')).toContainText('+33633000003');
  await page.getByTestId('imported-near-toggle').click();
  await expect(page.getByTestId('imported-near')).toHaveCount(0);

  // The number and its first correspondent, added
  await rows.first().locator('input[type="checkbox"]').check();
  await page.getByTestId('imported-add').click();
  await expect(page.getByTestId('imported-note')).toBeVisible();
  await expect.poll(async () => (await graph()).elements.length).toBe(2);
  if (process.env.ZN_SHOTS) {
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${process.env.ZN_SHOTS}/imported-panel.png` });
  }
  const g = await graph();
  expect(g.elements.map((e) => e.origin).sort()).toEqual(['+33611000001', '+33622000002']);
  // One link per direction and type, from the caller; alone in its group, a call keeps its type, date and fields
  const [n1, n2] = ['+33611000001', '+33622000002'];
  const byId = Object.fromEntries(g.links.map((l) => [l.imported, l]));
  expect(Object.keys(byId).sort()).toEqual([`${n1} → ${n2} · `, `${n1} → ${n2} · Appel`, `${n2} → ${n1} · `]);
  expect(byId[`${n1} → ${n2} · Appel`]).toMatchObject({ from: n1, to: n2, direction: 'forward', label: 'Appel', start: '2024-01-03T00:00:00.000Z', duree: 42 });
  expect(byId[`${n2} → ${n1} · `]).toMatchObject({ from: n2, to: n1, start: '2024-01-01T00:00:00.000Z' });
  await expect(rows.first()).toContainText(/in the graph|dans le graphe/);
  // The element opened is in the graph now: said, nothing to add unless correspondents are checked
  await expect(page.getByTestId('imported-add')).toBeDisabled();
  await expect(page.getByTestId('imported-add')).toHaveAttribute('title', /in the graph|dans le graphe/);

  // From the graph: its menu locates it in the DataLake (the DataLake's view, its element opened)
  await page.locator('.react-flow__node', { hasText: '+33622000002' }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Locate in the DataLake|Localiser dans le DataLake/ }).click();
  await expect(page.locator('[data-datalake]')).toHaveCount(1);
  await expect(page.getByTestId('imported-panel')).toContainText('+33622000002');
  await expect(page.getByTestId('canvas-mass-layer')).toHaveAttribute('data-mass-current', '+33622000002');
  // Opened from the element shown before: the path goes on, back leads to it, the trail to the search
  await expect(page.getByTestId('imported-trail')).toContainText('+33611000001');
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/imported-trail.png` });
  await expect(page.getByTestId('imported-back')).toHaveAttribute('aria-label', /\+33611000001/);
  await page.getByTestId('imported-trail').getByRole('button', { name: /^(Recherche|Search)$/ }).click();
  await page.getByTestId('imported-search').fill('3361');
  await page.getByTestId('imported-hit').click();

  // Outgoing and incoming over time; a period restricts the list
  await expect(page.getByTestId('imported-outgoing')).toContainText('3');
  await expect(page.getByTestId('imported-incoming')).toContainText('1');
  if (process.env.ZN_SHOTS) await page.screenshot({ path: `${process.env.ZN_SHOTS}/imported-generic.png` });
  await page.getByTestId('imported-from').fill('2024-01-15');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('+33633000003');
  await page.getByTestId('imported-from').fill('');

  // A link renamed by the analyst, then added again: nothing doubled, the name kept, no undo step more
  const before = await page.evaluate(async () => {
    const s = (await import('/src/stores/dossierStore.ts')).useDossierStore.getState();
    const l = s.links.find((x) => x.label === 'Appel')!;
    await s.updateLink(l.id, { label: 'Appel renommé' });
    return (await import('/src/stores/historyStore.ts')).useHistoryStore.getState().past.length;
  });
  await rows.first().locator('input[type="checkbox"]').check();
  await page.getByTestId('imported-add').click();
  await page.waitForTimeout(300);
  expect((await graph()).elements).toHaveLength(2);
  expect((await graph()).links.map((l) => l.label)).toContain('Appel renommé');
  expect((await graph()).links).toHaveLength(3);
  expect(await page.evaluate(async () => (await import('/src/stores/historyStore.ts')).useHistoryStore.getState().past.length)).toBe(before);

  // One undo removes both and their links
  await page.locator('.react-flow__pane').click({ position: { x: 50, y: 50 } });
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await graph()).elements.length).toBe(0);
  expect((await graph()).links).toHaveLength(0);

  // From the list of results: the elements checked and every link among them, one undo step
  await page.goto(dossierUrl);
  await page.locator('button[title="DataLake"]').first().click();
  await page.getByTestId('imported-search').fill('336');
  await expect(page.getByTestId('imported-hit')).toHaveCount(3);
  await page.getByTestId('imported-hits-all').check();
  await page.getByTestId('imported-hits-add').click();
  await expect(page.getByTestId('imported-hits-note')).toContainText(/5/);
  await expect.poll(async () => (await graph()).elements.length).toBe(3);
  const listed = await graph();
  expect(listed.links).toHaveLength(5);
  expect(listed.links.find((l) => l.imported?.endsWith('· Appel'))).toMatchObject({ label: 'Appel', duree: 42 });
  await page.locator('.react-flow__pane').click({ position: { x: 50, y: 50 } });
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await graph()).elements.length).toBe(0);
  expect((await graph()).links).toHaveLength(0);
});
