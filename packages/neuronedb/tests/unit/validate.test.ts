// Documents vérifiés dans l'onglet avant l'envoi au Worker (src/client/validate.ts) : JSON seulement,
// nombres finis, objets simples (une Date admise), MAX_DOC_DEPTH niveaux ; INVALID avec l'id et le chemin.

import { describe, expect, it } from 'vitest';
import { checkDocs, checkWriteOps, MAX_DOC_DEPTH } from '../../src/client/validate';

const invalid = (f: () => void, message: RegExp) => expect(f).toThrow(expect.objectContaining({ code: 'INVALID', message: expect.stringMatching(message) }));

function nested(levels: number): Record<string, unknown> {
  const doc: Record<string, unknown> = { id: 'n' };
  let cur = doc;
  for (let k = 1; k < levels; k++) {
    const next: Record<string, unknown> = {};
    cur.x = next;
    cur = next;
  }
  return doc;
}

describe('checkDocs', () => {
  it('admet le JSON, une propriété undefined vaut absente', () => {
    expect(() => checkDocs([{ id: 'a', s: 'x', n: -1.5, b: true, z: null, l: [1, 'a', null, { k: [] }], o: { p: { q: 0 } }, u: undefined }, Object.assign(Object.create(null), { id: 'b' })])).not.toThrow();
    expect(() => checkDocs([nested(MAX_DOC_DEPTH)])).not.toThrow();
    // Une Date (un objet avec toJSON) : admise, rangée en texte comme avant ; une date invalide donne null
    expect(() => checkDocs([{ id: 'd', at: new Date(0), bad: new Date(Number.NaN), l: [new Date(5)] }])).not.toThrow();
  });

  it('refuse ce qui n\'est pas du JSON, avec l\'id et le chemin', () => {
    invalid(() => checkDocs([{ id: 'f', a: { b: () => 1 } }]), /id f.*valeur non JSON \(function\) à a\.b/);
    invalid(() => checkDocs([{ id: 'n', l: [1, Number.NaN] }]), /id n.*nombre non fini \(NaN\) à l\[1\]/);
    invalid(() => checkDocs([{ id: 'i', x: Infinity }]), /nombre non fini \(Infinity\) à x/);
    invalid(() => checkDocs([{ id: 'u', l: [1, undefined] }]), /undefined dans une liste à l\[1\]/);
    invalid(() => checkDocs([{ id: 'j', x: { toJSON: () => Number.NaN } }]), /nombre non fini \(NaN\) à x/);
    invalid(() => checkDocs([{ id: 'm', m: new Map() }]), /objet non simple \(Map\)/);
    invalid(() => checkDocs([{ id: 'g', g: 1n }]), /valeur non JSON \(bigint\)/);
    invalid(() => checkDocs([{ id: 's', s: Symbol('x') }]), /valeur non JSON \(symbol\)/);
    invalid(() => checkDocs([nested(MAX_DOC_DEPTH + 1)]), new RegExp(`plus de ${MAX_DOC_DEPTH} niveaux`));
    invalid(() => checkDocs([nested(5000)]), /niveaux/);
    const cycle: Record<string, unknown> = { id: 'c' };
    cycle.self = cycle;
    invalid(() => checkDocs([cycle]), /niveaux/);
    const self = { toJSON() { return self; } };
    invalid(() => checkDocs([{ id: 't', self }]), /niveaux/);
    invalid(() => checkDocs(['x']), /objet JSON attendu/);
    invalid(() => checkDocs({} as never), /Tableau de documents/);
  });

  it('writeMany : documents à écrire et documents attendus', () => {
    expect(() => checkWriteOps([{ collection: 'c', put: [{ id: 'a' }], expect: [{ id: 'a', doc: null }, { id: 'b', doc: { id: 'b', n: 1 } }], delete: ['x'] }])).not.toThrow();
    invalid(() => checkWriteOps([{ collection: 'c', put: [{ id: 'a', n: Number.NaN }] }]), /id a/);
    invalid(() => checkWriteOps([{ collection: 'c', expect: [{ id: 'b', doc: { id: 'b', f: () => 0 } as never }] }]), /id b/);
  });
});
