/**
 * Integrity of a ZeroNeurone archive.
 *
 * The export lists the SHA-256 of every file of the archive in `SHA256SUMS`,
 * in the format of `sha256sum`: once unzipped, `sha256sum -c SHA256SUMS`
 * checks it without ZeroNeurone. The import checks it the same way.
 *
 * This detects a file damaged or changed after the export, not a deliberate
 * alteration: whoever changes a file can rewrite the list too. Only a
 * fingerprint of the archive kept elsewhere (a report, a timestamp) does.
 */
import type JSZip from 'jszip';
import { readZipEntryBytes } from './zipLimits';

export const INTEGRITY_MANIFEST = 'SHA256SUMS';

export async function sha256Hex(data: ArrayBuffer | Uint8Array | Blob): Promise<string> {
  const bytes = data instanceof Blob ? await data.arrayBuffer() : data;
  // The arrays hashed here own a plain ArrayBuffer (never a shared one)
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Files of the archive, directories and the list itself left out, in byte order. */
function archivedPaths(zip: JSZip): string[] {
  return Object.keys(zip.files)
    .filter((path) => !zip.files[path].dir && path !== INTEGRITY_MANIFEST)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Adds `SHA256SUMS`, covering every file the archive holds at this point. */
export async function addIntegrityManifest(zip: JSZip): Promise<void> {
  let manifest = '';
  for (const path of archivedPaths(zip)) {
    manifest += `${await sha256Hex(await zip.files[path].async('uint8array'))}  ${path}\n`;
  }
  zip.file(INTEGRITY_MANIFEST, manifest);
}

/** `<hex>  <path>` lines (`*` for binary mode, as `sha256sum -b` writes them). */
export function parseIntegrityManifest(text: string): Map<string, string> {
  const expected = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line);
    if (match) expected.set(match[2], match[1].toLowerCase());
  }
  return expected;
}

export type IntegrityProblem =
  | { kind: 'unreadable' }
  | { kind: 'changed' | 'missing' | 'added'; path: string };

/**
 * Checks an archive against its `SHA256SUMS`. The files the import reads
 * anyway are hashed as they go by (`check`); `finish` reads the others.
 */
export class ArchiveIntegrityCheck {
  private readonly hashed = new Map<string, string>();
  private readonly expected: Map<string, string>;

  private constructor(expected: Map<string, string>) {
    this.expected = expected;
  }

  /** null for an archive without `SHA256SUMS`: nothing to check. */
  static async load(zip: JSZip, maxBytes: number): Promise<ArchiveIntegrityCheck | null> {
    const entry = zip.file(INTEGRITY_MANIFEST);
    if (!entry) return null;
    let text = '';
    try {
      text = new TextDecoder().decode(await readZipEntryBytes(entry, maxBytes));
    } catch {
      // Too large to be a list of fingerprints: reported as unreadable
    }
    return new ArchiveIntegrityCheck(parseIntegrityManifest(text));
  }

  async check(path: string, bytes: ArrayBuffer | Uint8Array): Promise<void> {
    if (this.expected.has(path)) this.hashed.set(path, await sha256Hex(bytes));
  }

  async finish(zip: JSZip, maxBytes: number): Promise<IntegrityProblem[]> {
    if (this.expected.size === 0) return [{ kind: 'unreadable' }];
    const problems: IntegrityProblem[] = [];
    for (const [path, hash] of this.expected) {
      const entry = zip.files[path];
      if (!entry || entry.dir) {
        problems.push({ kind: 'missing', path });
        continue;
      }
      let actual = this.hashed.get(path);
      if (actual === undefined) {
        try {
          actual = await sha256Hex(await readZipEntryBytes(entry, maxBytes));
        } catch {
          continue; // Too large to read: already reported by the import if it needed the file
        }
      }
      if (actual !== hash) problems.push({ kind: 'changed', path });
    }
    for (const path of archivedPaths(zip)) {
      if (!this.expected.has(path)) problems.push({ kind: 'added', path });
    }
    return problems;
  }
}
