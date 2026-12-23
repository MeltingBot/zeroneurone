// Sonde : combien de fichiers OPFS un Worker peut garder ouverts en accès synchrone (createSyncAccessHandle),
// et en combien de temps, un par un ou par paquets ouverts en parallèle (`batch`). Les fichiers sont créés
// d'abord (temps à part), puis ouverts jusqu'au premier refus (ou `max`) ; tout est fermé et supprimé ensuite.
self.onmessage = async (ev) => {
  const { max, batch } = ev.data;
  const root = await navigator.storage.getDirectory();
  await root.removeEntry('sonde-handles', { recursive: true }).catch(() => {});
  const dir = await root.getDirectoryHandle('sonde-handles', { create: true });
  let t0 = performance.now();
  const files = [];
  for (let i = 0; i < max; i++) files.push(await dir.getFileHandle(`f${i}`, { create: true }));
  const createMs = Math.round(performance.now() - t0);
  const handles = [];
  let error = null;
  t0 = performance.now();
  try {
    for (let i = 0; i < max; i += batch) handles.push(...(await Promise.all(files.slice(i, i + batch).map((f) => f.createSyncAccessHandle()))));
  } catch (e) {
    error = `${e.name}: ${e.message}`;
  }
  const openMs = Math.round(performance.now() - t0);
  for (const h of handles) h.close();
  await root.removeEntry('sonde-handles', { recursive: true }).catch(() => {});
  self.postMessage({ opened: handles.length, max, batch, error, createMs, openMs, perOpenMs: +(openMs / Math.max(1, handles.length)).toFixed(2) });
};
