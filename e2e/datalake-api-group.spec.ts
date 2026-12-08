import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * api.datalake contract 11, through the NeuroneDB the app serves (its worker): rows counted per value —
 * the links per element at one end, the most or the fewest first, of one type; the elements per value of a
 * field, those a query finds — in a referential the dossier's view shows without being attached to it.
 */
test('a plugin ranks the elements of a shown referential by their links, and groups its elements by a field', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Classement API');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  const out = await page.evaluate(async (dossierId) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const { useTabStore } = await import('/src/stores/tabStore.ts');
    const dl = pluginAPI.datalake;
    // Towns A (3 elected), B (2), C and D (1 each); one link of another type to D
    const of = ['A', 'A', 'A', 'B', 'B', 'C', 'D'];
    const ref = await s.createReferential('Elus');
    await s.withReferentialBase(ref, async (base) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await writeRows(base as never, {
        elements: [[
          ...['A', 'B', 'C', 'D'].map((t) => ({ id: `t${t}`, label: `Ville ${t}`, kind: 'Élu' })),
          ...of.map((t, i) => ({ id: `e${i}`, label: `Élu ${i}`, kind: 'Élu', properties: { sexe: i % 2 ? 'F' : 'M' } })),
        ] as never],
        links: [[...of.map((t, i) => ({ id: `l${i}`, fromId: `e${i}`, toId: `t${t}`, type: 'Élu' })), { id: 'x', fromId: 'e0', toId: 'tD', type: 'Voisin' }] as never],
      });
    });
    useTabStore.getState().setDataLake({ kind: 'referential', id: ref });
    const reads = dl.referential(dossierId, ref);
    return {
      most: await reads.linkEnds({ end: 'to', limit: 2 }),
      fewest: await reads.linkEnds({ end: 'to', type: 'Élu', order: 'asc', limit: 1 }),
      women: await reads.groupBy('sexe', { query: 'sexe = "F"' }),
      byTag: await reads.groupBy('tag', { order: 'asc' }),
      // The dossier's own DataLake, empty: nothing counted
      own: await dl.linkEnds(dossierId, { end: 'to' }),
    };
  }, dossierId);

  expect(out.most).toEqual({ status: 'done', groups: [{ id: 'tA', label: 'Ville A', count: 3 }, { id: 'tB', label: 'Ville B', count: 2 }], distinct: 4, total: 8, tied: 1, tiesMore: false });
  expect(out.fewest).toEqual({ status: 'done', groups: [{ id: 'tC', label: 'Ville C', count: 1 }], distinct: 4, total: 7, tied: 2, tiesMore: false });
  expect(out.women).toEqual({ status: 'done', groups: [{ value: 'F', count: 3 }], distinct: 1, total: 3, tied: 1, tiesMore: false });
  expect(out.byTag).toEqual({ status: 'done', groups: [{ value: 'Élu', count: 11 }], distinct: 1, total: 11, tied: 1, tiesMore: false });
  expect(out.own).toEqual({ status: 'done', groups: [], distinct: 0, total: 0, tied: 0, tiesMore: false });
});
