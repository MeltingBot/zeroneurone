// Lecture Parquet depuis le paquet construit (dist/parquet.js), comme un hôte l'importerait : fichiers
// écrits par pyarrow (zstd, gzip), lus en Blob par tranches, rangés dans une base chiffrée, relus.
import { NeuroneDB } from '/dist/index.js';
import { parquetInfo, parquetRows } from '/dist/parquet.js';

// Comparaison indépendante de l'ordre des champs (non garanti à la relecture), à toute profondeur.
const canon = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const check = (cond, what) => {
  if (!cond) throw new Error(`échec : ${what}`);
};
try {
  for (const codec of ['zstd', 'gzip']) {
    const blob = await (await fetch(`/parquet/mixed-${codec}.parquet`)).blob();
    const info = await parquetInfo(blob);
    check(info.rows === 300 && info.rowGroups === 3 && info.codecs.join() === codec.toUpperCase(), `${codec} : ${JSON.stringify(info)}`);
    const rows = [];
    for await (const b of parquetRows(blob, { batchRows: 100 })) rows.push(...b.rows);
    check(rows.length === 300, `${codec} : ${rows.length} lignes`);
    check(rows[1].big === '1152921504606846977' && rows[0].at === '2026-01-01T00:00:00.000Z' && rows[0].day === '2026-03-01', `${codec} : valeurs ${JSON.stringify(rows[1])}`);
    check(rows[0].place.lat === 45 && rows[0].tags.join() === 't0,u0' && rows[0].raw === 'AAEC', `${codec} : imbrications ${JSON.stringify(rows[0])}`);
    const name = `parquet-${codec}-${Date.now()}`;
    const db = await NeuroneDB.open({ name, key: crypto.getRandomValues(new Uint8Array(32)) });
    const load = await db.bulkLoad('p');
    await load.add(rows);
    await load.commit();
    const back = await db.get('p', 'r0201');
    check(canon(back) === canon(rows[201]), `${codec} : relu ${JSON.stringify(back)}`);
    await db.close();
    await NeuroneDB.delete(name);
  }
  // Compression refusée : erreur typée, le codec nommé
  const brotli = await (await fetch('/parquet/brotli.parquet')).blob();
  let refused = null;
  try {
    for await (const _ of parquetRows(brotli)) void _;
  } catch (e) {
    refused = e;
  }
  check(refused && refused.code === 'INVALID' && refused.message.includes('BROTLI'), `brotli : ${refused}`);
  window.__result = { ok: true };
} catch (e) {
  window.__result = { ok: false, message: String(e), stack: e.stack };
}
