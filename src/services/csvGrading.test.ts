// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Element, EvaluationModel } from '../types';
import { exportService } from './exportService';
import { importService } from './importService';
import { db } from '../db/database';

/**
 * Gradings of properties and events in the unified CSV: a "<key> (cotation)"
 * column after a graded property, the event's own grading in the element's
 * columns; both read back by the CSV import.
 */

const element = (extra: Partial<Element>) => ({
  id: 'e1', label: 'Alice', notes: '', tags: [], properties: [], confidence: null, source: '',
  date: null, dateRange: null, position: { x: 0, y: 0 }, geo: null, events: [],
  visual: { color: '#fff', shape: 'circle' }, isGroup: false, parentGroupId: null, ...extra,
}) as unknown as Element;

const graded = element({
  properties: [
    { key: 'Phone', value: '0600', type: 'text', confidence: 70, evaluation: { scale: 'europol', source: 'B', info: '2' } },
    { key: 'City', value: 'Lyon', type: 'text' },
  ],
  events: [{ id: 'ev', date: new Date(2026, 0, 2), label: 'Meeting', confidence: 40, evaluation: { scale: 'europol', source: 'A', info: '3' } }],
});

const csvOf = (evaluationModel: EvaluationModel) => exportService.exportToCSV([graded], [], { evaluationModel });

describe('CSV — gradings of properties and events', () => {
  it('follows a graded property with its code in the dossier model', () => {
    const [header, row] = csvOf('europol').split('\n').map((line) => line.split(','));
    const at = (name: string) => row[header.indexOf(name)];
    expect(header).toContain('Phone (cotation)');
    expect(header).not.toContain('City (cotation)');
    expect(header.indexOf('Phone (cotation)')).toBe(header.indexOf('Phone') + 1);
    expect(at('Phone (cotation)')).toBe('B2');
    expect(csvOf('zeroneurone').split('\n')[1]).toContain('70%');
  });

  it("writes the event's grading in the element's columns", () => {
    const lines = csvOf('europol').split('\n').map((line) => line.split(','));
    const [header] = lines;
    const event = lines.find((cells) => cells[0] === 'event')!;
    expect(event[header.indexOf('confiance')]).toBe('40');
    expect(event[header.indexOf('cotation_source')]).toBe('A');
    expect(event[header.indexOf('cotation_info')]).toBe('3');
  });

  describe('read back', () => {
    beforeEach(async () => {
      await db.open();
      await db.elements.clear();
      await db.dossiers.clear();
    });

    for (const model of ['europol', 'zeroneurone'] as const) {
      it(`restores both gradings in the ${model} model`, async () => {
        await db.dossiers.put({ id: 'd', name: 'D', description: '', evaluationModel: model, settings: {}, createdAt: new Date(), updatedAt: new Date() } as never);
        await importService.importFromCSV(csvOf(model), 'd' as never);
        const [el] = await db.elements.where({ dossierId: 'd' }).toArray();
        // The CSV import reads its headers in lower case
        const phone = el.properties.find((p) => p.key === 'phone')!;
        expect(el.properties.map((p) => p.key)).toEqual(['city', 'phone']);
        if (model === 'europol') expect(phone.evaluation).toEqual({ scale: 'europol', source: 'B', info: '2' });
        else expect(phone.confidence).toBe(70);
        expect(el.events[0]).toMatchObject({ confidence: 40, evaluation: { scale: 'europol', source: 'A', info: '3' } });
      });
    }
  });
});
