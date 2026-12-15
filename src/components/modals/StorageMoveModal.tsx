import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { HardDriveUpload } from 'lucide-react';
import { Modal, Button } from '../common';
import { backupService } from '../../services/backupService';
import { exportDossierZip } from '../../services/dossierZipExport';
import { syncService } from '../../services/syncService';
import { downloadBlob } from '../../utils/download';
import { db } from '../../db/database';
import { dossiersInOldStorage, dossiersToResume, moveDossier, moveDossiers, moveLater, moveRoom, storageMoveState } from '../../db/storageSelect';
import { storageErrorText } from '../../utils/storageErrorText';
import { useDossierStore } from '../../stores';
import type { DossierId } from '../../types';
import { useStorageMove, refreshStorageMoveState as refreshState } from '../../stores/storageMoveStore';

/**
 * Set in this tab when a move failed: the move agreed is not resumed on its
 * own again before the next opening of ZN, so a dossier that cannot move does
 * not show its failure at each return to the home page.
 */
const MOVE_FAILED = 'zn:storage:moveFailed';

function sessionFlag(write?: true): boolean {
  try {
    if (write) sessionStorage.setItem(MOVE_FAILED, new Date().toISOString());
    return sessionStorage.getItem(MOVE_FAILED) !== null;
  } catch {
    return false;
  }
}

type Target = { kind: 'all'; count: number } | { kind: 'one'; id: DossierId; name: string; reopen: boolean };

type Step =
  | { kind: 'hidden' }
  | { kind: 'ask'; target: Target; note: string | null }
  | { kind: 'saving'; target: Target }
  | { kind: 'moving'; done: number; total: number }
  | { kind: 'done'; target: Target }
  | { kind: 'failed'; target: Target; message: string };

/**
 * The dossiers of an installation from before stay in the Dexie tables, new
 * ones too, until the user agrees (storageSelect): then they move to the new
 * storage, one NeuroneDB base each, after offering a backup. The move is one
 * way: an earlier version of ZN opens a moved dossier's graph, without its
 * saved queries or its DataLake. Asked once on the home page; "Later" is kept,
 * and the home page's button (StorageMoveButton) or a dossier's card asks
 * again. A move once agreed and interrupted resumes without asking again, and
 * one that failed is tried again at the next opening of ZN. One dossier moved
 * on its own does not agree for the others.
 */
