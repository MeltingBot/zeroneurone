import { describe, it, expect } from 'vitest';
import { coordsToDegrees, guessCoordCrs } from './jsonMapping';
import { wgs84ToLambert93 } from './lambert93';
import { geoOf } from '../services/massImport';

// A row in Web Mercator metres, in Saint-Georges-des-Groseillers (Orne)
const ROW = { coord_x: '-63457.490106547186', coord_y: '6234556.336672695' };

describe('coordinates in a projection', () => {
  it('Web Mercator metres read as degrees', () => {
    const p = coordsToDegrees(Number(ROW.coord_y), Number(ROW.coord_x), 'webmercator')!;
    expect(p.lat).toBeCloseTo(48.763, 2);
    expect(p.lng).toBeCloseTo(-0.570, 2);
  });

  it('Lambert 93 metres read as degrees; degrees kept; a place out of range none', () => {
    const [x, y] = wgs84ToLambert93([2.3522, 48.8566]);
    const p = coordsToDegrees(y, x, 'lambert93')!;
    expect(p.lat).toBeCloseTo(48.8566, 4);
    expect(p.lng).toBeCloseTo(2.3522, 4);
    expect(coordsToDegrees(48.85, 2.35, undefined)).toEqual({ lat: 48.85, lng: 2.35 });
    expect(coordsToDegrees(6234556, -63457, 'wgs84')).toBeNull();
  });

  it('the system guessed on a sample: degrees, Web Mercator, Lambert 93', () => {
    expect(guessCoordCrs([{ y: '48.85', x: '2.35' }], 'y', 'x')).toBe('wgs84');
    expect(guessCoordCrs([{ y: ROW.coord_y, x: ROW.coord_x }], 'y', 'x')).toBe('webmercator');
    const towns = [[2.3522, 48.8566], [4.8357, 45.764], [-1.5536, 47.2184], [7.2620, 43.7102]] as const;
    const lambert = towns.map(([lng, lat]) => { const [x, y] = wgs84ToLambert93([lng, lat]); return { y: String(y), x: String(x) }; });
    expect(guessCoordCrs(lambert, 'y', 'x')).toBe('lambert93');
  });

  it('the DataLake import places a record by its projected fields', () => {
    const geo = geoOf(ROW, { lat: 'coord_y', lng: 'coord_x', crs: 'webmercator' })!;
    expect(geo.lat).toBeCloseTo(48.763, 2);
    expect(geoOf(ROW, { lat: 'coord_y', lng: 'coord_x' })).toBeUndefined();
  });
});

describe('fields of projected coordinates mapped when the import opens', () => {
  it('coord_x / coord_y in Web Mercator: longitude and latitude, the projection set; x/y that place nothing in France left alone', async () => {
    const { autoFieldMappings, collectFields } = await import('./jsonMapping');
    const records = [
      { coord_x: '-63457.490106547186', coord_y: '6234556.336672695' },
      { coord_x: '-64251.786493132546', coord_y: '6234179.697614059' },
    ];
    const { mapping } = autoFieldMappings(records, collectFields(records), []);
    expect(mapping.coord_x).toMatchObject({ target: 'lng', crs: 'webmercator' });
    expect(mapping.coord_y).toMatchObject({ target: 'lat', crs: 'webmercator' });

    const pixels = [{ pos_x: '120', pos_y: '340' }, { pos_x: '80', pos_y: '15' }];
    const other = autoFieldMappings(pixels, collectFields(pixels), []).mapping;
    expect(other.pos_x?.target).not.toBe('lng');
  });

  it('Lambert 93 towns of the south: Lambert 93, not Web Mercator', async () => {
    const { autoFieldMappings, collectFields } = await import('./jsonMapping');
    const towns = [[4.8357, 45.764], [5.3698, 43.2965], [1.4442, 43.6047], [3.8767, 43.6108], [7.2620, 43.7102]] as const;
    const records = towns.map(([lng, lat]) => { const [x, y] = wgs84ToLambert93([lng, lat]); return { X: String(x), Y: String(y) }; });
    const { mapping } = autoFieldMappings(records, collectFields(records), []);
    expect(mapping.Y).toMatchObject({ target: 'lat', crs: 'lambert93' });
  });
});
