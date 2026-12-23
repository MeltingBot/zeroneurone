import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MapPin, Plus, X } from 'lucide-react';
import { useDataLakeEditPick } from '../../services/dataLakeEditPick';
import { ISO_INSTANT } from '../../services/importedPromotion';
import { useViewStore } from '../../stores';
import { withLakeBase } from '../../db/storageSelect';
import { targetOfLake } from '../../utils/dataLakeTarget';
import { IMPORTED_ELEMENTS, SCOPE_FIELD, SHARED_FIELD } from '../../db/importedData';
import { propertyField, type Doc, type EditChanges } from '../../services/dataLakeEdit';
import { graphCopies, saveElementEdit } from '../../services/dataLakeEditHistory';
import { dateOfTime, ELEMENT_DAY_FIELD } from '../../utils/dayStamp';

/**
 * An element of the DataLake corrected by hand, in its card: label, tag,
 * properties (changed, added, removed), place, date, source, notes. Saved as
 * one undo step (dataLakeEditHistory.ts); its copy in the graph corrected
 * too when ticked. A row written by a plugin (a scope, or shared) is told:
 * a new write of that plugin replaces the correction.
 */

const INPUT = 'w-full min-w-0 px-1.5 py-0.5 text-xs rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent';

const str = (v: unknown) => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const pad = (n: number) => String(n).padStart(2, '0');
/** A date in ms as a datetime-local value, in ZN's time, to the second. */
function localValue(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** A coordinate as shown: to the 10 millionth of a degree (about a centimetre), without the float's noise. */
const coord = (v: number) => String(Math.round(v * 1e7) / 1e7);

/** A value typed in for a field: a date as the import writes it (an ISO instant) when it was one, a number again when it was one and reads as one. */
function typed(text: string, was: unknown, date: boolean): unknown {
  const v = text.trim();
  if (v === '') return undefined;
  if (date) {
    const ms = new Date(v).getTime();
    return Number.isFinite(ms) ? new Date(ms).toISOString() : text;
  }
  if (typeof was === 'number' && Number.isFinite(Number(v))) return Number(v);
  return text;
}

interface Form {
  label: string;
  kind: string;
  /** `date`: an ISO instant, typed in with a date and time picker */
  props: { key: string; value: string; was: unknown; known: boolean; date: boolean }[];
  lat: string;
  lng: string;
  date: string;
  source: string;
  notes: string;
}

function formOf(doc: Doc): Form {
  const g = doc.geo as { lat?: unknown; lng?: unknown } | undefined;
  const p = doc.properties && typeof doc.properties === 'object' && !Array.isArray(doc.properties) ? (doc.properties as Record<string, unknown>) : {};
  return {
    label: str(doc.label),
    kind: str(doc.kind),
    props: Object.entries(p).map(([key, v]) => {
      const date = typeof v === 'string' && ISO_INSTANT.test(v);
      return { key, value: date ? localValue(new Date(v).getTime()) : str(v), was: v, known: true, date };
    }),
    lat: typeof g?.lat === 'number' ? coord(g.lat) : '',
    lng: typeof g?.lng === 'number' ? coord(g.lng) : '',
    date: typeof doc.t === 'number' && Number.isFinite(doc.t) ? localValue(dateOfTime(doc.t, doc[ELEMENT_DAY_FIELD] === true).getTime()) : '',
    source: str(doc.source),
    notes: str(doc.notes),
  };
}

/**
 * The changes of the form against the row: only the fields whose text was
 * changed (a value shown rounded, a date to the second or an object as
 * text, is not written back untouched); a reason when it cannot be read.
 */
function changesOf(doc: Doc, f: Form): { changes: EditChanges } | { invalid: 'geo' | 'key' } {
  const was = formOf(doc);
  const changes: EditChanges = new Map();
  if (f.label !== was.label && f.label.trim() !== '') changes.set('label', f.label);
  if (f.kind.trim() !== was.kind) changes.set('kind', f.kind.trim() === '' ? undefined : f.kind.trim());
  if (f.source !== was.source) changes.set('source', f.source);
  if (f.notes !== was.notes) changes.set('notes', f.notes);
  if (f.date !== was.date) {
    changes.set('t', f.date === '' ? undefined : new Date(f.date).getTime());
    // A date typed with its time is an instant: the day marker goes with the old date
    changes.set(ELEMENT_DAY_FIELD, undefined);
  }
  if (f.lat !== was.lat || f.lng !== was.lng) {
    if (f.lat.trim() === '' && f.lng.trim() === '') changes.set('geo', undefined);
    else {
      const lat = Number(f.lat);
      const lng = Number(f.lng);
      if (f.lat.trim() === '' || f.lng.trim() === '' || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return { invalid: 'geo' };
      changes.set('geo', { lat, lng });
    }
  }
  const kept = new Set<string>();
  for (const p of f.props) {
    const key = p.key.trim();
    if (key === '') {
      if (p.value.trim() !== '') return { invalid: 'key' };
      continue;
    }
    if (kept.has(key)) return { invalid: 'key' };
    kept.add(key);
    const shown = was.props.find((w) => w.key === key && p.known);
    if (!shown || p.value !== shown.value) changes.set(propertyField(key), typed(p.value, p.was, p.date));
  }
  for (const p of was.props) if (!kept.has(p.key)) changes.set(propertyField(p.key), undefined);
  return { changes };
}

export function DataLakeElementEditor({ dossierId, id, onDone, onCancel }: {
  dossierId: string;
  id: string;
  /** Saved: the row after (null: nothing changed) */
  onDone: (after: Doc | null) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation('panels');
  const [doc, setDoc] = useState<Doc | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [copy, setCopy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Its copy in the graph: from this DataLake only (a referential's and the dossier's may share ids)
  const hasCopy = graphCopies(targetOfLake(dossierId), new Set([id])).has(id);

  // Its place on the map while the editor is open: as stored and as typed; a point clicked there fills it
  useEffect(() => {
    useDataLakeEditPick.getState().set({ open: true, picking: false, from: null, to: null });
    const stop = useDataLakeEditPick.subscribe((st, prev) => {
      if (st.picked && st.picked.n !== prev.picked?.n) {
        const { lat, lng } = st.picked;
        setForm((f) => (f ? { ...f, lat: coord(lat), lng: coord(lng) } : f));
      }
    });
    return () => {
      stop();
      useDataLakeEditPick.getState().set({ open: false, picking: false, from: null, to: null });
    };
  }, []);
  const lat = form ? Number(form.lat) : NaN;
  const lng = form ? Number(form.lng) : NaN;
  const typedPoint = form && form.lat.trim() !== '' && form.lng.trim() !== '' && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? `${lat},${lng}` : '';
  const g = doc?.geo as { lat?: unknown; lng?: unknown } | undefined;
  const storedPoint = typeof g?.lat === 'number' && typeof g.lng === 'number' ? `${g.lat},${g.lng}` : '';
  useEffect(() => {
    const pt = (v: string) => {
      if (v === '') return null;
      const [a, b] = v.split(',').map(Number);
      return { lat: a!, lng: b! };
    };
    useDataLakeEditPick.getState().set({ from: pt(storedPoint), to: pt(typedPoint) });
  }, [storedPoint, typedPoint]);
  const pointOnMap = () => {
    const st = useDataLakeEditPick.getState();
    st.set({ picking: !st.picking });
    if (!st.picking) useViewStore.getState().setDisplayMode('map');
  };
  const picking = useDataLakeEditPick((st) => st.picking);

  useEffect(() => {
    let cancelled = false;
    void withLakeBase(dossierId, (base) => base.getMany(IMPORTED_ELEMENTS, [id]))
      .then((docs) => {
        const d = (docs?.[0] ?? null) as Doc | null;
        if (cancelled || !d) return;
        setDoc(d);
        setForm(formOf(d));
      })
      .catch((err) => {
        if (!cancelled) setError(t('imported.readFailed', { message: err instanceof Error ? err.message : String(err) }));
      });
    return () => {
      cancelled = true;
    };
  }, [dossierId, id, t]);

  if (!doc || !form) return error ? <p className="px-3 py-1.5 text-xs text-error border-b border-border-default">{error}</p> : null;
  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const setProp = (i: number, patch: Partial<Form['props'][number]>) => set({ props: form.props.map((p, k) => (k === i ? { ...p, ...patch } : p)) });
  const byPlugin = typeof doc[SCOPE_FIELD] === 'string' || doc[SHARED_FIELD] === true;

  const save = async () => {
    const r = changesOf(doc, form);
    if ('invalid' in r) {
      setError(t(r.invalid === 'geo' ? 'imported.editGeoInvalid' : 'imported.editKeyInvalid'));
      return;
    }
    setBusy(true);
    try {
      onDone(await saveElementEdit(dossierId, id, r.changes, hasCopy && copy));
    } catch (err) {
      setError(t('imported.readFailed', { message: err instanceof Error ? err.message : String(err) }));
      setBusy(false);
    }
  };

  const row = (label: string, input: React.ReactNode) => (
    <div className="contents">
      <dt className="text-text-tertiary truncate self-center">{label}</dt>
      <dd className="min-w-0">{input}</dd>
    </div>
  );
  return (
    <div className="px-3 py-2 border-b border-border-default text-xs overflow-y-auto min-h-0" data-testid="imported-editor">
      {byPlugin ? <p className="mb-2 text-warning" data-testid="imported-edit-plugin">{t('imported.editPluginWarning')}</p> : null}
      <dl className="grid gap-x-3 gap-y-1" style={{ gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 3fr)' }}>
        {row(t('imported.editLabel'), <input className={INPUT} value={form.label} onChange={(e) => set({ label: e.target.value })} data-testid="imported-edit-label" />)}
        {row(t('imported.editTag'), <input className={INPUT} value={form.kind} onChange={(e) => set({ kind: e.target.value })} data-testid="imported-edit-kind" />)}
        {row(t('imported.source'), <input className={INPUT} value={form.source} onChange={(e) => set({ source: e.target.value })} data-testid="imported-edit-source" />)}
        {row(t('imported.notes'), <textarea className={INPUT} rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} data-testid="imported-edit-notes" />)}
        {row(t('imported.date'), <input type="datetime-local" step={1} className={INPUT} value={form.date} onChange={(e) => set({ date: e.target.value })} data-testid="imported-edit-date" />)}
        {row(
          t('imported.position'),
          <div className="flex gap-1">
            <input className={INPUT} inputMode="decimal" placeholder={t('imported.editLat')} aria-label={t('imported.editLat')} value={form.lat} onChange={(e) => set({ lat: e.target.value })} data-testid="imported-edit-lat" />
            <input className={INPUT} inputMode="decimal" placeholder={t('imported.editLng')} aria-label={t('imported.editLng')} value={form.lng} onChange={(e) => set({ lng: e.target.value })} data-testid="imported-edit-lng" />
            <button
              onClick={pointOnMap}
              aria-pressed={picking}
              className={`p-0.5 rounded shrink-0 ${picking ? 'text-accent bg-bg-tertiary' : 'text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary'}`}
              title={t('imported.editPointOnMap')}
              aria-label={t('imported.editPointOnMap')}
              data-testid="imported-edit-point"
            >
              <MapPin size={12} />
            </button>
          </div>,
        )}
        {form.props.map((p, i) => (
          <div key={i} className="contents" data-testid="imported-edit-property">
            <dt className="min-w-0">
              {p.known ? (
                <span className="block text-text-tertiary truncate pt-0.5" title={p.key}>{p.key}</span>
              ) : (
                <input className={INPUT} placeholder={t('imported.editKey')} aria-label={t('imported.editKey')} value={p.key} onChange={(e) => setProp(i, { key: e.target.value })} data-testid="imported-edit-key" />
              )}
            </dt>
            <dd className="min-w-0 flex gap-1">
              <input
                className={INPUT}
                type={p.date ? 'datetime-local' : 'text'}
                step={p.date ? 1 : undefined}
                aria-label={p.key || t('imported.editValue')}
                value={p.value}
                onChange={(e) => setProp(i, { value: e.target.value })}
                data-testid="imported-edit-value"
              />
              <button
                onClick={() => set({ props: form.props.filter((_, k) => k !== i) })}
                className="p-0.5 rounded text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary"
                title={t('imported.editRemove')}
                aria-label={t('imported.editRemove')}
                data-testid="imported-edit-remove"
              >
                <X size={12} />
              </button>
            </dd>
          </div>
        ))}
      </dl>
      <button
        onClick={() => set({ props: [...form.props, { key: '', value: '', was: undefined, known: false, date: false }] })}
        className="mt-1 flex items-center gap-1 text-text-secondary hover:text-text-primary"
        data-testid="imported-edit-add"
      >
        <Plus size={12} />
        {t('imported.editAdd')}
      </button>
      {error ? <p className="mt-1 text-error" data-testid="imported-edit-error">{error}</p> : null}
      <div className="flex items-center gap-2 mt-2">
        {hasCopy ? (
          <label className="flex items-center gap-1.5 text-text-secondary">
            <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} data-testid="imported-edit-copy" />
            {t('imported.editCopy')}
          </label>
        ) : null}
        <button onClick={onCancel} disabled={busy} className="ml-auto px-2 py-0.5 rounded border border-border-default text-text-primary hover:bg-bg-secondary disabled:opacity-40" data-testid="imported-edit-cancel">
          {t('imported.emptyCancel')}
        </button>
        <button onClick={() => void save()} disabled={busy} className="px-2 py-0.5 font-medium rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-40" data-testid="imported-edit-save">
          {t('imported.editSave')}
        </button>
      </div>
    </div>
  );
}
