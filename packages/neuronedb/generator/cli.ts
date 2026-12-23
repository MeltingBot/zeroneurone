import { parseArgs } from 'node:util';
import { generate } from './generate';
import type { SizeName } from './types';

const SIZES: readonly SizeName[] = ['small', 'medium', 'large'];

const { values } = parseArgs({
  options: {
    size: { type: 'string', default: 'small' },
    seed: { type: 'string', default: 'neuronedb-p0' },
    out: { type: 'string' },
  },
});

const size = values.size as SizeName;
if (!SIZES.includes(size)) {
  process.stderr.write(`Taille inconnue : ${values.size} (attendu : ${SIZES.join(', ')})\n`);
  process.exit(1);
}
const outDir = values.out ?? `data/${size}`;
const started = performance.now();
const manifest = await generate({ size, seed: values.seed, outDir });
const seconds = ((performance.now() - started) / 1000).toFixed(1);
process.stdout.write(`${outDir} : ${JSON.stringify(manifest.counts)} en ${seconds} s\n`);
