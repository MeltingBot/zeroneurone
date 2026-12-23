import { useTranslation } from 'react-i18next';
import type { DeleteExportState } from '../../services/dossierZipExport';

/**
 * Under the confirmation of a dossier holding a DataLake: what would be lost,
 * and how the export offered first is written, a plain ZIP or one encrypted
 * with a password typed twice (as in the export window).
 */

const INPUT = 'w-full px-2 py-1 text-sm rounded border bg-bg-primary text-text-primary focus:outline-none';


export function DeleteExportChoice({ lost, value, onChange, testPrefix = 'confirm-delete' }: {
  /** A line above the choice (none: the choice alone) */
  lost?: string;
  value: DeleteExportState;
  onChange: (next: DeleteExportState) => void;
  /** Prefix of the test ids (an export window of its own) */
  testPrefix?: string;
}) {
  const { t } = useTranslation('modals');
  const radio = (encrypted: boolean, label: string, ext: string) => (
    <label className="flex items-center gap-2 text-sm text-text-primary cursor-pointer">
      <input
        type="radio"
        name="delete-export"
        checked={value.encrypted === encrypted}
        onChange={() => onChange({ ...value, encrypted })}
        className="accent-[var(--color-accent)]"
        data-testid={encrypted ? `${testPrefix}-encrypted` : `${testPrefix}-plain`}
      />
      <span className="flex-1">{label}</span>
      <span className="text-xs font-mono text-text-tertiary">{ext}</span>
    </label>
  );
  return (
    <div className="space-y-2">
      {lost ? <p>{lost}</p> : null}
      <div className="space-y-1">
        {radio(false, t('export.zip.standard'), '.zip')}
        {radio(true, t('export.zip.encrypted'), '.znzip')}
      </div>
      {value.encrypted ? <ExportPasswordFields value={value} onChange={onChange} testPrefix={testPrefix} /> : null}
    </div>
  );
}

/** The password of an encrypted export, typed twice */
export function ExportPasswordFields({ value, onChange, testPrefix = 'confirm-delete' }: {
  value: DeleteExportState;
  onChange: (next: DeleteExportState) => void;
  testPrefix?: string;
}) {
  const { t } = useTranslation('modals');
  const mismatch = value.confirm !== '' && value.password !== value.confirm;
  return (
    <div className="space-y-1.5">
      <input
        type="password"
        value={value.password}
        onChange={(e) => onChange({ ...value, password: e.target.value })}
        placeholder={t('export.zip.password')}
        aria-label={t('export.zip.password')}
        autoComplete="new-password"
        className={`${INPUT} border-border-default focus:border-accent`}
        data-testid={`${testPrefix}-password`}
      />
      <input
        type="password"
        value={value.confirm}
        onChange={(e) => onChange({ ...value, confirm: e.target.value })}
        placeholder={t('export.zip.confirm')}
        aria-label={t('export.zip.confirm')}
        autoComplete="new-password"
        className={`${INPUT} ${mismatch ? 'border-error' : 'border-border-default focus:border-accent'}`}
        data-testid={`${testPrefix}-password-confirm`}
      />
      {mismatch ? <p className="text-xs text-error">{t('export.zip.mismatch')}</p> : null}
    </div>
  );
}
