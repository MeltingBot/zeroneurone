import { describe, it, expect } from 'vitest';
import { countGeoJSONFeatures, featureCollectionRecords, isFeatureCollection } from './geoJSONRecords';
import { autoFieldMappings, collectFields, flattenRecord, toLngLatCoords } from '../utils/jsonMapping';
import { geoOf } from './massImport';

const fc = (...features: unknown[]) => ({ type: 'FeatureCollection', features });
const point = (lng: number, lat: number, properties: Record<string, unknown> = {}) =>
  ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties });

describe('isFeatureCollection', () => {
  it('tells a FeatureCollection from other JSON', () => {
    expect(isFeatureCollection(fc())).toBe(true);
    expect(isFeatureCollection({ type: 'Feature' })).toBe(false);
    expect(isFeatureCollection([1, 2])).toBe(false);
    expect(isFeatureCollection(null)).toBe(false);
  });
});

describe('countGeoJSONFeatures', () => {
  it('counts the features without parsing, spaces or not', () => {
    const compact = JSON.stringify(fc(point(1, 2), point(3, 4), point(5, 6)));
    expect(countGeoJSONFeatures(compact)).toBe(3);
    expect(countGeoJSONFeatures(JSON.stringify(fc(point(1, 2), point(3, 4)), null, 2))).toBe(2);
  });

  it('is 0 for a JSON that is no FeatureCollection', () => {
    expect(countGeoJSONFeatures(JSON.stringify([{ type: 'Feature' }]))).toBe(0);
  });

  it('does not count a "Feature" quoted inside a property', () => {
    const text = JSON.stringify(fc(point(1, 2, { note: '{"type":"Feature"}' })));
    expect(countGeoJSONFeatures(text)).toBe(1);
  });
});

describe('featureCollectionRecords', () => {
  it('keeps the properties and adds the point as latitude and longitude', () => {
    const [r] = featureCollectionRecords(fc(point(3.918, 48.103, { reference: 'PA00078021', commune: 'Auxon' })));
    expect(r).toEqual({ reference: 'PA00078021', commune: 'Auxon', latitude: 48.103, longitude: 3.918 });
  });

  it('keeps a feature without geometry, unlocated', () => {
    const records = featureCollectionRecords(fc({ type: 'Feature', geometry: null, properties: { reference: 'PA1' } }));
    expect(records).toEqual([{ reference: 'PA1' }]);
  });

  it('keeps a LineString or an unknown geometry, unlocated', () => {
    const records = featureCollectionRecords(fc(
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [[1, 2], [3, 4]] }, properties: { a: 1 } },
      { type: 'Feature', geometry: { type: 'GeometryCollection', geometries: [] }, properties: { a: 2 } },
    ));
    expect(records).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('takes the first point of a MultiPoint', () => {
    const [r] = featureCollectionRecords(fc({ type: 'Feature', geometry: { type: 'MultiPoint', coordinates: [[1, 2], [3, 4]] }, properties: {} }));
    expect(r).toEqual({ latitude: 2, longitude: 1 });
  });

  it('drops coordinates out of range, the record kept', () => {
    const [r] = featureCollectionRecords(fc(point(652_000, 6_862_000, { a: 1 })));
    expect(r).toEqual({ a: 1 });
  });

  it('gives a polygon its contour in [lat, lng] and its center', () => {
    const ring = [[2, 48], [3, 48], [3, 49], [2, 49], [2, 48]];
    const [r] = featureCollectionRecords(fc({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { nom: 'Zone' } }));
    expect(r.contour).toEqual([[48, 2], [48, 3], [49, 3], [49, 2]]);
    expect(r.latitude).toBeCloseTo(48.5);
    expect(r.longitude).toBeCloseTo(2.5);
  });

  it('keeps the largest part of a MultiPolygon', () => {
    const small = [[[0, 0], [0.1, 0], [0.1, 0.1], [0, 0]]];
    const large = [[[10, 10], [12, 10], [12, 12], [10, 12], [10, 10]]];
    const [r] = featureCollectionRecords(fc({ type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: [small, large] }, properties: {} }));
    expect((r.contour as unknown[]).length).toBe(4);
    expect(r.latitude).toBeCloseTo(11);
  });

  it('converts a file in Lambert 93', () => {
    const data = { ...fc(point(652_469, 6_862_035)), crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::2154' } } };
    const [r] = featureCollectionRecords(data);
    expect(r.latitude).toBeCloseTo(48.85, 1);
    expect(r.longitude).toBeCloseTo(2.35, 1);
  });

  it('never overwrites a property named latitude', () => {
    const [r] = featureCollectionRecords(fc(point(1, 2, { latitude: 'nord', contour: 'x' })));
    expect(r).toEqual({ latitude: 'nord', contour: 'x', geo_latitude: 2, geo_longitude: 1 });
  });

  it('carries the feature id unless a property holds one', () => {
    const records = featureCollectionRecords(fc(
      { ...point(1, 2), id: 'f1' },
      { ...point(1, 2, { id: 'p2' }), id: 'f2' },
    ));
    expect(records[0].id).toBe('f1');
    expect(records[1].id).toBe('p2');
  });

  it('maps as the import expects: coordinates read, contour as a zone', () => {
    const records = featureCollectionRecords(fc(
      point(3.9, 48.1, { nom: 'Église' }),
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[2, 48], [3, 48], [3, 49], [2, 48]]] }, properties: { nom: 'Parc' } },
    )).map((r) => flattenRecord(r));
    const { mapping } = autoFieldMappings(records, collectFields(records), []);
    expect(mapping.latitude?.target).toBe('lat');
    expect(mapping.longitude?.target).toBe('lng');
    expect(mapping.contour?.target).toBe('polygon');
    expect(toLngLatCoords(records[1].contour, mapping.contour!.coordOrder!)).toEqual([[2, 48], [3, 48], [3, 49]]);
    expect(geoOf(records[0], { lat: 'latitude', lng: 'longitude' })).toEqual({ lat: 48.1, lng: 3.9 });
  });
});
