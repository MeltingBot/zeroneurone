import { describe, it, expect } from 'vitest';
import { formatCellValue } from './cellFormat';

describe('formatCellValue', () => {
  it('shows an instant at local midnight as the date alone', () => {
    expect(formatCellValue('1987-11-18T23:00:00.000Z', 'fr', 'Europe/Paris')).toBe('19/11/1987');
    expect(formatCellValue('1987-11-18T23:00:00.000Z', 'en', 'Europe/Paris')).toBe('11/19/1987');
  });
  it('shows the same instant in the local time of another zone, with its time when it is not midnight', () => {
    const out = formatCellValue('1987-11-18T23:00:00.000Z', 'fr', 'America/Martinique');
    expect(out).toContain('18/11/1987');
    expect(out).toContain('19:00');
  });
  it('shows an instant with a time as date and time', () => {
    expect(formatCellValue('2024-03-05T14:30:00Z', 'fr', 'Europe/Paris')).toMatch(/^05\/03\/2024.*15:30$/);
    expect(formatCellValue('2024-03-05T14:30:15+00:00', 'fr', 'UTC')).toMatch(/^05\/03\/2024.*14:30$/);
  });
  it('shows an instant at exactly 00:00 UTC as an instant, in the zone of the viewer (a day is told by its form alone)', () => {
    expect(formatCellValue('1987-11-19T00:00:00.000Z', 'fr', 'Europe/Paris')).toMatch(/^19\/11\/1987.*01:00$/);
    expect(formatCellValue('1987-11-19T00:00:00.000Z', 'fr', 'America/Martinique')).toMatch(/^18\/11\/1987.*20:00$/);
    expect(formatCellValue('1987-11-19T00:00:00.000Z', 'fr', 'Pacific/Auckland')).toMatch(/^19\/11\/1987.*13:00$/);
    expect(formatCellValue('1987-11-19T00:00:00.000Z', 'fr', 'UTC')).toBe('19/11/1987');
  });
  it('shows a date-only string as that date, whatever the zone', () => {
    for (const zone of ['Europe/Paris', 'America/Martinique', 'Pacific/Auckland', 'UTC']) {
      expect(formatCellValue('1987-11-19', 'fr', zone)).toBe('19/11/1987');
    }
    expect(formatCellValue('1987-11-19', 'en')).toBe('11/19/1987');
  });
  it('leaves anything else as it is', () => {
    for (const v of ['', 'abc', '12345', '1987-13-45', '1987-02-30', '1987-11-19T10:00:00', '+33 6 12 34 56 78', '2024-03-05 14:30', '0099-01-01']) {
      expect(formatCellValue(v, 'fr', 'Europe/Paris')).toBe(v);
    }
  });
});
