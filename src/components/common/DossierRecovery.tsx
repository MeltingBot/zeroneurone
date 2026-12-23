import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RecoveryReport } from 'neuronedb';
import type { DossierId } from '../../types';
import { discardRecoveredBase, keepRecoveredBase, recoverDossierBase } from '../../db/storageSelect';
import { RecoveryReportLines } from './RecoveryReportLines';
import { RecoveryProgressLine } from './RecoveryProgressLine';
import { storageErrorText } from '../../utils/storageErrorText';
import { rewriteMirrorAtNextOpening } from '../../stores/dossierStore';
import { toast } from '../../stores/toastStore';
import { forgetLakeCorrupt } from '../../hooks/useLakeCorrupt';
import { dossierMassChanged } from '../../hooks/useDossierMass';
import { canRebuildFromYDoc, rebuildFromYDoc } from '../../services/dossierRebuild';

/** The graph's tables: what is lost there comes back from the Y.Doc. */
const GRAPH = new Set(['elements', 'links']);

type Step =
  | { kind: 'idle' }
  | { kind: 'running'; progress?: { done: number; total: number } }
  | { kind: 'report'; report: RecoveryReport; knownLake: number | null }
  | { kind: 'deciding' }
  | { kind: 'failed'; message: string };

/**
 * On the screen of a dossier whose base cannot be read (CORRUPT): what is still readable of it
 * recovered into a new base (its DataLake and saved queries above all, which exist nowhere else), the
 * report shown, then the analyst keeps the result or not. docs/corrupt-recuperation-v1.md §7.
 * `after`: asked from the open dossier (its DataLake refused a read): started once the dossier is closed,
 * and `onBack` opens it again when the recovery is given up or fails (it opens: it is not unreadable).
 */
export function DossierRecovery({ dossierId, onKept, after = null, onBack }: { dossierId: DossierId; onKept: () => void; after?: Promise<void> | null; onBack?: () => void }) {
  const { t } = useTranslation('pages');
  const [step, setStep] = useState<Step>(after ? { kind: 'running' } : { kind: 'idle' });
  const started = useRef(false);
  // An empty base offered only when the Y.Doc holds the graph to write into it
  const [canRebuild, setCanRebuild] = useState(false);
  useEffect(() => {
    let live = true;
    canRebuildFromYDoc(dossierId).then((ok) => live && setCanRebuild(ok), () => live && setCanRebuild(false));
    return () => {
      live = false;
    };
  }, [dossierId]);

  const start = async () => {
    setStep({ kind: 'running' });
    try {
      const { report, knownLake } = await recoverDossierBase(dossierId, (p) => setStep((s) => (s.kind === 'running' ? { kind: 'running', progress: p } : s)));
      setStep({ kind: 'report', report, knownLake });
    } catch (err) {
      failed(err);
    }
  };
  const failed = (err: unknown) => {
    // The base refused again as damaged (its manifest lost): nothing came back, the screen says why
    const message = (err as { code?: unknown } | null)?.code === 'CORRUPT' ? t('dossier.recovery.nothing') : storageErrorText(err);
    if (onBack) {
      toast.error(message, 8000);
      onBack();
    } else {
      setStep({ kind: 'failed', message });
    }
  };
  useEffect(() => {
    if (after === null || started.current) return;
    started.current = true;
    void after.then(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the promise it was given
  }, [after]);
  const decide = async (keep: boolean) => {
    setStep({ kind: 'deciding' });
    try {
      if (keep) {
        await keepRecoveredBase(dossierId);
        forgetLakeCorrupt(dossierId);
        // Its size, its queries' state read again from the kept base
        dossierMassChanged(dossierId);
        // Older versions of the graph's rows may be back: rewritten from the Y.Doc at the opening
        rewriteMirrorAtNextOpening(dossierId);
        onKept();
      } else {
        await discardRecoveredBase(dossierId);
        forgetLakeCorrupt(dossierId);
        if (onBack) onBack();
        else setStep({ kind: 'idle' });
      }
    } catch (err) {
      failed(err);
    }
  };

  // Started again on an empty base, its graph from its Y.Doc (S6): what the recovery read set aside
  const rebuild = async () => {
    setStep({ kind: 'deciding' });
    try {
      await rebuildFromYDoc(dossierId);
      forgetLakeCorrupt(dossierId);
      dossierMassChanged(dossierId);
      onKept();
    } catch (err) {
      failed(err);
    }
  };
  const emptyOffer = canRebuild ? (
    <div className="flex flex-col items-center gap-1 mt-1">
      <button onClick={() => void rebuild()} className="text-sm text-accent hover:underline" data-testid="recovery-empty">
        {t('dossier.recovery.empty')}
      </button>
      <span className="text-xs text-text-secondary">{t('dossier.recovery.emptyLoses')}</span>
    </div>
  ) : null;

  if (step.kind === 'running') return <RecoveryProgressLine progress={step.progress ?? null} testId="recovery-running" />;
  if (step.kind === 'deciding') {
    return <span className="text-sm text-text-secondary" data-testid="recovery-running">{t('dossier.recovery.running')}</span>;
  }
  if (step.kind === 'report') {
    const { report, knownLake } = step;
    return (
      <div className="flex flex-col items-center gap-2 text-sm" data-testid="recovery-report">
        {/* Every table but the graph's (rewritten from the Y.Doc at the opening) counted */}
        <RecoveryReportLines report={report} knownLake={knownLake} skip={GRAPH} queries />
        <div className="flex gap-2 mt-1">
          <button onClick={() => void decide(true)} className="px-3 py-1 text-sm rounded bg-accent text-white" data-testid="recovery-keep">
            {t('dossier.recovery.keep')}
          </button>
          <button onClick={() => void decide(false)} className="px-3 py-1 text-sm rounded border border-border-default" data-testid="recovery-cancel">
            {t('dossier.recovery.cancel')}
          </button>
        </div>
        {emptyOffer}
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-2">
      {step.kind === 'failed' && <span className="text-sm text-error">{step.message}</span>}
      <button onClick={() => void start()} className="text-sm text-accent hover:underline" data-testid="recovery-start">
        {t('dossier.recovery.start')}
      </button>
      {step.kind === 'failed' && emptyOffer}
    </div>
  );
}
