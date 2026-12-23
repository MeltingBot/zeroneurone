import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Rule no. 1 (CLAUDE.md): the engine imports nothing from its host. It lives in the ZeroNeurone
// repository (packages/neuronedb) but stays a standalone engine: every import of src/ resolves
// inside src/, or names one of the few packages it embeds.
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../../src');
const PACKAGES = new Set(['hyparquet', 'fflate', 'fzstd']);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []);
}

const IMPORT = /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|new URL\(\s*['"]([^'"]+)['"]/g;

describe('independence from the host', () => {
  it('src/ imports only itself and its embedded packages', () => {
    const outside: string[] = [];
    for (const file of sources(SRC)) {
      for (const m of readFileSync(file, 'utf8').matchAll(IMPORT)) {
        const spec = m[1] ?? m[2] ?? m[3];
        const at = relative(SRC, file);
        if (spec.startsWith('.')) {
          if (relative(SRC, resolve(dirname(file), spec)).startsWith('..')) outside.push(`${at}: ${spec}`);
        } else if (!PACKAGES.has(spec)) {
          outside.push(`${at}: ${spec}`);
        }
      }
    }
    expect(outside).toEqual([]);
  });
});
