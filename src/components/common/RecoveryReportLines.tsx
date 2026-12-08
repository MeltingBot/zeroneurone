import { useTranslation } from 'react-i18next';
import type { RecoveryReport } from 'neuronedb';
import { IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../../db/importedData';

/**
 * The lines of a recovery's report (NeuroneDB.recover): DataLake rows recovered (against `knownLake`, its
 * elements as last counted), its links, rows lost or kept under a new id, deleted rows that may be back,
 * last writes lost. `skip`: tables whose losses are made good elsewhere (a dossier's graph, from its Y.Doc);
 * `queries`: its saved queries told (a dossier's base has them, a referential's not).
 */
export function RecoveryReportLines({ report, knownLake, skip = new Set(), queries = false }: { report: RecoveryReport; knownLake: number | null; skip?: ReadonlySet<string>; queries?: boolean }) {
  const { t } = useTranslation('pages');
  const of = (name: string) => report.collections[name];
  const lake = of(IMPORTED_ELEMENTS);
  const lakeLinks = of(IMPORTED_LINKS);
  const counted = Object.entries(report.collections).filter(([name]) => !skip.has(name)).map(([, c]) => c);
  const lost = counted.reduce((n, c) => n + c.lost, 0);
  // Rows kept under a new id (theirs unreadable): links and copies to their old id no longer reach them
  const renamed = counted.reduce((n, c) => n + c.renamed, 0);
  const masksLost = Object.values(report.collections).some((c) => c.masksLost);
  return (
    <>
      <span>
        {knownLake !== null
          ? t('dossier.recovery.lakeOf', { count: lake?.recovered ?? 0, known: knownLake })
          : t('dossier.recovery.lake', { count: lake?.recovered ?? 0 })}
      </span>
      {lakeLinks && lakeLinks.recovered > 0 && <span>{t('dossier.recovery.lakeLinks', { count: lakeLinks.recovered })}</span>}
      {lost > 0 && <span className="text-warning">{t('dossier.recovery.unreadable', { count: lost })}</span>}
      {renamed > 0 && <span className="text-warning" data-testid="recovery-renamed">{t('dossier.recovery.renamed', { count: renamed })}</span>}
      {queries && <span>{t('dossier.recovery.queries', { count: of('savedQueries')?.recovered ?? 0 })}</span>}
      {masksLost && <span className="text-warning">{t('dossier.recovery.masksLost')}</span>}
      {(report.journal === 'cut' || report.journal === 'lost') && <span className="text-warning">{t('dossier.recovery.journalLost')}</span>}
    </>
  );
}