export function StorageMoveModal() {
  const { t } = useTranslation(['modals', 'common']);
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>({ kind: 'hidden' });
  const request = useStorageMove((s) => s.request);
  // The storage the move asked about needs, and what is free (free null: the browser does not say)
  const [measured, setMeasured] = useState<{ key: string; needed: number; largest: number; free: number | null } | null>(null);
  const askedTarget = step.kind === 'ask' ? step.target : null;
  const roomKey = askedTarget === null ? null : askedTarget.kind === 'all' ? 'all' : askedTarget.id;
  // Only the measure of the move asked about now (an earlier one is ignored, not cleared)
  const room = measured !== null && measured.key === roomKey ? measured : null;
  useEffect(() => {
    if (roomKey === null) return;
    let cancelled = false;
    moveRoom(roomKey === 'all' ? undefined : [roomKey as DossierId]).then(
      (r) => { if (!cancelled) setMeasured({ key: roomKey, ...r }); },
      (err) => console.warn('[ZN] Storage needed for the move not measured', err),
    );
    return () => { cancelled = true; };
  }, [roomKey]);
  // Refused only when not even the biggest dossier fits: each one is checked again before its copy, and one
  // that does not fit stays in the former storage
  const noRoom = room !== null && room.free !== null && room.free < room.largest;
  const someStay = !noRoom && room !== null && room.free !== null && room.free < room.needed;
  const mib = (bytes: number, up: boolean) => (up ? Math.ceil(bytes / 2 ** 20) : Math.floor(bytes / 2 ** 20));
  // Read once: StrictMode's second run of the effects comes after the request was taken
  const askedAtMount = useRef(useStorageMove.getState().request !== null);

  const moveAll = useCallback(async () => {
    const target: Target = { kind: 'all', count: 0 };
    setStep({ kind: 'moving', done: 0, total: 0 });
    try {
      await moveDossiers((done, total) => setStep({ kind: 'moving', done, total }));
      setStep({ kind: 'done', target });
    } catch (err) {
      sessionFlag(true);
      setStep({ kind: 'failed', target, message: storageErrorText(err) });
    }
    await refreshState();
    void useDossierStore.getState().loadDossiers();
  }, []);

  const moveOne = async (target: Extract<Target, { kind: 'one' }>) => {
    setStep({ kind: 'moving', done: 0, total: 1 });
    try {
      // Just left: its last writes done and its storage released before the copy
      if (syncService.getDossierId() === target.id) await syncService.close();
      await moveDossier(target.id);
      setStep({ kind: 'done', target });
    } catch (err) {
      setStep({ kind: 'failed', target, message: storageErrorText(err) });
    }
    await refreshState();
    void useDossierStore.getState().loadDossiers();
  };

  useEffect(() => {
    let cancelled = false;
    // Asked for one dossier (from inside it): that question only
    const asked = askedAtMount.current;
    void (async () => {
      const state = await storageMoveState();
      useStorageMove.setState({ state });
      if (cancelled || asked) return;
      if (state === 'agreed') {
        // Resumed only on the user's recorded agreement: never a move (and an agreement recorded) unasked
        if ((await dossiersToResume()).length > 0 && !sessionFlag() && !cancelled) void moveAll();
      } else if (state === 'ask') {
        const count = (await dossiersInOldStorage()).length;
        if (count > 0 && !cancelled) setStep({ kind: 'ask', target: { kind: 'all', count }, note: null });
      }
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
    // Checked once, at the home page's first display
  }, [moveAll]);

  // Asked from the home page's button, a card, or a dossier. Taken once (the request cleared at once: its
  // own clearing must not cancel it), dropped only when the home page goes
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true; // again after StrictMode's trial unmount
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (request === null) return;
    useStorageMove.setState({ request: null });
    void (async () => {
      let target: Target;
      if (request.dossierId === null) target = { kind: 'all', count: (await dossiersInOldStorage()).length };
      else {
        const dossier = await db.dossiers.get(request.dossierId);
        if (dossier === undefined) return;
        target = { kind: 'one', id: dossier.id, name: dossier.name, reopen: request.reopen === true };
      }
      if (mounted.current) setStep({ kind: 'ask', target, note: null });
    })().catch(() => {});
  }, [request]);

  const backup = async (target: Target) => {
    setStep({ kind: 'saving', target });
    try {
      if (target.kind === 'all') {
        const blob = await backupService.exportAll();
        downloadBlob(blob, `zeroneurone_backup_${new Date().toISOString().slice(0, 10)}.zip`);
      } else {
        const dossier = await db.dossiers.get(target.id);
        if (dossier === undefined) throw new Error(target.name);
        await exportDossierZip(dossier);
      }
      setStep({ kind: 'ask', target, note: t('modals:storageMove.backupDone') });
    } catch (err) {
      setStep({ kind: 'ask', target, note: t('modals:storageMove.backupFailed', { message: err instanceof Error ? err.message : String(err) }) });
    }
  };

  if (step.kind === 'hidden') return null;
  const busy = step.kind === 'saving' || step.kind === 'moving';
  const close = () => {
    if (busy) return;
    // "Later" on the whole move is kept: not asked again on its own
    if (step.kind === 'ask' && step.target.kind === 'all') {
      moveLater();
      void refreshState();
    }
    setStep({ kind: 'hidden' });
  };
  const confirm = (target: Target) => (target.kind === 'all' ? void moveAll() : void moveOne(target));
  const reopen = step.kind === 'done' && step.target.kind === 'one' && step.target.reopen ? step.target.id : null;

  return (
    <Modal
      isOpen
      onClose={close}
      title={t('modals:storageMove.title')}
      width="md"
      footer={
        step.kind === 'ask' || step.kind === 'saving' ? (
          <>
            <Button variant="secondary" onClick={() => backup(step.target)} disabled={busy} data-testid="storage-move-backup">
              {step.kind === 'saving' ? t('modals:storageMove.saving') : t('modals:storageMove.backup')}
            </Button>
            <Button variant="secondary" onClick={close} disabled={busy} data-testid="storage-move-later">
              {t('modals:storageMove.later')}
            </Button>
            <Button variant="primary" onClick={() => confirm(step.target)} disabled={busy || noRoom} data-testid="storage-move-confirm">
              {t('modals:storageMove.move')}
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={close} disabled={busy} data-testid="storage-move-close">
              {t('common:actions.close')}
            </Button>
            {reopen !== null && (
              <Button
                variant="primary"
                onClick={() => {
                  setStep({ kind: 'hidden' });
                  navigate(`/dossier/${reopen}`);
                }}
                data-testid="storage-move-open"
              >
                {t('modals:storageMove.open')}
              </Button>
            )}
          </>
        )
      }
    >
      <div className="space-y-2 text-sm text-text-secondary" data-testid="storage-move">
        {(step.kind === 'ask' || step.kind === 'saving') && (
          <>
            <p>
              {step.target.kind === 'one'
                ? t('modals:storageMove.introOne', { name: step.target.name })
                : step.target.count === 0
                  ? t('modals:storageMove.introNone')
                  : t('modals:storageMove.intro', { count: step.target.count })}
            </p>
            <p className="text-text-primary">{t(step.target.kind === 'all' ? 'modals:storageMove.oneWay' : 'modals:storageMove.oneWayOne')}</p>
            <p>{t(step.target.kind === 'all' ? 'modals:storageMove.backupHint' : 'modals:storageMove.backupHintOne')}</p>
            {step.kind === 'ask' && step.note !== null ? <p className="text-xs text-text-tertiary">{step.note}</p> : null}
            {room !== null && room.free !== null && (
              <p className={`text-xs ${noRoom ? 'text-error' : 'text-text-tertiary'}`} data-testid="storage-move-room" data-no-room={noRoom ? 'true' : undefined}>
                {noRoom
                  ? t('common:errors.storageNoRoom', { needed: mib(room.largest, true), free: mib(room.free, false) })
                  : t('modals:storageMove.space', { needed: mib(room.needed, true), free: mib(room.free, false) })}
                {someStay ? <span className="block text-warning" data-testid="storage-move-some-stay">{t('modals:storageMove.someStay')}</span> : null}
              </p>
            )}
          </>
        )}
        {step.kind === 'moving' ? <p>{t('modals:storageMove.moving', { done: step.done, total: step.total })}</p> : null}
        {step.kind === 'done' ? (
          <p data-testid="storage-move-done">{t(step.target.kind === 'all' ? 'modals:storageMove.done' : 'modals:storageMove.doneOne')}</p>
        ) : null}
        {step.kind === 'failed' ? (
          <p className="text-error">
            {t(step.target.kind === 'all' ? 'modals:storageMove.failed' : 'modals:storageMove.failedOne', { message: step.message })}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

/**
 * On the home page while the user has not agreed: asks for the move again ("Later" kept). `footer`: in
 * the landing page's footer, as its neighbours.
 */
export function StorageMoveButton({ footer = false }: { footer?: boolean }) {
  const { t } = useTranslation('pages');
  const state = useStorageMove((s) => s.state);
  const ask = useStorageMove((s) => s.ask);
  if (state === null || state === 'agreed' || state === 'unavailable') return null;
  if (footer) {
    return (
      <button
        onClick={() => ask({ dossierId: null })}
        data-testid="storage-move-button"
        className="inline-flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
      >
        <HardDriveUpload size={14} />
        {t('home.storageMove')}
      </button>
    );
  }
  return (
    <Button variant="ghost" size="sm" onClick={() => ask({ dossierId: null })} title={t('home.storageMove')} aria-label={t('home.storageMove')} data-testid="storage-move-button">
      <HardDriveUpload size={16} />
    </Button>
  );
}
