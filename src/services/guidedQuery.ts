import { create } from 'zustand';
import { IMPORTED_LINKS } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import type { QueryCondition, QueryNode } from './query/types';

/**
 * The guided search of the DataLake (the query panel's « Guided » mode): four
 * blocks, What, Who, Where, When, filled in any order, often from the views
 * (a point clicked on the map, a zone drawn on it, the element open in the
 * DataLake panel, the window of the temporal bar). They make a ZNQuery
 * (guidedAst), run on the DataLake as any other, shown as text and copied.
 */

export type GuidedWhat = { kind: 'elements'; tag: string | null } | { kind: 'links'; type: string | null };
export type GuidedDirection = 'out' | 'in' | 'both';
export type GuidedWhere =
  | { kind: 'point'; lat: number; lng: number; radiusM: number }
  | { kind: 'zone'; ring: [number, number][] };

export interface GuidedState {
  what: GuidedWhat;
  /** An element of the DataLake, by its label */
  who: string | null;
  direction: GuidedDirection;
  where: GuidedWhere | null;
  /** Links: their margin of time around a position of their device (minutes) */
  marginMin: number;
  /** Days (YYYY-MM-DD), both included; null: open */
  from: string | null;
  to: string | null;
}

export const GUIDED_EMPTY: GuidedState = { what: { kind: 'links', type: null }, who: null, direction: 'both', where: null, marginMin: 10, from: null, to: null };

const cond = (field: string, operator: QueryCondition['operator'], value: QueryCondition['value']): QueryCondition => ({ type: 'condition', field, operator, value });

/** The day after a YYYY-MM-DD day, as a Date (the end of a period, excluded). */
function dayAfter(day: string): Date {
  const d = new Date(`${day}T00:00:00`);
  d.setDate(d.getDate() + 1);
  return d;
}

/** The ZNQuery of the blocks; null while nothing is chosen (links of every type, nobody, nowhere, never: nothing run). */
export function guidedAst(s: GuidedState): QueryNode | null {
  const parts: QueryNode[] = [];
  const links = s.what.kind === 'links';
  if (links && s.what.kind === 'links' && !s.what.type && !s.who && !s.where && !s.from && !s.to) return null;
  if (links) {
    parts.push(cond('type', 'eq', 'link'));
    if (s.what.kind === 'links' && s.what.type) parts.push(cond('label', 'eq', s.what.type));
  } else if (s.what.kind === 'elements' && s.what.tag) {
    parts.push(cond('tag', 'eq', s.what.tag));
  }
  if (s.who) {
    if (links) {
      const from = cond('from.label', 'eq', s.who);
      const to = cond('to.label', 'eq', s.who);
      parts.push(s.direction === 'out' ? from : s.direction === 'in' ? to : { type: 'or', children: [from, to] });
    } else {
      // The elements linked to it
      parts.push({ type: 'within', hops: 1, target: cond('label', 'eq', s.who) });
    }
  }
  if (s.where) {
    const margin = links ? `,${s.marginMin}` : '';
    // Degrees to 6 decimals (about 10 cm): enough, and readable
    const r = (v: number) => Math.round(v * 1e6) / 1e6;
    if (s.where.kind === 'point') parts.push(cond('geo', 'near', `${r(s.where.lat)},${r(s.where.lng)},${s.where.radiusM / 1000}${margin}`));
    else parts.push(cond('geo', 'inside', `${s.where.ring.map(([lat, lng]) => `${r(lat)} ${r(lng)}`).join(';')}${links ? `|${s.marginMin}` : ''}`));
  }
  if (s.from) parts.push(cond('date', 'gte', new Date(`${s.from}T00:00:00`)));
  if (s.to) parts.push(cond('date', 'lt', dayAfter(s.to)));
  if (parts.length === 0) return null;
  return parts.length === 1 ? parts[0]! : { type: 'and', children: parts };
}

interface GuidedStore extends GuidedState {
  /** The next click on the map places the point of Where */
  picking: boolean;
  set: (patch: Partial<GuidedState & { picking: boolean }>) => void;
  reset: () => void;
}

/** The point of Where placed where the map was clicked (radius kept, 500 m the first time); the picking ends. */
export function placeGuidedPoint(lat: number, lng: number): void {
  const { where, set } = useGuidedQuery.getState();
  set({ where: { kind: 'point', lat, lng, radiusM: where?.kind === 'point' ? where.radiusM : 500 }, picking: false });
}

export const useGuidedQuery = create<GuidedStore>((set) => ({
  ...GUIDED_EMPTY,
  picking: false,
  set: (patch) => set(patch),
  reset: () => set({ ...GUIDED_EMPTY, picking: false }),
}));

/** Links read at most to name the types of the DataLake's links. */
const TYPES_SAMPLE = 5000;

/** The types of the DataLake's links (a sample of them), the most frequent first. */
export async function dataLakeLinkTypes(base: Pick<NeuroneDBHandle, 'scan' | 'collections'>): Promise<string[]> {
  if (!(await base.collections()).some((c) => c.name === IMPORTED_LINKS)) return [];
  const counts = new Map<string, number>();
  const { docs } = await base.scan(IMPORTED_LINKS, { limit: TYPES_SAMPLE });
  for (const d of docs) if (typeof d.type === 'string' && d.type !== '') counts.set(d.type, (counts.get(d.type) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
}
