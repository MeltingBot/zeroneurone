// Essai du paquet construit (dist/), comme un hôte l'importerait : toute l'API publique, avec clé.
import { NeuroneDB } from '/dist/index.js';

const check = (cond, what) => {
  if (!cond) throw new Error(`échec : ${what}`);
};
const key = crypto.getRandomValues(new Uint8Array(32));
// Comparaison indépendante de l'ordre des champs (non garanti à la relecture).
const canon = (d) => JSON.stringify(Object.fromEntries(Object.entries(d ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))));
try {
  const name = `api-${Date.now()}`;
  let db = await NeuroneDB.open({ name, key });
  await db.ensureCollection('liens', { edges: { from: 'source', to: 'cible', at: 'date' } });
  await db.ensureIndex('liens', 'nature', { fold: true });
  await db.putMany('liens', [
    { id: 'l1', source: 'A', cible: 'B', nature: 'Famille', date: 1000 },
    { id: 'l2', source: 'B', cible: 'C', nature: 'travail' },
    { id: 'l3', source: 'C', cible: 'D', nature: 'famille', date: 3000 },
  ]);
  await db.ensureCollection('elements');
  await db.ensurePointIndex('elements', 'canevas', { x: 'position.x', y: 'position.y' });
  await db.ensureIntervalIndex('elements', 'chrono', { start: 'debut', end: 'fin' });
  await db.ensureTextIndex('elements', 'texte', ['label']);
  await db.putMany('elements', [
    { id: 'e1', label: 'Émilie Dupont', position: { x: 10, y: -5 }, debut: 100, fin: 200 },
    { id: 'e2', label: 'Société Durand', position: { x: 900, y: 900 }, debut: 500 },
    { id: 'e3', label: 'Zoé' },
  ]);
  const verify = async () => {
    check(canon(await db.get('liens', 'l1')) === canon({ id: 'l1', nature: 'Famille', source: 'A', cible: 'B', date: 1000 }), 'get');
    check((await db.adjacent('liens', ['B'])).length === 2, 'adjacent');
    check(JSON.stringify(await db.path('liens', 'A', 'D')) === JSON.stringify(['A', 'B', 'C', 'D']), 'path');
    check(JSON.stringify((await db.find('liens', { where: { nature: 'FAMILLE' } })).docs.map((d) => d.id)) === '["l1","l3"]', 'find replié');
    check(JSON.stringify((await db.findIds('liens', { where: { nature: { in: ['famille', 'inconnue'] } } })).ids) === '["l1","l3"]', 'findIds in');
    check((await db.count('liens', { where: { nature: 'Famille' } })) === 2, 'count');
    check(JSON.stringify((await db.inBox('elements', 'canevas', { minX: 0, minY: -10, maxX: 100, maxY: 0 })).docs.map((d) => d.id)) === '["e1"]', 'inBox');
    check(JSON.stringify(await db.extent('elements', 'canevas')) === '{"minX":10,"minY":-5,"maxX":900,"maxY":900}', 'extent');
    check(JSON.stringify((await db.inWindow('elements', 'chrono', [150, 600])).docs.map((d) => d.id)) === '["e1","e2"]', 'inWindow');
    check(JSON.stringify((await db.search('elements', 'texte', 'emilie dup')).docs.map((d) => d.id)) === '["e1"]', 'search');
    check(JSON.stringify(await db.edgesBetween('liens', 'B', 'A')) === '{"edges":[{"id":"l1","at":1000}],"next":null}', 'edgesBetween');
    check(JSON.stringify(await db.edgesBetween('liens', 'C', 'B', { limit: 1 })) === '{"edges":[{"id":"l2","at":null}],"next":null}', 'edgesBetween sans date');
  };
  await verify();
  await db.flush();
  await db.compact('liens');
  await verify();
  // Écriture conditionnelle : écrite si le document attendu est tel que lu, CONFLICT sinon (rien d'écrit)
  const zoe = await db.get('elements', 'e3');
  await db.writeMany([{ collection: 'elements', put: [{ ...zoe, label: 'Zoé B.' }], expect: [{ id: 'e3', doc: zoe }] }]);
  const stale = await db.writeMany([{ collection: 'elements', put: [{ ...zoe, label: 'Zoé C.' }], expect: [{ id: 'e3', doc: zoe }] }]).then(
    () => null,
    (e) => `${e.code}:${JSON.stringify(e.info?.ids)}`,
  );
  check(stale === 'CONFLICT:["e3"]' && (await db.get('elements', 'e3')).label === 'Zoé B.', `écriture conditionnelle : ${stale}`);
  await db.putMany('elements', [zoe]);
  await db.close();
  db = await NeuroneDB.open({ name, key });
  await verify();
  await db.close();
  let wrong = 'acceptée';
  try {
    await NeuroneDB.open({ name, key: new Uint8Array(32) });
  } catch (e) {
    wrong = e.code;
  }
  check(wrong === 'WRONG_KEY', `mauvaise clé : ${wrong}`);
  // Abonnement : résultat initial, écritures groupées, désabonnement.
  db = await NeuroneDB.open({ name, key });
  await db.ensureCollection('suivi');
  await db.ensureIndex('suivi', 'etat');
  const seen = [];
  let wake = () => {};
  const stop = await db.subscribe({ op: 'find', collection: 'suivi', where: { etat: 'ouvert' } }, (r) => {
    seen.push(r.docs.map((d) => d.id));
    wake();
  });
  check(seen.length === 1 && seen[0].length === 0, `abonnement initial : ${JSON.stringify(seen)}`);
  const settled = new Promise((r) => (wake = () => seen[seen.length - 1].length === 3 && r()));
  await Promise.all([1, 2, 3].map((i) => db.putMany('suivi', [{ id: `s${i}`, etat: 'ouvert' }])));
  await Promise.race([settled, new Promise((_, no) => setTimeout(() => no(new Error(`abonnement : ${JSON.stringify(seen)}`)), 5000))]);
  check(seen.length <= 4 && JSON.stringify(seen[seen.length - 1]) === '["s1","s2","s3"]', `abonnement : ${JSON.stringify(seen)}`);
  await stop();
  const count = seen.length;
  await db.putMany('suivi', [{ id: 's4', etat: 'ouvert' }]);
  await db.find('suivi', { where: { etat: 'ouvert' } }); // laisse passer une éventuelle notification
  check(seen.length === count, 'désabonné : plus de notification');
  await db.close();
  // Export en flux et déclarations.
  db = await NeuroneDB.open({ name, key });
  const exported = [];
  for await (const docs of db.exportCollection('liens', { batch: 2 })) exported.push(...docs);
  const viaGet = await db.getMany('liens', exported.map((d) => d.id));
  check(exported.length > 0 && exported.every((d, i) => canon(d) === canon(viaGet[i])), `export : ${exported.length} documents`);
  check(exported.every((d, i) => i === 0 || exported[i - 1].id < d.id), 'export dans l’ordre des ids');
  // Export cohérent : des écritures entre deux lots n'y apparaissent pas.
  await db.putMany('suivi', Array.from({ length: 30 }, (_, i) => ({ id: `x${String(i).padStart(2, '0')}` })));
  const before = (await db.scan('suivi', { limit: 1000 })).docs.map((d) => d.id);
  const during = [];
  let n = 0;
  for await (const docs of db.exportCollection('suivi', { batch: 7 })) {
    during.push(...docs.map((d) => d.id));
    await db.putMany('suivi', [{ id: `y${n}` }]);
    await db.deleteMany('suivi', [before[n++]]);
    await db.flush();
  }
  check(JSON.stringify(during) === JSON.stringify(before), `export cohérent : ${during.length} contre ${before.length}`);
  const decl = await db.collections();
  check(decl.some((c) => c.name === 'liens' && c.edges?.from === 'source' && c.indexes.some((x) => x.kind === 'field' && x.path === 'nature')), `collections : ${JSON.stringify(decl)}`);
  await db.close();
  // Copie brute sous un autre nom : base fermée exigée, cible neuve, la copie s'ouvre avec la même clé.
  const copied = await NeuroneDB.copy(name, `${name}-copie`);
  check(copied.files > 0 && copied.bytes > 0, `copie : ${JSON.stringify(copied)}`);
  db = await NeuroneDB.open({ name: `${name}-copie`, key });
  await verify();
  let code = 'acceptée';
  try {
    await NeuroneDB.copy(`${name}-copie`, `${name}-autre`); // source ouverte
  } catch (e) {
    code = e.code;
  }
  check(code === 'BUSY', `copie d'une base ouverte : ${code}`);
  await db.close();
  code = 'acceptée';
  try {
    await NeuroneDB.copy(name, `${name}-copie`); // cible existante
  } catch (e) {
    code = e.code;
  }
  check(code === 'INVALID', `copie sur une base existante : ${code}`);
  // Lister et supprimer des bases.
  let names = (await NeuroneDB.list()).map((b) => b.name);
  check(names.includes(name) && names.includes(`${name}-copie`), `list : ${JSON.stringify(names)}`);
  check((await NeuroneDB.list()).find((b) => b.name === name).bytes > 0, 'list : taille');
  db = await NeuroneDB.open({ name, key });
  code = 'acceptée';
  try {
    await NeuroneDB.delete(name); // base ouverte
  } catch (e) {
    code = e.code;
  }
  check(code === 'BUSY', `suppression d'une base ouverte : ${code}`);
  await db.close();
  check((await NeuroneDB.delete(name)) === true, 'suppression');
  names = (await NeuroneDB.list()).map((b) => b.name);
  check(!names.includes(name) && names.includes(`${name}-copie`), `après suppression : ${JSON.stringify(names)}`);
  check((await NeuroneDB.delete(name)) === false, 'seconde suppression');
  db = await NeuroneDB.open({ name: `${name}-copie`, key });
  await verify();
  await db.close();
  check((await NeuroneDB.delete(`${name}-copie`)) === true, 'suppression de la copie');
  // Pendant une opération longue (validation d'un chargement de plusieurs lots, donc une fusion), une
  // lecture arrivée avant toute écriture est servie à un point de pause, avant la fin de la validation
  // (avant la publication si un lot ou une fusion des auxiliaires est encore en cours : le document n'est
  // pas encore visible ; après, il l'est) ; une lecture arrivée après une écriture attend celle-ci, qui
  // attend la validation.
  const big = `${name}-pause`;
  db = await NeuroneDB.open({ name: big, key, bulkChunkDocs: 4000 });
  await db.ensureCollection('masse');
  await db.ensureIndex('masse', 'k');
  const load = await db.bulkLoad('masse');
  for (let s = 0; s < 40_000; s += 4000) await load.add(Array.from({ length: 4000 }, (_, i) => ({ id: `m${String(s + i).padStart(6, '0')}`, k: (s + i) % 5, texte: `ligne ${s + i}` })));
  const order = [];
  const committed = load.commit().then(() => order.push('commit'));
  const read = db.get('masse', 'm000123').then((d) => (order.push('lecture'), d));
  const write = db.putMany('masse', [{ id: 'm000123', k: 9 }]).then(() => order.push('écriture'));
  const after = db.get('masse', 'm000123').then((d) => (order.push('lecture après'), d));
  const [, readDuring, , readAfter] = await Promise.all([committed, read, write, after]);
  check(order.join(',') === 'lecture,commit,écriture,lecture après', `ordre pendant la validation : ${order.join(',')}`);
  check(((readDuring ?? null) === null || readDuring.k === 3) && readAfter?.k === 9, `valeurs lues : ${readDuring?.k}, ${readAfter?.k}`);
  // Avancement d'un index construit après coup (relayé par le Worker) : monotone, jusqu'au total des segments
  const built = [];
  await db.ensurePointIndex('masse', 'tard', { x: 'k', y: 'k', where: { path: 'texte', equals: 'ligne 1' }, onProgress: (p) => built.push(p) });
  const lastBuilt = built[built.length - 1];
  check(built.length > 0 && built.every((p) => p.step === 'build' && p.total === 40_000), `avancement de l'index : ${JSON.stringify(built.slice(0, 2))}`);
  check(built.every((p, i) => i === 0 || p.done >= built[i - 1].done) && lastBuilt.done === 40_000, `avancement monotone, final : ${lastBuilt?.done}`);
  built.length = 0;
  await db.ensurePointIndex('masse', 'tard', { x: 'k', y: 'k', where: { path: 'texte', equals: 'ligne 1' }, onProgress: (p) => built.push(p) });
  check(built.length === 0, 'index déjà déclaré : aucun avancement');
  await db.close();
  check((await NeuroneDB.delete(big)) === true, 'suppression de la base de la pause');
  // Motif à retour arrière exponentiel (`(a+)+$` sur des textes qui ne le satisfont pas) : évalué en temps
  // linéaire dans le Worker, il répond vite au lieu de bloquer la page ; une référence arrière est refusée.
  // Documents qui ne sont pas du JSON : refusés dans l'onglet (INVALID), avant tout envoi au Worker.
  const guard = `${name}-garde`;
  db = await NeuroneDB.open({ name: guard, key });
  await db.ensureCollection('t');
  await db.putMany('t', Array.from({ length: 2000 }, (_, i) => ({ id: `t${i}`, txt: 'a'.repeat(60) + 'z' })));
  const t0 = performance.now();
  const hits = await db.query('t', { path: 'txt', op: 'regex', value: '(a+)+$' });
  check(hits.ids.length === 0 && performance.now() - t0 < 10_000, `regex à retour arrière : ${hits.ids.length} ids en ${Math.round(performance.now() - t0)} ms`);
  check((await db.query('t', { path: 'txt', op: 'regex', value: 'a{60}z$' }, { limit: 5000 })).ids.length === 2000, 'regex linéaire : réponses');
  const codeOf = (p) => p.then(() => 'ok', (e) => e.code ?? String(e));
  check((await codeOf(db.query('t', { path: 'txt', op: 'regex', value: '(a)\\1' }))) === 'INVALID', 'référence arrière refusée');
  let deep = { id: 'deep' };
  for (let k = 0, cur = deep; k < 5000; k++) cur = cur.x = {};
  const load2 = await db.bulkLoad('u');
  for (const [what, p] of [
    ['fonction (putMany)', db.putMany('t', [{ id: 'f', f: () => 1 }])],
    ['NaN (putMany)', db.putMany('t', [{ id: 'n', n: Number.NaN }])],
    ['5 000 niveaux (putMany)', db.putMany('t', [deep])],
    ['fonction (writeMany)', db.writeMany([{ collection: 't', put: [{ id: 'f', f: () => 1 }] }])],
    ['fonction (bulkLoad)', load2.add([{ id: 'f', f: () => 1 }])],
  ]) check((await codeOf(p)) === 'INVALID', `document refusé : ${what}`);
  await load2.abort();
  check((await db.get('t', 'f')) === null && (await db.get('t', 'n')) === null, 'rien écrit');
  await db.close();
  check((await NeuroneDB.delete(guard)) === true, 'suppression de la base de garde');
  window.__result = { ok: true };
} catch (e) {
  window.__result = { ok: false, message: String(e), stack: e.stack };
}
