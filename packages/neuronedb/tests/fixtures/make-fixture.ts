// Fige une base de référence au format courant : npx tsx tests/fixtures/make-fixture.ts
// Écrit tests/fixtures/format-<n>/{clair,cle}/ (les fichiers de la base, tels quels) et expected.json
// (résultats de queryAll). À lancer une fois par format, au moment où il change : les bases figées des
// formats précédents ne sont jamais régénérées, elles servent à vérifier leur lecture et leur migration
// (le format 9 est le premier gardé : src/storage/migrations.ts).

import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Engine } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';
import { FORMAT_VERSION } from '../../src/storage/manifest';
import { buildBase, FIXTURE_KEY, FIXTURE_OPTS, queryAll } from './base';

const out = resolve(import.meta.dirname, `format-${FORMAT_VERSION}`);
await rm(out, { recursive: true, force: true });
let expected: Record<string, unknown> | null = null;
for (const [variant, key] of [
  ['clair', null],
  ['cle', FIXTURE_KEY],
] as const) {
  const dir = new MemoryDir();
  await buildBase(dir, key);
  const db = await Engine.open(dir, { ...FIXTURE_OPTS, key });
  const got = await queryAll(db);
  db.close();
  if (expected !== null && JSON.stringify(got) !== JSON.stringify(expected)) throw new Error('Résultats différents en clair et chiffré');
  expected = got;
  await mkdir(join(out, variant), { recursive: true });
  for (const name of await dir.list()) await writeFile(join(out, variant, name), dir.bytes(name));
}
await writeFile(join(out, 'expected.json'), JSON.stringify(expected, null, 1) + '\n');
process.stdout.write(`base figée au format ${FORMAT_VERSION} : ${out}\n`);
