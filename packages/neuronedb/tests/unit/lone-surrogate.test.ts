// Une chaîne qui garde une demi-paire de substitution isolée (un emoji coupé par un slice) : les clés
// d'index et les ids partent sur disque en UTF-8, où la demi-paire devient U+FFFD. Le moteur la remplace
// par U+FFFD dès l'écriture, dans les documents comme dans les valeurs cherchées. Tout ce qu'on lit est
// alors identique avant le vidage, après lui et après réouverture, et une recherche faite avec la chaîne
// d'origine retrouve toujours le document.
import { describe, expect, it } from 'vitest';
import { DEFAULT_EDGE_FIELDS } from '../../src/shared';
import { Engine } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const HALF = 'ab\ud83d'; // demi-paire haute en fin de chaîne
const LOW = '\ude00cd'; // demi-paire basse en tête
const ID = 'x\ud83d';
const BOX = { minX: -10, minY: -10, maxX: 10, maxY: 10 };
const CLEAN = (s: string) => s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '�');

async function observe(db: Engine) {
  const ids = (r: { docs: { id: string }[] }) => r.docs.map((d) => d.id);
  return {
    get: await db.get('c', ID),
    getClean: await db.get('c', CLEAN(ID)),
    getMany: await db.getMany('c', [ID, 'y']),
    find: ids(await db.find('c', { where: { g: HALF } })),
    findLow: ids(await db.find('c', { where: { g: LOW } })),
    findTag: ids(await db.find('c', { where: { tags: HALF } })),
    findIds: (await db.findIds('c', { where: { g: HALF } })).ids,
    count: await db.count('c', { where: { g: HALF } }),
    query: (await db.query('c', { path: 'g', op: 'eq', value: HALF })).ids,
    queryId: (await db.query('c', { path: 'id', op: 'in', value: [ID] })).ids,
    countBy: (await db.countBy('c', 'g')).groups,
    scan: (await db.scan('c', { limit: 100 })).docs,
    neighbors: await db.neighbors('e', HALF),
    neighborsBack: await db.neighbors('e', 'b'),
    contacts: (await db.contacts('e', HALF)).contacts.map((c) => c.id),
    path: await db.path('e', HALF, 'b'),
    edgesBetween: (await db.edgesBetween('e', HALF, 'b')).edges.map((e) => e.id),
    inBox: ids(await db.inBox('c', 'pts', BOX)),
    inBoxSet: ids(await db.inBox('c', 'all', BOX, { idSet: db.idSet([ID]) })),
  };
}

describe('demi-paire de substitution isolée', () => {
  for (const key of [null, new Uint8Array(32).fill(3)]) {
    it(`${key ? 'chiffrée' : 'en clair'} : mêmes lectures avant le vidage, après lui et après réouverture`, async () => {
      const dir = new MemoryDir();
      let db = await Engine.open(dir, { key });
      await db.ensureCollection('c');
      await db.ensureIndex('c', 'g');
      await db.ensureIndex('c', 'tags');
      await db.ensurePointIndex('c', 'pts', { x: 'x', y: 'y', where: { path: 'g', equals: HALF } }); // un index par valeur
      await db.ensurePointIndex('c', 'all', { x: 'x', y: 'y' });
      await db.ensureCollection('e', { edges: DEFAULT_EDGE_FIELDS });
      await db.putMany('c', [
        { id: ID, g: HALF, tags: [HALF, 'ok'], p: { n: LOW }, x: 1, y: 1 },
        { id: 'y', g: LOW, tags: [], emoji: 'é😀', x: 2, y: 2 },
      ]);
      await db.putMany('e', [{ id: 'l1', from: HALF, to: 'b', at: 1 }]);

      const before = await observe(db);
      expect(before.get).toEqual({ id: CLEAN(ID), g: CLEAN(HALF), tags: [CLEAN(HALF), 'ok'], p: { n: CLEAN(LOW) }, x: 1, y: 1 });
      expect(before.getClean).toEqual(before.get);
      expect(before.getMany).toEqual([before.get, { id: 'y', g: CLEAN(LOW), tags: [], emoji: 'é😀', x: 2, y: 2 }]);
      expect(before.find).toEqual([CLEAN(ID)]);
      expect(before.findLow).toEqual(['y']);
      expect(before.findTag).toEqual([CLEAN(ID)]);
      expect(before.count).toBe(1);
      expect(before.queryId).toEqual([CLEAN(ID)]);
      expect(before.neighbors).toEqual(['b']);
      expect(before.neighborsBack).toEqual([CLEAN(HALF)]);
      expect(before.contacts).toEqual(['b']);
      expect(before.path).toEqual([CLEAN(HALF), 'b']);
      expect(before.edgesBetween).toEqual(['l1']);
      expect(before.inBox).toEqual([CLEAN(ID)]);
      expect(before.inBoxSet).toEqual([CLEAN(ID)]);

      await db.flush();
      expect(await observe(db)).toEqual(before);
      db.close();

      db = await Engine.open(dir, { key });
      expect(await observe(db)).toEqual(before);
      // Une suppression par l'id d'origine retire le document
      await db.deleteMany('c', [ID]);
      expect(await db.get('c', CLEAN(ID))).toBeNull();
      db.close();
    });
  }

  it('chargement en masse : documents nettoyés, retrouvés par la chaîne d’origine', async () => {
    const dir = new MemoryDir();
    let db = await Engine.open(dir);
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'g');
    const l = await db.bulkLoad('c');
    await l.add([{ id: ID, g: HALF }, { id: 'y', g: 'ok' }]);
    await l.commit();
    expect(await db.get('c', ID)).toEqual({ id: CLEAN(ID), g: CLEAN(HALF) });
    expect((await db.findIds('c', { where: { g: HALF } })).ids).toEqual([CLEAN(ID)]);
    db.close();
    db = await Engine.open(dir);
    expect((await db.findIds('c', { where: { g: HALF } })).ids).toEqual([CLEAN(ID)]);
    db.close();
  });

  it('un antislash du texte, les paires valides et les clés d’objet', async () => {
    const db = await Engine.open(new MemoryDir());
    const literal = 'chemin \\ud83d et \\\\ud83d'; // un antislash suivi de « ud83d », pas une demi-paire
    await db.putMany('c', [{ id: 'a', t: literal, e: '😀', [`k${HALF}`]: 1 }]);
    await db.flush();
    expect(await db.get('c', 'a')).toEqual({ id: 'a', t: literal, e: '😀', [`k${CLEAN(HALF)}`]: 1 });
    db.close();
  });

  it('une écriture conditionnelle attend le document tel que l’appelant l’a écrit', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.putMany('c', [{ id: ID, g: HALF }]);
    await db.writeMany([{ collection: 'c', put: [{ id: ID, g: 'neuf' }], expect: [{ id: ID, doc: { id: ID, g: HALF } }] }]);
    expect(await db.get('c', ID)).toEqual({ id: CLEAN(ID), g: 'neuf' });
    db.close();
  });
});
