import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GripHorizontal, Pencil, Check, X, Plus } from 'lucide-react';
import { useDossierStore, useTagSetStore } from '../../stores';
import type { LegendEntry, LegendKind } from '../../types';
import { collectLegendCandidates, legendKey, LEGEND_MAX_ENTRIES, LEGEND_MAX_LABEL } from '../../utils/legend';

const INITIAL_MARGIN = 12;

/** Distance from the nearest corner's two edges, as for the minimap */
interface LegendAnchor {
  h: 'left' | 'right';
  x: number;
  v: 'top' | 'bottom';
  y: number;
}

/** The visual of a legend entry, drawn as on the canvas */
export function LegendSwatch({ kind, value }: { kind: LegendKind; value: string }) {
  if (kind === 'elementColor') {
    return <span className="inline-block w-3 h-3 rounded border border-border-default shrink-0" style={{ backgroundColor: value }} />;
  }
  if (kind === 'linkColor' || kind === 'linkStyle') {
    const dash = value === 'dashed' ? '5 3' : value === 'dotted' ? '1.5 2.5' : undefined;
    return (
      <svg width="20" height="8" className="shrink-0 text-text-secondary" aria-hidden>
        <line x1="1" y1="4" x2="19" y2="4" strokeWidth="2" strokeLinecap="round"
          stroke={kind === 'linkColor' ? value : 'currentColor'} strokeDasharray={dash} />
      </svg>
    );
  }
  const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 };
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" className="shrink-0 text-text-secondary" aria-hidden>
      {value === 'circle' && <circle cx="7" cy="7" r="5.5" {...common} />}
      {value === 'square' && <rect x="1.5" y="1.5" width="11" height="11" {...common} />}
      {value === 'rectangle' && <rect x="0.75" y="3.5" width="12.5" height="7" {...common} />}
      {value === 'diamond' && <polygon points="7,1 13,7 7,13 1,7" {...common} />}
      {value === 'hexagon' && <polygon points="3.5,1.5 10.5,1.5 13,7 10.5,12.5 3.5,12.5 1,7" {...common} />}
    </svg>
  );
}

/**
 * The dossier legend, a box the user moves on the canvas. Exported with the
 * canvas (PNG, report capture): only its handle and buttons are left out.
 */
