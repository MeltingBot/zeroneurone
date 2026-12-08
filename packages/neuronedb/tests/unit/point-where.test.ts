// Index de points filtré (format 10) : seuls les documents dont un champ vaut un texte y entrent, dans le
// delta, les segments, après compaction, et en chargement en masse ; le filtre survit à la réouverture.

import { describe, expect, it } from 'vitest';
import { Engine } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const ALL = { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 };
const count = async (db: Engine, name: string) => (await db.gridCount('e', name, ALL, { cols: 1, rows: 1 })).total;

describe('index de points filtré (where)', () => {
  it('ne compte que les documents du filtre, partout où ils sont lus', async () => {
    const dir = new MemoryDir();
    let db = await Engine.open(dir, { bulkChunkDocs: 400 });
    await db.ensureCollection('e');
    await db.ensurePointIndex('e', 'tous', { x: 'x', y: 'y' });
    await db.ensurePointIndex('e', 'relais', { x: 'x', y: 'y', where: { path: 'kind', equals: 'Relais' } });
    const load = await db.bulkLoad('e');
    // 1 000 documents, un sur quatre « Relais » ; trois lots puis une fusion
    await load.add(Array.from({ length: 1000 }, (_, i) => ({ id: `d${String(i).padStart(4, '0')}`, x: i, y: i % 10, kind: i % 4 === 0 ? 'Relais' : 'Site' })));
    await load.commit();
    expect(await count(db, 'tous')).toBe(1000);
    expect(await count(db, 'relais')).toBe(250);
    // Dans le delta : un Relais de plus, un Relais devenu Site, un document sans coordonnées
    await db.putMany('e', [{ id: 'n1', x: 5, y: 5, kind: 'Relais' }, { id: 'd0000', x: 0, y: 0, kind: 'Site' }, { id: 'n2', kind: 'Relais' }]);
    expect(await count(db, 'relais')).toBe(250);
    const box = await db.inBox('e', 'relais', ALL, { limit: 1000 });
    expect(box.docs.every((d) => d.kind === 'Relais')).toBe(true);
    expect(box.docs).toHaveLength(250);
    // Vidé puis compacté : toujours les mêmes
    await db.flush();
    await db.compact('e');
    expect(await count(db, 'relais')).toBe(250);
    // Rouverte : le filtre est gardé dans la déclaration
    db.close();
    db = await Engine.open(dir);
    expect(await count(db, 'relais')).toBe(250);
    expect(db.collections()[0]!.indexes.find((x) => x.kind === 'point' && x.name === 'relais')).toMatchObject({ where: { path: 'kind', equals: 'Relais' } });
    // Déclaré sur une collection déjà remplie : construit sur ses documents
    await db.ensurePointIndex('e', 'sites', { x: 'x', y: 'y', where: { path: 'kind', equals: 'Site' } });
    expect(await count(db, 'sites')).toBe(751);
    await expect(db.ensurePointIndex('e', 'mauvais', { x: 'x', y: 'y', where: { path: 'kind' } as never })).rejects.toMatchObject({ code: 'INVALID' });
    // Retiré par son nom : les autres restent
    expect(await db.dropIndex('e', 'relais', { kind: 'point' })).toBe(true);
    expect(await db.dropIndex('e', 'relais', { kind: 'point' })).toBe(false);
    await expect(count(db, 'relais')).rejects.toMatchObject({ code: 'INVALID' });
    expect(await count(db, 'sites')).toBe(751);
    db.close();
  });
});
