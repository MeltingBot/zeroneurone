import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BlobReader, BlobWriter, ZipReader } from '@zip.js/zip.js';
import { standardZip } from './standardZip';

const FILES = [
  { name: 'elements.parquet', blob: new Blob([new Uint8Array([80, 65, 82, 49, 1, 2, 3])]) },
  { name: 'links.parquet', blob: new Blob(['PAR1 links']) },
];

async function entriesOf(zip: Blob, password?: string) {
  const reader = new ZipReader(new BlobReader(zip), { useWebWorkers: false, ...(password ? { password } : {}) });
  const entries = await reader.getEntries();
  const out: Record<string, { encrypted: boolean; text: string }> = {};
  for (const e of entries) {
    if (e.directory) continue;
    const blob = await e.getData!(new BlobWriter());
    out[e.filename] = { encrypted: e.encrypted, text: await blob.text() };
  }
  await reader.close();
  return out;
}

describe('standardZip', () => {
  it('a plain ZIP: the files as they are', async () => {
    const out = await entriesOf(await standardZip(FILES));
    expect(Object.keys(out)).toEqual(['elements.parquet', 'links.parquet']);
    expect(out['links.parquet']).toEqual({ encrypted: false, text: 'PAR1 links' });
  });

  it('with a password: every file encrypted, read back with it, refused without it', async () => {
    const zip = await standardZip(FILES, 's3cret');
    const out = await entriesOf(zip, 's3cret');
    expect(out['links.parquet']).toEqual({ encrypted: true, text: 'PAR1 links' });
    await expect(entriesOf(zip, 'wrong')).rejects.toThrow();
  });

  // Opened by a tool outside ZN, when the machine has one
  it.skipIf(!existsSync('/usr/bin/7z'))('opened by 7-Zip with the password (AES-256)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zn-aes-'));
    const path = join(dir, 'datalake.zip');
    writeFileSync(path, new Uint8Array(await (await standardZip(FILES, 's3cret')).arrayBuffer()));
    const listing = execFileSync('7z', ['l', '-slt', '-ps3cret', path]).toString();
    expect(listing).toMatch(/Method = .*AES-256/);
    execFileSync('7z', ['x', '-ps3cret', `-o${dir}/out`, path]);
    expect(readFileSync(join(dir, 'out', 'links.parquet'), 'utf8')).toBe('PAR1 links');
    expect(() => execFileSync('7z', ['x', '-pwrong', `-o${dir}/bad`, path], { stdio: 'pipe' })).toThrow();
  });
});
