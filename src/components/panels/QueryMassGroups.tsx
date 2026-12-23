import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { groupFound, GROUPS_SHOWN, OWN_GROUP_FIELDS, propertyField, type GroupCounts, type GroupField } from '../../services/dataLakeGroupBy';
import { massPropertyNames, useMassQuery } from '../../services/massQuery';
import { useQueryStore } from '../../stores/queryStore';
import { serializeQuery } from '../../services/query';
import type { QueryNode } from '../../services/query/types';
import { NO_BASE, storageErrorText } from '../../utils/storageErrorText';
import { LakeRecoverLink } from '../common/LakeRecoverLink';

/**
 * The elements a query found on the DataLake grouped by a field chosen
 * (dataLakeGroupBy.ts): its values, the most frequent first, with how many
 * elements carry each one; a value clicked narrows the query to it.
 */

const SELECT = 'w-full px-2 py-1 text-xs rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent';

type State =
  | { phase: 'idle' }
  | { phase: 'indexing'; key: string }
  | { phase: 'done'; key: string; counts: GroupCounts }
  | { phase: 'failed'; key: string; message: string };

export function QueryMassGroups({ dossierId }: { dossierId: string }) {
  const { t, i18n } = useTranslation('panels');
  const fmt = (n: number) => n.toLocaleString(i18n.language);
  const qKey = useMassQuery((s) => s.key);
  const [names, setNames] = useState<string[]>([]);
  const [field, setField] = useState<GroupField | null>(null);
  const [state, setState] = useState<State>({ phase: 'idle' });

  useEffect(() => {
    let live = true;
    void massPropertyNames(dossierId).then((keys) => { if (live) setNames(keys); }).catch(() => {});
    return () => { live = false; };
  }, [dossierId]);

  // Counted again for each query and each field
  const runKey = field && qKey ? `${qKey}|${field.path}` : null;
  useEffect(() => {
    if (!runKey || !field) return;
    let live = true;
    void (async () => {
      try {
        const ids = await useMassQuery.getState().allFoundIds();
        if (ids === null) throw new Error('ids');
        const counts = await groupFound(dossierId, `q|${qKey}|${ids.length}`, ids, field, () => {
          if (live) setState({ phase: 'indexing', key: runKey });
        });
        if (!live) return;
        if (counts === null) throw NO_BASE;
        setState({ phase: 'done', key: runKey, counts });
      } catch (err) {
        if (live) setState({ phase: 'failed', key: runKey, message: storageErrorText(err) });
      }
    })();
    return () => { live = false; };
  }, [runKey, field, dossierId, qKey]);

  // Nothing yet for this query and this field: being counted
  const current = state.phase !== 'idle' && state.key === runKey ? state : runKey ? { phase: 'counting' as const } : null;
  const fields = [...OWN_GROUP_FIELDS, ...names.map(propertyField)];

  // The query narrowed to a value: its conditions AND field = value
  // As text: the group was counted as a query compares text (a number with its text, case aside)
  const narrow = (value: string | number | boolean) => {
    if (!field) return;
    const { currentAst } = useQueryStore.getState();
    const cond: QueryNode = { type: 'condition', field: field.query, operator: 'eq', value: String(value) };
    const ast: QueryNode = currentAst ? { type: 'and', children: [currentAst, cond] } : cond;
    useQueryStore.getState().setText(serializeQuery(ast), { run: true });
  };

  return (
    <div className="px-3 py-2 space-y-1.5 border-b border-border-default text-xs" data-testid="query-mass-groups">
      <select
        className={SELECT}
        value={field?.path ?? ''}
        onChange={(e) => setField(fields.find((f) => f.path === e.target.value) ?? null)}
        aria-label={t('query.mass.groupBy')}
        data-testid="query-mass-group-field"
      >
        <option value="">{t('query.mass.groupBy')}</option>
        {fields.map((f) => <option key={f.path} value={f.path}>{f.query}</option>)}
      </select>
      {current?.phase === 'indexing' ? <p className="text-text-secondary">{t('query.mass.building', { fields: field?.query ?? '' })}</p> : null}
      {current?.phase === 'counting' ? <p className="text-text-secondary">{t('query.mass.grouping')}</p> : null}
      {current?.phase === 'failed' ? <p className="text-error">{t('query.mass.failed', { message: current.message })}</p> : null}
      {current?.phase === 'failed' ? <LakeRecoverLink lake={dossierId} /> : null}
      {current?.phase === 'done' && current.counts.tooMany ? (
        <p className="text-text-secondary" data-testid="query-mass-group-toomany">{t('query.mass.groupTooMany')}</p>
      ) : null}
      {current?.phase === 'done' && !current.counts.tooMany ? (
        <>
          <p className="text-text-secondary" data-testid="query-mass-group-distinct">
            {t('query.mass.groupDistinct', { formatted: fmt(current.counts.distinct) })}
            {current.counts.distinct > GROUPS_SHOWN ? ` · ${t('query.mass.groupShown', { formatted: fmt(GROUPS_SHOWN) })}` : ''}
          </p>
          <ul className="max-h-56 overflow-y-auto">
            {current.counts.groups.map((g) => (
              <li key={`${typeof g.value}:${String(g.value)}`} className="flex items-center gap-2 py-0.5" data-testid="query-mass-group">
                {g.value === null ? (
                  <span className="flex-1 min-w-0 truncate text-text-tertiary">—</span>
                ) : (
                  <button
                    className="flex-1 min-w-0 truncate text-left text-text-primary hover:underline"
                    onClick={() => narrow(g.value as string | number | boolean)}
                    title={t('query.mass.groupNarrow')}
                  >
                    {String(g.value)}
                  </button>
                )}
                <span className="shrink-0 tabular-nums text-text-secondary">{fmt(g.count)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
