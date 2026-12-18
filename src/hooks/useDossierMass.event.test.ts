// @vitest-environment jsdom
// dossier:dataLakeChanged: emitted for a dossier's DataLake when its rows change
// (dossierMassChanged) or are corrected in place (dossierMassEdited), marked
// 'undo' under undo/redo, never for a referential.
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { dossierMassChanged, dossierMassEdited } from './useDossierMass';
import { asUndo, onPluginEvent, type PluginEvent } from '../plugins/pluginEventBus';
import { lakeKey } from '../utils/dataLakeTarget';

function collect(run: () => void | Promise<void>): Promise<PluginEvent[]> {
  const events: PluginEvent[] = [];
  const off = onPluginEvent('dossier:dataLakeChanged', (e) => events.push(e));
  return Promise.resolve(run()).then(() => events, () => events).finally(off);
}

describe('dossier:dataLakeChanged', () => {
  it('rows changed, then corrected, for a dossier', async () => {
    const events = await collect(() => {
      dossierMassChanged('d1');
      dossierMassEdited('d1');
    });
    expect(events.map((e) => [e.dossierId, e.meta?.change, e.origin])).toEqual([['d1', 'rows', 'local'], ['d1', 'corrected', 'local']]);
  });

  it('nothing for a referential', async () => {
    const key = lakeKey('', { kind: 'referential', id: 'r1' });
    expect(await collect(() => {
      dossierMassChanged(key);
      dossierMassEdited(key);
    })).toEqual([]);
  });

  it('a correction undone or redone is marked undo', async () => {
    const events = await collect(() => asUndo(async () => dossierMassEdited('d1')));
    expect(events.map((e) => e.origin)).toEqual(['undo']);
  });
});
