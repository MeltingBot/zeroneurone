import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarRange, Check, ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { linkDateText, type ImportedLinkDoc } from '../../services/importedPromotion';
import { formatCellValue } from '../datalake/cellFormat';

/** A property's value as shown under a link: a date in local time (as the link's), other text as it is, an object as indented JSON. */
function valueOf(v: unknown, lang: string): { text: string; block: boolean } {
  if (v === null || v === undefined) return { text: '', block: false };
  if (typeof v === 'object') return { text: JSON.stringify(v, null, 2), block: true };
  return { text: formatCellValue(String(v), lang), block: false };
}

/**
 * One DataLake link in the list of the links between two elements, read as a
 * sentence: its date and hour, its two ends named (`names`, by id; the
 * opened element's end first in bold), its label (or its type), then the
 * first fields in a line. A click on it unfolds every property, one key per
 * line in the order the writer gave them (objects as indented JSON).
 * `focused`: unfolded and scrolled to (a link found by the search).
 * `actions`: what plugins offer on it. `onAdd`: adds it alone to the graph
 * (a button), `inGraph` marking it there already. `onOver`: a link with an
 * end (contract 12) opens its other end over its period (a button, unfolded).
 */
export function ImportedLinkItem({ link, originId, names, focused = false, actions, inGraph = false, onAdd, onOver }: {
  link: ImportedLinkDoc;
  originId: string;
  /** Labels of the ends, by id (an id stands for a label missing) */
  names: Readonly<Record<string, string>>;
  focused?: boolean;
  actions?: ReactNode;
  inGraph?: boolean;
  onAdd?: () => void;
  /** Opens the other end (its label given) over this link's period */
  onOver?: (label: string) => void;
}) {
  const { t, i18n } = useTranslation('panels');
  const [open, setOpen] = useState(focused);
  // Focused later (another link found among the same): unfolded then
  const [wasFocused, setWasFocused] = useState(focused);
  if (focused !== wasFocused) {
    setWasFocused(focused);
    if (focused) setOpen(true);
  }
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [focused]);
  const name = link.label ?? link.type ?? '';
  const entries = Object.entries(link.properties ?? {});
  const over = onOver && link.at && link.end ? onOver : undefined;
  const foldable = entries.length > 0 || link.source !== null || link.notes !== null || over !== undefined;
  const when = linkDateText(link, i18n.language) ?? t('imported.undated');
  const nameOf = (id: string) => names[id] ?? id;
  const otherName = nameOf(link.fromId === originId ? link.toId : link.fromId);
  // The first fields with a short value, read without unfolding
  const preview = entries
    .filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object' && String(v).length <= 40)
    .slice(0, 2)
    .map(([k, v]) => `${k} ${formatCellValue(String(v), i18n.language)}`)
    .join(' · ');
  return (
    <li
      ref={ref}
      className={`text-xs ${focused ? 'bg-accent-light rounded' : ''}`}
      data-testid="imported-contact-link"
      data-link-id={link.id}
      data-focused={focused ? '1' : undefined}
    >
      <div
        className={`flex items-start gap-1 rounded ${foldable ? 'cursor-pointer hover:bg-bg-tertiary' : ''}`}
        onClick={foldable ? () => setOpen((o) => !o) : undefined}
      >
        {foldable ? (
          <button
            onClick={(e) => {
              e.stopPropagation();
              setOpen((o) => !o);
            }}
            aria-expanded={open}
            aria-label={t(open ? 'imported.fold' : 'imported.unfold')}
            className="mt-px p-0.5 -ml-0.5 rounded text-text-tertiary hover:bg-bg-tertiary hover:text-text-secondary"
            data-testid="imported-contact-link-toggle"
          >
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        ) : <span className="w-4 shrink-0" />}
        <span className="min-w-0 flex-1 break-words" title={link.type ?? undefined}>
          <span className="text-text-tertiary tabular-nums">{when}</span>
          {' '}
          <span className={link.fromId === originId ? 'font-medium text-text-primary' : 'text-text-primary'}>{nameOf(link.fromId)}</span>
          <span className="text-text-tertiary">{' → '}</span>
          <span className={link.toId === originId ? 'font-medium text-text-primary' : 'text-text-primary'}>{nameOf(link.toId)}</span>
          {name ? <span className="text-text-secondary">{` · ${name}`}</span> : null}
          {preview && !open ? <span className="block text-text-tertiary truncate">{preview}</span> : null}
        </span>
        <span className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
          {inGraph ? (
            <span className="p-0.5 text-text-tertiary" title={t('imported.inGraph')} data-testid="imported-link-in-graph"><Check size={12} /></span>
          ) : onAdd ? (
            <button
              onClick={onAdd}
              className="p-0.5 rounded text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary"
              title={t('imported.addLink')}
              aria-label={t('imported.addLink')}
              data-testid="imported-link-add"
            >
              <Plus size={12} />
            </button>
          ) : null}
          {actions}
        </span>
      </div>
      {open && foldable ? (
        <dl className="ml-4 mt-0.5 mb-1 grid gap-x-3 gap-y-0.5" style={{ gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 3fr)' }} data-testid="imported-contact-link-properties">
          {link.type && link.label ? (
            <div className="contents">
              <dt className="text-text-tertiary truncate">{t('imported.linkType')}</dt>
              <dd className="text-text-primary break-words">{link.type}</dd>
            </div>
          ) : null}
          {entries.map(([k, v]) => {
            const { text, block } = valueOf(v, i18n.language);
            return (
              <div key={k} className="contents">
                <dt className="text-text-tertiary truncate" title={k}>{k}</dt>
                <dd className="min-w-0 text-text-primary break-words">
                  {block ? <pre className="whitespace-pre-wrap font-mono text-[11px]">{text}</pre> : <span className="whitespace-pre-line">{text}</span>}
                </dd>
              </div>
            );
          })}
          {link.source ? (
            <div className="contents">
              <dt className="text-text-tertiary truncate">{t('imported.source')}</dt>
              <dd className="text-text-primary break-words">{link.source}</dd>
            </div>
          ) : null}
          {link.notes ? (
            <div className="contents">
              <dt className="text-text-tertiary truncate">{t('imported.notes')}</dt>
              <dd className="text-text-primary break-words whitespace-pre-line">{link.notes}</dd>
            </div>
          ) : null}
          {over ? (
            <button
              onClick={() => over(otherName)}
              className="col-span-2 mt-0.5 inline-flex items-center gap-1 justify-self-start text-accent hover:underline"
              data-testid="imported-link-over"
            >
              <CalendarRange size={12} />
              {t('imported.linkOver', { name: otherName })}
            </button>
          ) : null}
        </dl>
      ) : null}
    </li>
  );
}
