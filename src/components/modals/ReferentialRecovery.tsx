import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RecoveryReport } from 'neuronedb';
import { discardRecoveredReferentialBase, keepRecoveredReferentialBase, recoverReferentialBase, setReferentialCounts } from '../../db/storageSelect';
import { IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../../db/importedData';
import { storageErrorText } from '../../utils/storageErrorText';
import { lakeKey } from '../../utils/dataLakeTarget';
import { dossierMassChanged } from '../../hooks/useDossierMass';
import { RecoveryReportLines } from '../common/RecoveryReportLines';
import { RecoveryProgressLine } from '../common/RecoveryProgressLine';

type Step =
  | { kind: 'idle' }
  | { kind: 'running'; progress?: { done: number; total: number } }
  | { kind: 'report'; report: RecoveryReport; knownLake: number | null }
  | { kind: 'failed'; message: string };

/**
 * Under the row of a shared DataLake whose base cannot be read (CORRUPT; S4 of docs/corrupt-recuperation-v1.md):
 * what is readable of it recovered into a new base, the report shown, then kept or not. It has no Y.Doc:
 * everything comes from the recovery. `onKept`: the list read again.
 */
export function ReferentialRecovery({ id, onKept }: { id: string; onKept: () => void }) {
  const { t } = useTranslation('pages');
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const failed = (err: unknown) =>
    setStep({ kind: 'failed', message: (err as { code?: unknown } | null)?.code === 'CORRUPT' ? t('dossier.recovery.nothing') : storageErrorText(err) });

  const start = async () => {
    setStep({ kind: 'running' });
    try {
      const { report, knownLake } = await recoverReferentialBase(id, (p) => setStep((s) => (s.kind === 'running' ? { kind: 'running', progress: p } : s)));
      setStep({ kind: 'report', report, knownLake });
    } catch (err) {
      failed(err);
    }
  };
  const decide = async (report: RecoveryReport, keep: boolean) => {
    setStep({ kind: 'running' });
    try {
      if (keep) {
        await keepRecoveredReferentialBase(id);
        await setReferentialCounts(id, { elements: report.collections[IMPORTED_ELEMENTS]?.recovered ?? 0, links: report.collections[IMPORTED_LINKS]?.recovered ?? 0 }, { touch: false });
        // Its views read it again, from the kept base
        dossierMassChanged(lakeKey('', { kind: 'referential', id }));
        onKept();
      } else {
        await discardRecoveredReferentialBase(id);
        setStep({ kind: 'idle' });
      }
    } catch (err) {
      failed(err);
    }
  };

  if (step.kind === 'running') return <RecoveryProgressLine progress={step.progress ?? null} testId="referential-recovery-running" small />;
  if (step.kind === 'report') {
    const { report } = step;
    return (
      <div className="flex flex-col items-start gap-1 text-xs" data-testid="referential-recovery-report">
        <RecoveryReportLines report={report} knownLake={step.knownLake} />
        <div className="flex gap-2 mt-1">
          <button onClick={() => void decide(report, true)} className="px-2 py-0.5 text-xs rounded bg-accent text-white" data-testid="referential-recovery-keep">
            {t('dossier.recovery.keep')}
          </button>
          <button onClick={() => void decide(report, false)} className="px-2 py-0.5 text-xs rounded border border-border-default" data-testid="referential-recovery-cancel">
            {t('dossier.recovery.cancel')}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-1 text-xs" data-testid="referential-corrupt">
      <span className="text-error">{step.kind === 'failed' ? step.message : t('dossier.recovery.lakeUnreadable')}</span>
      <button onClick={() => void start()} className="text-accent hover:underline" data-testid="referential-recovery-start">
        {t('dossier.recovery.start')}
      </button>
    </div>
  );
}
