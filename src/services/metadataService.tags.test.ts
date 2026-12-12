// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { metadataService } from './metadataService';

const fixture = (name: string, type: string) =>
  new File([readFileSync(join(__dirname, '__fixtures__', name))], name, { type });

describe('metadataService.readImageTags', () => {
  it('reads every block of a JPEG, with camera, date and position on top', async () => {
    const tags = await metadataService.readImageTags(fixture('exif-gps.jpg', 'image/jpeg'));
    expect(tags).not.toBeNull();
    expect(tags!.camera).toBe('Canon EOS R6');
    // EXIF dates have no zone: shown as written
    expect(metadataService.localStamp(tags!.taken!)).toBe('2024-03-15 10:30:45');
    expect(tags!.gps!.lat).toBeCloseTo(48.8583, 3);
    expect(tags!.gps!.lng).toBeCloseTo(2.2945, 3);
    const names = tags!.groups.map((g) => g.name);
    expect(names).toEqual(expect.arrayContaining(['IFD0', 'EXIF', 'GPS']));
    const ifd0 = Object.fromEntries(tags!.groups.find((g) => g.name === 'IFD0')!.tags);
    expect(ifd0.Software).toBe('GIMP 2.10');
    const exif = Object.fromEntries(tags!.groups.find((g) => g.name === 'EXIF')!.tags);
    expect(exif.DateTimeOriginal).toBe('2024-03-15 10:30:45');
    expect(exif.FNumber).toBe('2.8');
  });

  it('is null for an image without metadata or a file it cannot read', async () => {
    expect(await metadataService.readImageTags(new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'x.jpg', { type: 'image/jpeg' }))).toBeNull();
    expect(await metadataService.readImageTags(new File(['not an image'], 'x.png', { type: 'image/png' }))).toBeNull();
  });
});
