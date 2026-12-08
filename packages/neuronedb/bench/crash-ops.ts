// Banc de crash du moteur : suite d'opérations déterministe et modèle logique, partagés par la page
// d'écriture et la vérification. L'opération i ne dépend que de i et de l'état après les i premières.

import { createRng, randInt } from '../generator/rng';
import type { Doc } from '../src/index';

export const BASE_DOCS = 20_000;
const NODES = 3000;

export type Op = { kind: 'put'; docs: Doc[] } | { kind: 'delete'; ids: string[] } | { kind: 'compact' };

function edge(rng: () => number, id: string): Doc {
  const d: Doc = { id, from: `n${randInt(rng, NODES)}`, to: `n${randInt(rng, NODES)}`, kind: ['a', 'b', 'c'][randInt(rng, 3)]!, v: randInt(rng, 1000) };
  if (randInt(rng, 8) !== 0) d.at = 1_700_000_000_000 + 1000 * randInt(rng, 1e6); // une arête sur huit sans date
  return d;
}

export function baseDocs(): Doc[] {
  const rng = createRng('crash', 'base');
  return Array.from({ length: BASE_DOCS }, (_, i) => edge(rng, `b${String(i).padStart(5, '0')}`));
}

export class Model {
  readonly docs = new Map<string, Doc>();
  /** Tous les ids jamais écrits (pour relire aussi les supprimés). */
  readonly everIds = new Set<string>();

  constructor(base: Doc[]) {
    for (const d of base) this.put(d);
  }

  private put(d: Doc): void {
    this.docs.set(d.id, d);
    this.everIds.add(d.id);
  }

  apply(op: Op): void {
    if (op.kind === 'put') for (const d of op.docs) this.put(d);
    else if (op.kind === 'delete') for (const id of op.ids) this.docs.delete(id);
  }

  clone(): Model {
    const m = new Model([]);
    for (const [k, v] of this.docs) m.docs.set(k, v);
    for (const id of this.everIds) m.everIds.add(id);
    return m;
  }
}

/** Opération i : écritures (nouveaux documents et retouches), suppressions, et une compaction de temps en temps. */
export function opAt(i: number, model: Model): Op {
  if (i % 40 === 39) return { kind: 'compact' };
  const rng = createRng('crash', `op-${i}`);
  const ids = [...model.docs.keys()];
  if (i % 3 === 2) return { kind: 'delete', ids: Array.from({ length: 60 }, () => ids[randInt(rng, ids.length)]!) };
  return {
    kind: 'put',
    docs: [...Array.from({ length: 200 }, (_, j) => edge(rng, `w${i}-${j}`)), ...Array.from({ length: 100 }, () => edge(rng, ids[randInt(rng, ids.length)]!))],
  };
}

/** Modèle après les n premières opérations. */
export function modelAfter(n: number): Model {
  const m = new Model(baseDocs());
  for (let i = 0; i < n; i++) m.apply(opAt(i, m));
  return m;
}
