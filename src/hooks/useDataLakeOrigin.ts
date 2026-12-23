import { useEffect, useState } from 'react';
import { IMPORTED_ELEMENTS, IMPORTED_ID_PROPERTY, IMPORTED_LINKS, REFERENTIAL_ID_PROPERTY } from '../db/importedData';
import { listReferentials, withLakeBase } from '../db/storageSelect';
import { copyOriginOf } from '../services/importedPromotion';
import { DOSSIER_LAKE, lakeKey } from '../utils/dataLakeTarget';
import { onDossierMassChanged } from './useDossierMass';
import type { Property } from '../types';

/**
 * The properties naming where a copy of a DataLake row comes from (its row,
 * its referential): read only in the detail panel, their grading aside.
 */
export const ORIGIN_KEYS: ReadonlySet<string> = new Set([IMPORTED_ID_PROPERTY, REFERENTIAL_ID_PROPERTY]);

const NONE: ReadonlySet<string> = new Set();

/**
 * Whether the origin of a copy is still in its DataLake (the dossier's, or the
 * referential it names): for an element, its row; for a link (whose origin is
 * a group of links), the DataLake's links. While it is, its origin properties
 * cannot be removed (ORIGIN_KEYS, returned); once it is gone, they can. While
 * it is read, they are kept.
 */
export function useKeptOriginKeys(dossierId: string | undefined, properties: readonly Property[], kind: 'element' | 'link'): ReadonlySet<string> {
  const origin = copyOriginOf({ properties: properties as Property[] });
  const id = origin?.id ?? null;
  const referentialId = origin?.referentialId ?? null;
  const key = dossierId && id !== null ? lakeKey(dossierId, referentialId === null ? DOSSIER_LAKE : { kind: 'referential', id: referentialId }) : null;
  const asked = key === null ? null : `${key}\n${kind}\n${id}`;
  const [found, setFound] = useState<{ asked: string; there: boolean } | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (key === null) return;
    return onDossierMassChanged(key, () => setVersion((v) => v + 1));
  }, [key]);

  useEffect(() => {
    if (asked === null || key === null || id === null) return;
    let cancelled = false;
    void (async () => {
      // A referential deleted: nothing to open (opening its base would make one)
      if (referentialId !== null && !(await listReferentials()).some((r) => r.id === referentialId)) return false;
      const there = await withLakeBase(key, async (base) => {
        const names = new Set((await base.collections()).map((c) => c.name));
        if (kind === 'link') return names.has(IMPORTED_LINKS);
        if (!names.has(IMPORTED_ELEMENTS)) return false;
        const [doc] = await base.getMany(IMPORTED_ELEMENTS, [id]);
        return doc !== null && doc !== undefined;
      });
      return there === true;
    })()
      .then((there) => {
        if (!cancelled) setFound({ asked, there });
      })
      .catch((err) => {
        console.warn('[ZN] DataLake origin not read', err);
      });
    return () => {
      cancelled = true;
    };
  }, [asked, key, id, referentialId, kind, version]);

  if (asked === null) return NONE;
  return found !== null && found.asked === asked && !found.there ? NONE : ORIGIN_KEYS;
}
