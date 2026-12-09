// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Dossier, Element } from '../types';
import { exportService } from './exportService';
import { importService } from './importService';
import { db } from '../db/database';

/**
 * GeoJSON: a graded property gets a "prop_<key> (cotation)" field, located
 * events become features of type "event"; the import reads the gradings back
 * and leaves the event features to their element.
 */

const dossier = { id: 'd1', name: 'Affaire', description: '', evaluationModel: 'europol' } as unknown as Dossier;

const element = {
  id: 'e1', label: 'Alice', notes: '', tags: [], confidence: null, source: '', date: null, dateRange: null,
  position: { x: 0, y: 0 }, geo: { type: 'point', lat: 48.85, lng: 2.35 },
  evaluation: { scale: 'europol', source: 'A', info: '1' },
  properties: [
    { key: 'Phone', value: '0600', type: 'text', evaluation: { scale: 'europol', source: 'B', info: '2' } },
    { key: 'City', value: 'Lyon', type: 'text' },
  ],
  events: [
    {
      id: 'ev1', date: new Date('2026-01-02T10:00:00Z'), label: 'Meeting', geo: { type: 'point', lat: 45.76, lng: 4.83 },
      evaluation: { scale: 'europol', source: 'C', info: '3' },
      properties: [{ key: 'Place', value: 'Station', type: 'text' }],
    },
    { id: 'ev2', date: new Date('2026-01-03T10:00:00Z'), label: 'Call' },
  ],
  visual: { color: '#fff', shape: 'circle' }, isGroup: false, parentGroupId: null,
} as unknown as Element;

const geojson = () => JSON.parse(exportService.exportToGeoJSON(dossier, [element], []));

describe('GeoJSON — gradings and events', () => {
  beforeEach(async () => {
    await db.elements.clear();
    await db.dossiers.clear();
  });

  it('writes the grading of a graded property next to it', () => {
    const [feature] = geojson().features;
    expect(feature.properties.prop_Phone).toBe('0600');
    expect(feature.properties['prop_Phone (cotation)']).toBe('B2');
    expect(feature.properties).not.toHaveProperty('prop_City (cotation)');
  });

  it('keeps the grading of the value written for a repeated key', () => {
    const repeated = { ...element, properties: [
      { key: 'Phone', value: '0600', type: 'text', evaluation: { scale: 'europol', source: 'B', info: '2' } },
      { key: 'Phone', value: '0700', type: 'text' },
    ] } as unknown as Element;
    const [feature] = JSON.parse(exportService.exportToGeoJSON(dossier, [repeated], [])).features;
    expect(feature.properties.prop_Phone).toBe('0700');
    expect(feature.properties).not.toHaveProperty('prop_Phone (cotation)');
  });

  it('keeps a third-party "evaluation" field as a property', async () => {
    await importService.importFromGeoJSON(JSON.stringify({ type: 'FeatureCollection', features: [{
      type: 'Feature', properties: { name: 'P', evaluation: 'bon' }, geometry: { type: 'Point', coordinates: [2, 48] },
    }] }), 'd1');
    const [el] = await db.elements.toArray();
    expect(el.evaluation ?? null).toBeNull();
    expect(el.properties).toContainEqual(expect.objectContaining({ key: 'evaluation', value: 'bon' }));
  });

  it('exports located events only, tied to their element', () => {
    const data = geojson();
    const events = data.features.filter((f: { properties: { type: string } }) => f.properties.type === 'event');
    expect(events).toHaveLength(1);
    expect(events[0].geometry).toEqual({ type: 'Point', coordinates: [4.83, 45.76] });
    expect(events[0].properties).toMatchObject({
      name: 'Meeting', element: 'Alice', elementId: 'e1', date: '2026-01-02T10:00:00.000Z',
      evaluation: { scale: 'europol', source: 'C', info: '3' }, prop_Place: 'Station',
    });
    expect(data.metadata.stats.eventsWithGeo).toBe(1);
  });

  it('reads the gradings back and skips the event features', async () => {
    await db.dossiers.add({ ...dossier } as Dossier);
    const result = await importService.importFromGeoJSON(JSON.stringify(geojson()), 'd1');
    expect(result.elementsImported).toBe(1);
    const [el] = await db.elements.toArray();
    expect(el.evaluation).toEqual({ scale: 'europol', source: 'A', info: '1' });
    const phone = el.properties.find((p) => p.key === 'Phone');
    expect(phone?.evaluation).toEqual({ scale: 'europol', source: 'B', info: '2' });
    expect(el.properties.map((p) => p.key)).not.toContain('Phone (cotation)');
    expect(el.properties.map((p) => p.key)).not.toContain('evaluation');
  });
});
