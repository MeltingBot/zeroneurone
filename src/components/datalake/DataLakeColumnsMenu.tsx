import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp, Columns3 } from 'lucide-react';
import { IconButton } from '../common';
import { KIND_COLUMN } from '../../db/lakeTableDoc';

interface ColumnsMenuProps {
  /** Every column but the label, in the order shown */
  columns: string[];
  hidden: Set<string>;
  /** Name of a column for the eye */
  name: (key: string) => string;
  onToggle: (key: string) => void;
  /** Moves a column one place up (-1) or down (1) */
  onShift: (key: string, dir: -1 | 1) => void;
}

/** The columns of the table as checkboxes: the label is always shown, the others are shown or hidden. */
export function DataLakeColumnsMenu({ columns, hidden, name, onToggle, onShift }: ColumnsMenuProps) {
  const { t } = useTranslation('modals');
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const focusButton = () => root.current?.querySelector<HTMLButtonElement>('[data-testid="datalake-columns"]')?.focus();
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) focusButton();
  };
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); focusButton(); } };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className="relative"
      onBlur={(e) => { if (open && !(e.relatedTarget instanceof Node && root.current?.contains(e.relatedTarget))) setOpen(false); }}
    >
      <IconButton size="sm" onClick={() => (open ? close(true) : setOpen(true))} aria-label={t('dataLakePage.columns')} title={t('dataLakePage.columns')} aria-expanded={open} data-testid="datalake-columns">
        <Columns3 size={16} />
      </IconButton>
      {open ? (
        <ul className="absolute right-0 top-full mt-1 z-20 w-56 max-h-72 overflow-auto py-1 bg-bg-primary border border-border-default rounded shadow-md text-xs" data-testid="datalake-columns-menu">
          <li>
            <label className="flex items-center gap-2 px-2 py-1 text-text-tertiary">
              <input type="checkbox" checked disabled aria-label={t('dataLakePage.label')} />
              <span className="truncate">{t('dataLakePage.label')}</span>
            </label>
          </li>
          {columns.map((key, i) => (
            <li key={key} className="flex items-center hover:bg-bg-secondary">
              <label className="flex items-center gap-2 px-2 py-1 flex-1 min-w-0 cursor-pointer text-text-primary" title={name(key)}>
                <input type="checkbox" checked={!hidden.has(key)} onChange={() => onToggle(key)} data-testid={key === KIND_COLUMN ? 'datalake-column-toggle-kind' : 'datalake-column-toggle'} />
                <span className="truncate">{name(key)}</span>
              </label>
              <button type="button" onClick={() => onShift(key, -1)} disabled={i === 0} aria-label={`${t('dataLakePage.moveUp')} : ${name(key)}`} title={t('dataLakePage.moveUp')} className="p-1 text-text-secondary hover:text-text-primary disabled:opacity-30" data-testid="datalake-column-up">
                <ChevronUp size={14} />
              </button>
              <button type="button" onClick={() => onShift(key, 1)} disabled={i === columns.length - 1} aria-label={`${t('dataLakePage.moveDown')} : ${name(key)}`} title={t('dataLakePage.moveDown')} className="p-1 text-text-secondary hover:text-text-primary disabled:opacity-30" data-testid="datalake-column-down">
                <ChevronDown size={14} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
