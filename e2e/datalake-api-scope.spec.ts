import { test, expect } from '@playwright/test';
import { setupCleanEnvironment, createTestDossier } from './fixtures/test-utils';

/**
 * api.datalake contract 8: the rows a plugin works on in the DataLake shown (scope) — those picked, else
 * those put forward, else all of a small DataLake — read in a referential shown, attached or not; the links
 * among a set of elements (linksAmong); a call when the scope changes (onScopeChange).
 */
test('a plugin reads the scope of the DataLake shown and the links among its rows', async ({ page }) => {
  await setupCleanEnvironment(page);
  await createTestDossier(page, 'Portée API');
  const dossierId = page.url().split('/dossier/')[1]?.split(/[?#/]/)[0] ?? '';

  const out = await page.evaluate(async (dossierId) => {
    const s = await import('/src/db/storageSelect.ts');
    const d = await import('/src/db/importedData.ts');
    const { writeRows } = await import('/src/services/dataLakeWrite.ts');
    const { recordCopies } = await import('/src/services/referentialCopies.ts');
    const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const { useTabStore } = await import('/src/stores/tabStore.ts');
    const { useDataLakePick } = await import('/src/services/dataLakePick.ts');
    const { lakeKey } = await import('/src/utils/dataLakeTarget.ts');
    const dl = pluginAPI.datalake;
    const fill = async (base: Parameters<Parameters<typeof s.withReferentialBase>[1]>[0]) => {
      await base.ensureCollection(d.IMPORTED_ELEMENTS);
      await writeRows(base as never, {
        elements: [[{ id: '1', label: 'Un' }, { id: '2', label: 'Deux' }, { id: '3', label: 'Trois' }] as never],
        links: [[
          { id: 'l1', fromId: '1', toId: '2', at: Date.UTC(2024, 2, 1), type: 'appel' },
          { id: 'l2', fromId: '2', toId: '3', at: Date.UTC(2024, 2, 2), type: 'appel' },
        ] as never],
      });
    };
    const ref = await s.createReferential('Opérateurs');
    await s.withReferentialBase(ref, fill);
    await s.withDossierBase(dossierId as never, fill);
    // The views told, as a write through the API does (a DataLake without rows is left)
    const { dossierMassChanged } = await import('/src/hooks/useDossierMass.ts');
    dossierMassChanged(dossierId);
    await new Promise((r) => setTimeout(r, 200));

    const calls: number[] = [];
    const stop = dl.onScopeChange(dossierId, () => calls.push(1));
    const noLake = await dl.scope(dossierId, { limit: 100 });
    useTabStore.getState().setDataLake({ kind: 'dossier' });
    const all = await dl.scope(dossierId, { limit: 100 });
    const tooMany = await dl.scope(dossierId, { limit: 2 });
    useDataLakePick.getState().addMany(dossierId, [{ id: '3', label: 'Trois' }, { id: '2', label: 'Deux' }]);
    const picked = await dl.scope(dossierId, { limit: 100 });
    const among = await dl.linksAmong(dossierId, picked?.ids ?? [], { limit: 10 });
    const amongCut = await dl.linksAmong(dossierId, ['1', '2', '3'], { limit: 1 });
    // A referential shown, not attached: its rows (the view the analyst opened); attached as well
    useTabStore.getState().setDataLake({ kind: 'referential', id: ref });
    const shown = await dl.scope(dossierId, { limit: 100 });
    await recordCopies(dossierId as never, ref, ['1']);
    const refScope = await dl.scope(dossierId, { limit: 100 });
    const refLinks = await dl.referential(dossierId, ref).linksAmong(['1', '2'], { limit: 10 });
    await new Promise((r) => setTimeout(r, 0));
    stop();
    return {
      noLake, all, tooMany, picked, shown, refScope,
      among: among.links.map((l) => l.id), amongCut: { n: amongCut.links.length, truncated: amongCut.truncated },
      refLinks: refLinks.links.map((l) => l.id),
      pickKey: lakeKey(dossierId, { kind: 'dossier' }) === dossierId,
      calls: calls.length,
    };
  }, dossierId);

  expect(out.noLake).toBeNull();
  expect(out.all).toEqual({ referential: null, source: 'all', ids: ['1', '2', '3'], total: 3 });
  expect(out.tooMany).toEqual({ referential: null, source: 'none', ids: [], total: 3 });
  expect(out.picked).toEqual({ referential: null, source: 'picked', ids: ['3', '2'], total: 2 });
  expect(out.among).toEqual(['l2']);
  expect(out.amongCut).toEqual({ n: 1, truncated: true });
  expect(out.shown).toEqual({ referential: expect.any(String), source: 'all', ids: ['1', '2', '3'], total: 3 });
  expect(out.refScope).toEqual({ referential: expect.any(String), source: 'all', ids: ['1', '2', '3'], total: 3 });
  expect(out.refLinks).toEqual(['l1']);
  expect(out.pickKey).toBe(true);
  expect(out.calls).toBeGreaterThan(0);
});
