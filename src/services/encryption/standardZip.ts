import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js';

/**
 * Files in a standard ZIP, stored as they are (already compressed: Parquet
 * pages); with a password, encrypted in AES-256 (WinZip AE-2), as 7-Zip,
 * Keka, The Unarchiver or bsdtar open it: a ZIP for tools outside ZN, unlike
 * the .znzip (the whole archive encrypted, read by ZN only). Built in the
 * page, without workers.
 */
export async function standardZip(files: readonly { name: string; blob: Blob }[], password?: string): Promise<Blob> {
  const writer = new ZipWriter(new BlobWriter('application/zip'), {
    useWebWorkers: false,
    level: 0,
    ...(password ? { password, encryptionStrength: 3 as const } : {}),
  });
  for (const f of files) await writer.add(f.name, new BlobReader(f.blob));
  return writer.close();
}
