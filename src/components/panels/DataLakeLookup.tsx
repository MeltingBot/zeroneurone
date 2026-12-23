import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { withExistingDossierBase } from '../../db/storageSelect';
import { IMPORTED_ELEMENTS, IMPORTED_ID_PROPERTY } from '../../db/importedData';
import { searchImported, toProperties, type ImportedHit } from '../../services/importedPromotion';
import { useDossierStore } from '../../stores';
import { TagDot } from './TagDot';
import type { ElementId, GeoPoint } from '../../types';
import { LakeRecoverLink } from '../common/LakeRecoverLink';

const SHOWN = 8;

/**
 * The DataLake searched for an element's label (its words, the last one as a
 * beginning): the elements found, one picked completes the element with what
 * the DataLake holds (its label, the properties it lacks, its place, source
 * and notes when it has none, the id of its origin); nothing it holds is lost.
 */
export function DataLakeLookup({ dossierId, elementId, text, onPicked, onClose }: {
  dossierId: string;
  elementId: string;
  text: string;
  onPicked: (label: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('panels');
  const [found, setFound] = useState<{ text: string; hits: ImportedHit[] } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const words = text.trim();

  useEffect(() => {
    let cancelled = false;
    void withExistingDossierBase(dossierId, (base) => searchImported(base, words, SHOWN))
      .then((hits) => !cancelled && setFound({ text: words, hits: hits ?? [] }))
      .catch((err) => !cancelled && setFailed(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
    };
  }, [dossierId, words]);

  const pick = async (hit: ImportedHit) => {
    const docs = await withExistingDossierBase(dossierId, (base) => base.getMany(IMPORTED_ELEMENTS, [hit.id])).catch(() => null);
    const d = docs?.[0] as { properties?: Record<string, unknown>; geo?: { lat: number; lng: number }; source?: string; notes?: string; kind?: string } | null | undefined;
    if (!d) return;
    const el = useDossierStore.getState().elements.find((e) => e.id === elementId);
    if (!el) return;
    // Added to what the element holds, never over it: a property it has keeps its value, its place,
    // source and notes stay when it has them
    const have = new Set(el.properties.map((p) => p.key));
    const added = [{ key: IMPORTED_ID_PROPERTY, value: hit.id, type: 'text' as const }, ...toProperties(d.properties ?? null)].filter((p) => !have.has(p.key));
    const geo: GeoPoint | null = !el.geo && d.geo ? { type: 'point', lat: d.geo.lat, lng: d.geo.lng } : null;
    onPicked(hit.label);
    await useDossierStore.getState().updateElement(elementId as ElementId, {
      label: hit.label,
      properties: [...el.properties, ...added],
      ...(geo ? { geo } : {}),
      ...(!el.source && d.source ? { source: d.source } : {}),
      ...(!el.notes && d.notes ? { notes: d.notes } : {}),
      // Its tag added to the element's (the ones it has kept)
      ...(d.kind && !el.tags.includes(d.kind) ? { tags: [...el.tags, d.kind] } : {}),
    });
    onClose();
  };

  const hits = found?.text === words ? found.hits : null;
  return (
    <div className="border border-border-default rounded bg-bg-primary" data-testid="datalake-lookup">
      {failed ? (
        <div className="px-2 py-1.5 flex flex-col items-start gap-1">
          <p className="text-xs text-error">{t('imported.readFailed', { message: failed })}</p>
          <LakeRecoverLink lake={dossierId} />
        </div>
      ) : hits === null ? (
        <p className="px-2 py-1.5 text-xs text-text-tertiary" role="status">{t('imported.zoneReading')}</p>
      ) : hits.length === 0 ? (
        <p className="px-2 py-1.5 text-xs text-text-tertiary" data-testid="datalake-lookup-none">{t('query.mass.empty')}</p>
      ) : (
        <ul className="divide-y divide-border-default max-h-48 overflow-y-auto">
          {hits.map((hit) => (
            <li key={hit.id}>
              <button
                onClick={() => void pick(hit)}
                className="w-full flex items-center px-2 py-1.5 text-xs text-left text-text-primary hover:bg-bg-secondary"
                title={t('imported.lookupTake')}
                data-testid="datalake-lookup-hit"
              >
                <TagDot tag={hit.kind} />
                <span className="truncate">{hit.label}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