export function CanvasLegend() {
  const { t } = useTranslation('pages');
  const containerRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<LegendAnchor>({ h: 'left', x: INITIAL_MARGIN, v: 'top', y: INITIAL_MARGIN });
  const [editRequested, setEditing] = useState(false);
  const isDraggingRef = useRef(false);
  const dragOffsetRef = useRef({ x: 0, y: 0 });

  const showLegend = useDossierStore((s) => s.currentDossier?.options?.showLegend === true);
  const dossierId = useDossierStore((s) => s.currentDossier?.id);
  const legend = useDossierStore((s) => s.currentDossier?.legend);
  const elements = useDossierStore((s) => s.elements);
  const links = useDossierStore((s) => s.links);
  const tagSets = useTagSetStore((s) => s.tagSets);
  const updateDossier = useDossierStore((s) => s.updateDossier);
  const writable = useDossierStore((s) => !s.isReadOnly && !s.isShareReadOnly && !s.currentDossier?.closedAt);
  const entries = useMemo(() => legend ?? [], [legend]);

  // Labels typed but not saved yet: written on blur, not at each key
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  // Closed or read-only meanwhile: editing ends
  const editing = editRequested && writable;

  const candidates = useMemo(() => {
    if (!editing) return [];
    const known = new Set(entries.map(legendKey));
    return collectLegendCandidates(elements, links, tagSets.values()).filter((c) => !known.has(legendKey(c)));
  }, [editing, entries, elements, links, tagSets]);
  const fromTags = candidates.filter((c) => c.tagLabel);

  const hide = useCallback(() => {
    const dossier = useDossierStore.getState().currentDossier;
    if (!dossier) return;
    updateDossier(dossier.id, { options: { ...dossier.options, showLegend: false } }).catch(() => {});
  }, [updateDossier]);

  const save = useCallback((next: LegendEntry[]) => {
    if (!dossierId) return;
    // A refused write (dossier closed meanwhile) is already notified
    updateDossier(dossierId, { legend: next }).catch(() => {});
  }, [dossierId, updateDossier]);

  const commitLabel = useCallback((key: string) => {
    const label = drafts[key];
    if (label === undefined) return;
    setDrafts(({ [key]: _, ...rest }) => rest);
    const next = entries.map((e) => (legendKey(e) === key ? { ...e, label: label.trim() } : e));
    if (JSON.stringify(next) !== JSON.stringify(entries)) save(next);
  }, [drafts, entries, save]);

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    isDraggingRef.current = true;
    const el = containerRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      const parentRect = el.parentElement!.getBoundingClientRect();
      dragOffsetRef.current = {
        x: e.clientX - (rect.left - parentRect.left),
        y: e.clientY - (rect.top - parentRect.top),
      };
    }
  }, []);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      const el = containerRef.current;
      if (!isDraggingRef.current || !el?.parentElement) return;
      const parentRect = el.parentElement.getBoundingClientRect();
      const { width, height } = el.getBoundingClientRect();
      const left = Math.max(0, Math.min(e.clientX - dragOffsetRef.current.x, parentRect.width - width));
      const top = Math.max(0, Math.min(e.clientY - dragOffsetRef.current.y, parentRect.height - height));
      const right = parentRect.width - left - width;
      const bottom = parentRect.height - top - height;
      setAnchor({
        h: right < left ? 'right' : 'left',
        x: right < left ? right : left,
        v: bottom < top ? 'bottom' : 'top',
        y: bottom < top ? bottom : top,
      });
    };
    const handleMouseUp = () => { isDraggingRef.current = false; };
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  if (!showLegend || !dossierId) return null;
  // Out of editing, a line without meaning says nothing
  const shown = editing ? entries : entries.filter((e) => e.label);
  const empty = shown.length === 0;
  // Nothing to say and nothing to edit: no box
  if (empty && !writable) return null;

  const stop = (e: React.MouseEvent) => e.stopPropagation();

  return (
    <div
      ref={containerRef}
      // An empty legend is not exported
      data-export-ignore={empty && !editing ? true : undefined}
      style={{ position: 'absolute', [anchor.h]: anchor.x, [anchor.v]: anchor.y }}
      className="min-w-[140px] max-w-[260px] border border-border-default rounded bg-bg-primary/95 z-40 text-xs"
      onMouseDown={stop}
      onDoubleClick={stop}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-1 px-2 py-1 border-b border-border-default">
        <span
          data-export-ignore
          onMouseDown={handleMouseDown}
          className="cursor-grab active:cursor-grabbing text-text-tertiary"
        >
          <GripHorizontal size={12} />
        </span>
        <span className="flex-1 font-semibold text-text-primary">{t('dossier.legend.title')}</span>
        {writable && (
          <button
            data-export-ignore
            onClick={() => setEditing((v) => !v)}
            className="p-0.5 text-text-tertiary hover:text-text-secondary rounded"
            title={editing ? t('dossier.legend.done') : t('dossier.legend.edit')}
          >
            {editing ? <Check size={12} /> : <Pencil size={12} />}
          </button>
        )}
        {writable && <button
          data-export-ignore
          onClick={hide}
          className="p-0.5 text-text-tertiary hover:text-text-secondary rounded"
          title={t('dossier.legend.hide')}
        >
          <X size={12} />
        </button>}
      </div>

      <div className="px-2 py-1.5 space-y-1">
        {empty && !editing && <p className="text-text-tertiary">{t('dossier.legend.empty')}</p>}
        {shown.map((entry) => {
          const key = legendKey(entry);
          return (
            <div key={key} className="flex items-center gap-2 min-h-[18px]">
              <span className="w-5 flex justify-center"><LegendSwatch kind={entry.kind} value={entry.value} /></span>
              {editing ? (
                <>
                  <input
                    value={drafts[key] ?? entry.label}
                    maxLength={LEGEND_MAX_LABEL}
                    placeholder={t('dossier.legend.labelPlaceholder')}
                    onChange={(e) => setDrafts((d) => ({ ...d, [key]: e.target.value }))}
                    onBlur={() => commitLabel(key)}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); e.stopPropagation(); }}
                    className="flex-1 min-w-0 px-1 py-0.5 border border-border-default rounded bg-bg-primary text-text-primary"
                  />
                  <button
                    onClick={() => save(entries.filter((e) => legendKey(e) !== key))}
                    className="p-0.5 text-text-tertiary hover:text-text-secondary rounded"
                    title={t('dossier.legend.remove')}
                  >
                    <X size={12} />
                  </button>
                </>
              ) : (
                <span className="text-text-primary break-words min-w-0">{entry.label}</span>
              )}
            </div>
          );
        })}
      </div>

      {editing && (
        <div className="px-2 py-1.5 border-t border-border-default" data-export-ignore>
          <div className="flex items-center justify-between mb-1">
            <p className="text-text-secondary">{t('dossier.legend.used')}</p>
            {fromTags.length > 0 && (
              <button
                onClick={() => save([...entries, ...fromTags.map((c) => ({ kind: c.kind, value: c.value, label: c.tagLabel! }))].slice(0, LEGEND_MAX_ENTRIES))}
                disabled={entries.length >= LEGEND_MAX_ENTRIES}
                className="px-1 py-0.5 rounded text-text-secondary hover:bg-bg-tertiary disabled:opacity-50"
              >
                {t('dossier.legend.fromTags')}
              </button>
            )}
          </div>
          {candidates.length === 0 && <p className="text-text-tertiary">{t('dossier.legend.noneLeft')}</p>}
          <div className="max-h-40 overflow-y-auto space-y-0.5">
            {candidates.map((c) => (
              <button
                key={legendKey(c)}
                disabled={entries.length >= LEGEND_MAX_ENTRIES}
                onClick={() => save([...entries, { kind: c.kind, value: c.value, label: c.tagLabel ?? '' }])}
                className="w-full flex items-center gap-2 px-1 py-0.5 rounded hover:bg-bg-tertiary disabled:opacity-50"
                title={t('dossier.legend.add')}
              >
                <span className="w-5 flex justify-center"><LegendSwatch kind={c.kind} value={c.value} /></span>
                <span className={`flex-1 text-left truncate ${c.tagLabel ? 'text-text-primary' : 'text-text-secondary'}`}>
                  {c.tagLabel ?? t(`dossier.legend.kind.${c.kind}`)}
                </span>
                <span className="text-text-tertiary">{c.count}</span>
                <Plus size={10} className="text-text-tertiary" />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
