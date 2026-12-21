import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Report, DossierId, ReportSectionId } from '../types';

type Patch = { id: string; changes: Partial<Report> };

// A report store whose writes wait until the test lets them through
const db = vi.hoisted(() => ({
  rows: new Map<string, Record<string, unknown>>(),
  writes: [] as Array<{ patches: Patch[]; release: () => void; fail: (e: unknown) => void }>,
  hold: true,
}));

vi.mock('../db/storage', () => ({
  storage: () => ({
    dossier: () => ({
      reports: {
        patch: (patches: Patch[]) =>
          new Promise<void>((resolve, reject) => {
            const apply = () => {
              for (const { id, changes } of patches) db.rows.set(id, { ...db.rows.get(id), ...changes });
              resolve();
            };
            if (!db.hold) return apply();
            db.writes.push({ patches, release: apply, fail: reject });
          }),
        all: async () => [...db.rows.values()],
        get: async (id: string) => db.rows.get(id) ?? null,
        insert: async (list: Report[]) => { for (const r of list) db.rows.set(r.id, { ...r }); },
        delete: async (ids: string[]) => { for (const id of ids) db.rows.delete(id); },
      },
    }),
  }),
}));
const sync = vi.hoisted(() => ({ ydoc: null as unknown }));
vi.mock('../services/syncService', () => ({ syncService: { getYDocFor: () => sync.ydoc, getYDoc: () => sync.ydoc } }));
vi.mock('../utils/dossierLock', () => ({ assertDossierWritable: () => {} }));
vi.mock('../plugins/pluginEventBus', () => ({ emit: () => {} }));
const persistFailure = vi.hoisted(() => vi.fn());
vi.mock('../utils/persistError', () => ({ onPersistFailure: persistFailure }));

import { useReportStore } from './reportStore';
import { reportRepository } from '../db/repositories/reportRepository';
import * as Y from 'yjs';
import { getYMaps } from '../types/yjs';
import { reportToYMap, yMapToReport } from '../services/yjs/reportMapper';

const DOSSIER = 'd1' as DossierId;

function report(): Report {
  return {
    id: 'r1', dossierId: DOSSIER, title: 'Rapport',
    sections: ['a', 'b'].map((id, order) => ({
      id: id as ReportSectionId, title: id, order, content: '', elementIds: [], graphSnapshot: null,
    })),
    createdAt: new Date(0), updatedAt: new Date(0),
  };
}

/** Let every held write through, those queued meanwhile included. */
async function releaseAll(): Promise<void> {
  db.hold = false;
  while (db.writes.length > 0) db.writes.shift()!.release();
  await reportRepository.settled();
}

beforeEach(async () => {
  await releaseAll();
  db.rows.clear();
  db.rows.set('r1', { ...report() });
  db.hold = true;
  persistFailure.mockClear();
  sync.ydoc = null;
  useReportStore.setState({ currentReport: report(), activeSectionId: null });
});

describe('reportStore sections', () => {
  it('shows a removed section at once, before the database write is done', async () => {
    await useReportStore.getState().removeSection('a' as ReportSectionId);
    expect(useReportStore.getState().currentReport?.sections.map((s) => s.id)).toEqual(['b']);
    expect(db.writes).toHaveLength(1);
    await releaseAll();
    expect((db.rows.get('r1')?.sections as Report['sections']).map((s) => s.id)).toEqual(['b']);
  });

  it('adds a section at once and returns it', async () => {
    const section = await useReportStore.getState().addSection('Nouvelle');
    const state = useReportStore.getState();
    expect(section?.order).toBe(2);
    expect(state.currentReport?.sections.at(-1)?.id).toBe(section?.id);
    expect(state.activeSectionId).toBe(section?.id);
  });

  it('keeps every change made while a write waits, in two writes at most', async () => {
    const store = useReportStore.getState();
    const added = await store.addSection('c');
    await useReportStore.getState().removeSection('a' as ReportSectionId);
    await useReportStore.getState().updateSection('b' as ReportSectionId, { content: 'texte' });
    await useReportStore.getState().updateReportTitle('Titre');
    expect(db.writes).toHaveLength(1);
    // The first write lets the merged one start
    db.writes.shift()!.release();
    await vi.waitFor(() => expect(db.writes).toHaveLength(1));
    await releaseAll();

    const state = useReportStore.getState().currentReport!;
    const row = db.rows.get('r1')!;
    expect(row.title).toBe('Titre');
    expect(row.sections).toEqual(state.sections);
    expect(state.sections.map((s) => s.id)).toEqual(['b', added!.id]);
    expect(state.sections[0].content).toBe('texte');
  });

  it('restores a removed section at its place (undo)', async () => {
    const removed = useReportStore.getState().currentReport!.sections[0];
    await useReportStore.getState().removeSection(removed.id);
    await useReportStore.getState().restoreSection(removed);
    expect(useReportStore.getState().currentReport?.sections.map((s) => s.id)).toEqual(['a', 'b']);
    await releaseAll();
    expect((db.rows.get('r1')?.sections as Report['sections']).map((s) => s.id)).toEqual(['a', 'b']);
  });

  it('puts a restored section back at its place in the Y.Doc too', async () => {
    const ydoc = new Y.Doc();
    const { reports } = getYMaps(ydoc);
    ydoc.transact(() => reports.set('r1', reportToYMap(report())));
    sync.ydoc = ydoc;
    const removed = useReportStore.getState().currentReport!.sections[0];
    await useReportStore.getState().removeSection(removed.id);
    await useReportStore.getState().restoreSection(removed);
    const fromYDoc = yMapToReport(reports.get('r1') as Y.Map<unknown>, ydoc);
    expect(fromYDoc.sections.map((s) => [s.id, s.order])).toEqual([['a', 0], ['b', 1]]);
  });

  it('reports a failed write without an unhandled rejection', async () => {
    await useReportStore.getState().removeSection('a' as ReportSectionId);
    db.writes.shift()!.fail(new Error('disk'));
    await reportRepository.settled();
    expect(persistFailure).toHaveBeenCalledWith(expect.any(Error), 'report.removeSection');
    expect(useReportStore.getState().currentReport?.sections.map((s) => s.id)).toEqual(['b']);
  });
});

