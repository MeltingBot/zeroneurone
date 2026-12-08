import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '../common/Modal';
import { storageDb } from '../../db/storageDatabase';
import { dossierRepository } from '../../db/repositories/dossierRepository';
import type { CopyDrift, DriftReport } from '../../services/referentialAlign';

/**
 * The copies of the dossier that differ from their referential's row (docs/datalake-commun-v1.md §7):
 * for each, its fields, the copy's value then the row's, and the dossier a correction came from; the
 * copies whose row is gone, counted. Those ticked (none at first) realigned on their rows, or ignored.
 */

const BUTTON = 'px-3 py-1.5 text-sm font-medium rounded border border-border-default text-text-primary bg-bg-primary hover:bg-bg-secondary disabled:opacity-40';

export function ReferentialAlignModal({ isOpen, report, onRealign, onIgnore, onClose }: {
  isOpen: boolean;
  report: DriftReport;
  onRealign: (drifts: CopyDrift[]) => Promise<void>;
  onIgnore: (drifts: CopyDrift[]) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation('modals');
  // None ticked at first: a copy changed by hand in the graph is listed too, and realigning it overwrites it
  const [ticked, setTicked] = useState<ReadonlySet<CopyDrift>>(new Set());
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState<Map<string, string>>(new Map());

  // Names of the referentials and of the dossiers corrections came from
  useEffect(() => {
    if (!isOpen) return;
    let live = true;
    const refs = [...new Set(report.drifts.map((d) => d.referentialId))];
    const dossiers = [...new Set(report.drifts.flatMap((d) => d.fields.flatMap((f) => (f.dossierId ? [f.dossierId] : []))))];
    Promise.all([
      storageDb.referentials.bulkGet(refs),
      Promise.all(dossiers.map((id) => dossierRepository.getById(id).catch(() => undefined))),
    ])
      .then(([r, d]) => {
        if (!live) return;
        const out = new Map<string, string>();
        refs.forEach((id, i) => out.set(`r:${id}`, r[i]?.name ?? id));
        dossiers.forEach((id, i) => out.set(`d:${id}`, d[i]?.name ?? id));
        setNames(out);
      })
      .catch((err) => console.warn('[ZN] Names not read', err));
    return () => {
      live = false;
    };
  }, [isOpen, report]);

  const chosen = useMemo(() => report.drifts.filter((d) => ticked.has(d)), [report, ticked]);
  const all = report.drifts.length > 0 && chosen.length === report.drifts.length;

  const fieldName = (field: string) =>
    field.startsWith('properties.') ? field.slice('properties.'.length) : t(`referentialAlign.field.${field}`);
  const shown = (v: string) => (v === '' ? t('referentialAlign.none') : v);

  const run = async (fn: (d: CopyDrift[]) => Promise<void>) => {
    setBusy(true);
    try {
      await fn(chosen);
    } catch (err) {
      // A dossier read-only, a referential no longer readable: the list stays as it is
      console.warn('[ZN] Referential copies not realigned', err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={busy ? () => {} : onClose}
      title={t('referentialAlign.title')}
      width="lg"
      fixedHeight
      footer={
        <div className="flex justify-end gap-2">
          <button onClick={() => run(onIgnore)} disabled={busy || chosen.length === 0} className={BUTTON} data-testid="referential-align-ignore">
            {t('referentialAlign.ignore')}
          </button>
          <button
            onClick={() => run(onRealign)}
            disabled={busy || chosen.length === 0}
            className="px-3 py-1.5 text-sm font-medium rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-40"
            data-testid="referential-align-go"
          >
            {t('referentialAlign.realign')}
          </button>
        </div>
      }
    >
      <div className="space-y-2 text-sm text-text-primary" data-testid="referential-align-modal">
        <p>{t('referentialAlign.summary', { count: report.drifts.length })}</p>
        {report.missing > 0 ? <p className="text-xs text-text-secondary">{t('referentialAlign.missing', { count: report.missing })}</p> : null}
        <label className="flex items-center gap-1.5 text-text-secondary">
          <input
            type="checkbox"
            checked={all}
            onChange={() => setTicked(all ? new Set() : new Set(report.drifts))}
            disabled={busy}
            data-testid="referential-align-all"
          />
          {t('referentialAlign.all')}
        </label>
        <ul className="divide-y divide-border-default border border-border-default rounded">
          {report.drifts.map((d, i) => (
            <li key={`${d.elementId}-${i}`} className="p-2 space-y-1" data-testid="referential-align-row">
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={ticked.has(d)}
                  onChange={() =>
                    setTicked((s) => {
                      const next = new Set(s);
                      if (!next.delete(d)) next.add(d);
                      return next;
                    })
                  }
                  disabled={busy}
                />
                <span className="font-medium">{d.label}</span>
                <span className="text-xs text-text-secondary">{names.get(`r:${d.referentialId}`) ?? ''}</span>
              </label>
              <table className="w-full text-xs">
                <thead className="text-text-secondary">
                  <tr>
                    <th className="text-left font-medium w-1/4" />
                    <th className="text-left font-medium">{t('referentialAlign.copy')}</th>
                    <th className="text-left font-medium">{t('referentialAlign.row')}</th>
                  </tr>
                </thead>
                <tbody>
                  {d.fields.map((f) => (
                    <tr key={f.field} data-testid="referential-align-field">
                      <td className="pr-2 text-text-secondary align-top">{fieldName(f.field)}</td>
                      <td className="pr-2 align-top break-all">{shown(f.copy)}</td>
                      <td className="align-top break-all">
                        {shown(f.row)}
                        {f.dossierId ? (
                          <span className="block text-text-secondary">{t('referentialAlign.from', { name: names.get(`d:${f.dossierId}`) ?? f.dossierId })}</span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
