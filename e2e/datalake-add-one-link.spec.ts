import { test, expect } from './fixtures/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * One DataLake link added alone from the side panel: its two ends and a link
 * of its own (its date and fields), not the other links of the pair; it is
 * marked in the graph, the others can still be added; one undo takes it back.
 */
test('a DataLake link added alone to the graph', async ({ page }) => {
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
      const numbers = ['+33611000001', '+33622000002', '+33633000003'];
      await base.putMany(d.IMPORTED_ELEMENTS, numbers.map((n, i) => ({ id: n, label: n, position: { x: 5000 + i * 120, y: 5000 } })));
      const load = await base.bulkLoad(d.IMPORTED_LINKS, { edges: d.IMPORTED_EDGES });
      await load.add([
        { id: 'c1', fromId: numbers[0], toId: numbers[1], at: Date.UTC(2024, 0, 2), type: 'Appel', properties: { 'Durée': 42 } },
        { id: 'c2', fromId: numbers[0], toId: numbers[1], at: Date.UTC(2024, 0, 3), type: 'Appel', properties: { 'Durée': 7, fin: '2024-01-03T10:30:00.000Z' } },
        { id: 'c3', fromId: numbers[0], toId: numbers[1], at: Date.UTC(2024, 0, 4), type: 'Appel', properties: { 'Durée': 9 } },
        { id: 'c4', fromId: numbers[0], toId: numbers[2], at: Date.UTC(2024, 1, 1), type: 'Appel' },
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
      elements: s.elements.map((e) => e.properties.find((p) => p.key === 'DataLake')?.value).sort(),
      links: s.links.map((l) => ({
        from: origin(l.fromId), to: origin(l.toId), label: l.label,
        start: l.dateRange?.start ? new Date(l.dateRange.start).toISOString() : null,
        imported: l.properties.find((p) => p.key === 'DataLake')?.value,
        duree: l.properties.find((p) => p.key === 'Durée')?.value,
      })),
    };
  });

  await page.locator('button[title="DataLake"]').first().click();
  await page.getByTestId('imported-search').fill('3361');
  await page.getByTestId('imported-hit').click();
  const rows = page.getByTestId('imported-contact');
  await expect(rows.first()).toContainText('+33622000002');
  await rows.first().getByTestId('imported-contact-links-toggle').click();
  const call = (id: string) => rows.first().locator(`[data-testid="imported-contact-link"][data-link-id="${id}"]`);
  await expect(call('c2')).toBeVisible();
  // A date field reads in local time, as the call's own date, not as its ISO text
  await call('c2').getByTestId('imported-contact-link-toggle').click();
  await expect(call('c2').getByTestId('imported-contact-link-properties')).toContainText('fin');
  await expect(call('c2').getByTestId('imported-contact-link-properties')).not.toContainText('2024-01-03T10:30');

  // The second call alone: both numbers, one link with its date and fields
  await call('c2').getByTestId('imported-link-add').click();
  await expect(page.getByTestId('imported-note')).toBeVisible();
  await expect.poll(async () => (await graph()).links.length).toBe(1);
  const g = await graph();
  expect(g.elements).toEqual(['+33611000001', '+33622000002']);
  expect(g.links[0]).toMatchObject({ from: '+33611000001', to: '+33622000002', label: 'Appel', start: '2024-01-03T00:00:00.000Z', imported: 'c2', duree: 7 });
  // Marked there; the other calls can still be added
  await expect(call('c2').getByTestId('imported-link-in-graph')).toBeVisible();
  await expect(call('c2').getByTestId('imported-link-add')).toHaveCount(0);
  await expect(call('c1').getByTestId('imported-link-add')).toBeVisible();

  // One undo takes the numbers and the call back
  await page.locator('.react-flow__pane').click({ position: { x: 50, y: 50 } });
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await graph()).elements.length).toBe(0);
  expect((await graph()).links).toHaveLength(0);

  // A call added by a plugin as an event of an element, naming its DataLake link: marked there too
  await expect(call('c3').getByTestId('imported-link-add')).toBeVisible();
  await page.evaluate(async () => {
    const s = (await import('/src/stores/dossierStore.ts')).useDossierStore.getState();
    await s.createElement('+33622000002', { x: 0, y: 0 }, {
      events: [{ id: 'ev-c3', date: new Date(Date.UTC(2024, 0, 4)), label: 'Appel', properties: [{ key: 'DataLake', value: 'c3', type: 'text' }] }],
    } as never);
  });
  await expect(call('c3').getByTestId('imported-link-in-graph')).toBeVisible();
  await expect(call('c3').getByTestId('imported-link-add')).toHaveCount(0);
});