describe('reportStore report deletion', () => {
  function withYDoc() {
    const ydoc = new Y.Doc();
    const { reports } = getYMaps(ydoc);
    ydoc.transact(() => reports.set('r1', reportToYMap(report())));
    sync.ydoc = ydoc;
    return { ydoc, reports };
  }

  it('deletes the report from the database and the Y.Doc, after the writes asked', async () => {
    const { reports } = withYDoc();
    useReportStore.setState({ activeSectionId: 'a' as ReportSectionId });
    await useReportStore.getState().updateReportTitle('Titre');
    const deleting = useReportStore.getState().deleteReport();
    await releaseAll();
    await deleting;
    expect(db.rows.has('r1')).toBe(false);
    expect(reports.has('r1')).toBe(false);
    expect(useReportStore.getState().currentReport).toBeNull();
    expect(useReportStore.getState().activeSectionId).toBeNull();
  });

  it('keeps the report when its deletion fails', async () => {
    const { reports } = withYDoc();
    const spy = vi.spyOn(reportRepository, 'delete').mockRejectedValueOnce(new Error('disk'));
    await expect(useReportStore.getState().deleteReport()).rejects.toThrow('disk');
    expect(useReportStore.getState().currentReport?.id).toBe('r1');
    expect(reports.has('r1')).toBe(true);
    spy.mockRestore();
  });

  it('clears a report deleted by someone else, with its local copy', async () => {
    const { ydoc, reports } = withYDoc();
    const stop = useReportStore.getState()._setupObserver()!;
    // A change from another participant (not local)
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(ydoc));
    remote.on('update', (u: Uint8Array) => Y.applyUpdate(ydoc, u, 'remote'));
    getYMaps(remote).reports.delete('r1');
    expect(reports.has('r1')).toBe(false);
    expect(useReportStore.getState().currentReport).toBeNull();
    await releaseAll();
    await vi.waitFor(() => expect(db.rows.has('r1')).toBe(false));
    stop();
  });

  it('keeps the report when someone else only edits it', async () => {
    const { ydoc } = withYDoc();
    const stop = useReportStore.getState()._setupObserver()!;
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(ydoc));
    remote.on('update', (u: Uint8Array) => Y.applyUpdate(ydoc, u, 'remote'));
    (getYMaps(remote).reports.get('r1') as Y.Map<unknown>).set('title', 'Autre');
    await vi.waitFor(() => expect(useReportStore.getState().currentReport?.title).toBe('Autre'));
    expect(db.rows.has('r1')).toBe(true);
    stop();
  });
});

describe('reportRepository write queue', () => {
  it('reads a report after the writes asked before', async () => {
    void reportRepository.update(DOSSIER, 'r1', { title: 'Écrit' });
    const read = reportRepository.getByDossier(DOSSIER);
    await releaseAll();
    expect((await read)?.title).toBe('Écrit');
  });

  it('goes on with the next writes after a failure', async () => {
    const first = reportRepository.update(DOSSIER, 'r1', { title: 'perdu' });
    db.writes.shift()!.fail(new Error('disk'));
    await expect(first).rejects.toThrow('disk');
    const second = reportRepository.update(DOSSIER, 'r1', { title: 'gardé' });
    await releaseAll();
    await expect(second).resolves.toBeUndefined();
    expect(db.rows.get('r1')?.title).toBe('gardé');
  });
});
