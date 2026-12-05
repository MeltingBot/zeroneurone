import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { List, Tags, X } from 'lucide-react';
import { useDossierStore, useTagSetStore } from '../../stores';
import type { Dossier, LegendEntry } from '../../types';
import { AccordionSection } from '../common';
import { LegendSwatch } from '../canvas/LegendSwatch';
import {
  collectLegendCandidates, legendKey, withoutPart, LEGEND_MAX_ENTRIES, LEGEND_MAX_LABEL, type LegendCandidate,
} from '../../utils/legend';

/** A proposed visual as a legend line (only the parts it has) */
function toEntry(c: LegendCandidate, label: string): LegendEntry {
  const entry: LegendEntry = { target: c.target, label };
  if (c.color) entry.color = c.color;
  if (c.shape) entry.shape = c.shape;
  if (c.style) entry.style = c.style;
  return entry;
}

/**
 * Legend of the dossier, edited here and shown on the canvas: its lines, the
 * visuals in use to add (named after their tag when a tag sets them), and
 * whether the canvas shows it.
 */
export function LegendSection({ dossier }: { dossier: Dossier }) {
  const { t } = useTranslation('pages');
  const { t: tp } = useTranslation('panels');
  const updateDossier = useDossierStore((s) => s.updateDossier);
  const elements = useDossierStore((s) => s.elements);
  const links = useDossierStore((s) => s.links);
  const writable = useDossierStore((s) => !s.isReadOnly && !s.isShareReadOnly && !s.currentDossier?.closedAt);
  const tagSets = useTagSetStore((s) => s.tagSets);
  const entries = useMemo(() => dossier.legend ?? [], [dossier.legend]);
  const options = dossier.options ?? {};

  // Labels typed but not saved yet: written on blur, not at each key
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const candidates = useMemo(() => {
    if (!writable) return [];
    const known = new Set(entries.map(legendKey));
    return collectLegendCandidates(elements, links, tagSets.values()).filter((c) => !known.has(legendKey(c)));
  }, [writable, entries, elements, links, tagSets]);
  const fromTags = candidates.filter((c) => c.tagLabel);
  const full = entries.length >= LEGEND_MAX_ENTRIES;

  const save = useCallback((next: LegendEntry[]) => {
    // A refused write (dossier closed meanwhile) is already notified
    updateDossier(dossier.id, { legend: next }).catch(() => {});
  }, [dossier.id, updateDossier]);

  const commitLabel = useCallback((key: string) => {
    const label = drafts[key];
    if (label === undefined) return;
    setDrafts(({ [key]: _, ...rest }) => rest);
    const next = entries.map((e) => (legendKey(e) === key ? { ...e, label: label.trim() } : e));
    if (JSON.stringify(next) !== JSON.stringify(entries)) save(next);
  }, [drafts, entries, save]);

  /** Leave out one part of a combined entry: it then stands for any colour, shape or style */
  const dropPart = (entry: LegendEntry, part: 'color' | 'shape' | 'style') => {
    const next = withoutPart(entry, part);
    if (!next || entries.some((e) => legendKey(e) === legendKey(next))) return;
    const key = legendKey(entry);
    save(entries.map((e) => (legendKey(e) === key ? next : e)));
  };
  const canDrop = (entry: LegendEntry, part: 'color' | 'shape' | 'style') => {
    const next = withoutPart(entry, part);
    return !!next && !entries.some((e) => legendKey(e) === legendKey(next));
  };

  const describe = (c: LegendCandidate) =>
    [c.tagLabel, t(`dossier.legend.kind.${c.target}`), `${c.count}`].filter(Boolean).join(' · ');

  return (
    <AccordionSection
      id="legend"
      title={tp('dossier.sections.legend')}
      icon={<List size={12} />}
      badge={entries.length > 0 ? (
        <span className="text-[10px] bg-accent/20 text-accent px-1.5 py-0.5 rounded-full">{entries.length}</span>
      ) : null}
      defaultOpen={false}
    >
      <label className="flex items-center gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={options.showLegend === true}
          onChange={(e) => updateDossier(dossier.id, { options: { ...options, showLegend: e.target.checked } }).catch(() => {})}
          className="w-3.5 h-3.5 rounded border-border-default accent-accent"
        />
        <span className="text-sm text-text-primary">{tp('dossier.labels.showLegend')}</span>
      </label>

      {entries.length > 0 && (
        <div className="mt-2 space-y-1">
          {entries.map((entry) => {
            const key = legendKey(entry);
            const second = entry.shape ? 'shape' : 'style';
            const combined = writable && !!entry.color && !!(entry.shape || entry.style);
            return (
              <div key={key} className="flex items-center gap-2">
                <span className="w-[46px] flex items-center justify-center shrink-0">
                  {combined ? (
                    <>
                      <button
                        onClick={() => dropPart(entry, 'color')}
                        disabled={!canDrop(entry, 'color')}
                        className="p-0.5 rounded hover:bg-bg-tertiary disabled:opacity-50"
                        title={t('dossier.legend.dropColor')}
                      >
                        <LegendSwatch entry={{ target: entry.target, color: entry.color }} />
                      </button>
                      <button
                        onClick={() => dropPart(entry, second)}
                        disabled={!canDrop(entry, second)}
                        className="p-0.5 rounded hover:bg-bg-tertiary disabled:opacity-50"
                        title={t(second === 'shape' ? 'dossier.legend.dropShape' : 'dossier.legend.dropStyle')}
                      >
                        <LegendSwatch entry={{ target: entry.target, shape: entry.shape, style: entry.style }} />
                      </button>
                    </>
                  ) : (
                    <LegendSwatch entry={entry} />
                  )}
                </span>
                <input
                  value={drafts[key] ?? entry.label}
                  maxLength={LEGEND_MAX_LABEL}
                  disabled={!writable}
                  placeholder={t('dossier.legend.labelPlaceholder')}
                  onChange={(e) => setDrafts((d) => ({ ...d, [key]: e.target.value }))}
                  onBlur={() => commitLabel(key)}
                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                  className="flex-1 min-w-0 px-2 py-1 text-sm border border-border-default rounded bg-bg-primary text-text-primary disabled:opacity-60"
                />
                {writable && (
                  <button
                    onClick={() => save(entries.filter((e) => legendKey(e) !== key))}
                    className="p-1 text-text-tertiary hover:text-text-secondary rounded"
                    title={t('dossier.legend.remove')}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {candidates.length > 0 && (
        <div className="mt-2 pt-2 border-t border-border-default flex flex-wrap gap-0.5">
          {fromTags.length > 0 && (
            <button
              onClick={() => save([...entries, ...fromTags.map((c) => toEntry(c, c.tagLabel!))].slice(0, LEGEND_MAX_ENTRIES))}
              disabled={full}
              className="w-7 h-7 flex items-center justify-center rounded text-text-secondary hover:bg-bg-tertiary disabled:opacity-50"
              title={t('dossier.legend.fromTags', { count: fromTags.length })}
            >
              <Tags size={16} />
            </button>
          )}
          {candidates.map((c) => (
            <button
              key={legendKey(c)}
              disabled={full}
              onClick={() => save([...entries, toEntry(c, c.tagLabel ?? '')])}
              className="w-7 h-7 flex items-center justify-center rounded hover:bg-bg-tertiary disabled:opacity-50"
              title={describe(c)}
            >
              <LegendSwatch entry={c} />
            </button>
          ))}
        </div>
      )}
    </AccordionSection>
  );
}
