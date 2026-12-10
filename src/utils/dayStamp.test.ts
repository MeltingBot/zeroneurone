import { describe, it, expect } from 'vitest';
import { dateOfTime, dayKeyOf, dayStampOf, formatTime, isDayRow, localMidnightOf } from './dayStamp';
import { lakeDate, lakeDateText, lakeDateTime, coerceForTarget } from './jsonMapping';

describe('calendar days of a DataLake', () => {
  it('a day is its UTC midnight, back and forth, and invalid days are refused', () => {
    expect(dayStampOf('1987-11-19')).toBe(Date.UTC(1987, 10, 19));
    expect(dayKeyOf(Date.UTC(1987, 10, 19))).toBe('1987-11-19');
    expect(dayStampOf('2023-02-29')).toBeNull();
    expect(dayStampOf('1987-11-19T10:00')).toBeNull();
    expect(dayStampOf('hello')).toBeNull();
    expect(dayKeyOf(Date.UTC(1969, 11, 31))).toBe('1969-12-31');
  });

  it('tells a day by its marker on the row, never by the value of its time field', () => {
    expect(isDayRow({ id: 'e', t: Date.UTC(1987, 10, 19), tDay: true })).toBe(true);
    expect(isDayRow({ id: 'l', at: Date.UTC(1987, 10, 19), atDay: true })).toBe(true);
    // A real instant at exactly 00:00:00.000 UTC, or a row of before the markers: an instant
    expect(isDayRow({ id: 'e', t: Date.UTC(1987, 10, 19) })).toBe(false);
    expect(isDayRow({ id: 'l', at: Date.UTC(1987, 10, 19) })).toBe(false);
    expect(isDayRow({ id: 'e', t: Date.UTC(1987, 10, 19), tDay: 'true' })).toBe(false);
  });

  it('read in the viewer\'s zone, a stamp is its day at local midnight; an instant is itself', () => {
    const d = dateOfTime(Date.UTC(1987, 10, 19), true);
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([1987, 10, 19, 0]);
    const inst = Date.UTC(2024, 2, 1, 10, 30);
    expect(dateOfTime(inst, false).getTime()).toBe(inst);
    // An instant at exactly 00:00:00.000 UTC is an instant: itself, not a day at local midnight
    const midnight = Date.UTC(1987, 10, 19);
    expect(dateOfTime(midnight, false).getTime()).toBe(midnight);
    expect(localMidnightOf('1987-11-19')!.getDate()).toBe(19);
    expect(localMidnightOf('1987-13-19')).toBeNull();
  });

  it('shows a stamp as its day alone, in any zone', () => {
    expect(formatTime(Date.UTC(1987, 10, 19), true, 'fr')).toBe('19/11/1987');
    expect(formatTime(Date.UTC(2024, 2, 1, 10, 30, 15), false, 'fr')).toContain(':');
    // The same value as an instant shows its time, in the viewer's zone
    expect(formatTime(Date.UTC(1987, 10, 19), false, 'fr')).toContain(':');
  });
});

describe('dates of a column: day or instant', () => {
  it('no time: a day, whatever the notation, the import zone not applied', () => {
    for (const text of ['19/11/1987', '1987-11-19', '19.11.1987', '19871119']) {
      for (const zone of [undefined, 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
        const d = lakeDate(text, zone);
        expect(d, text).toEqual({ day: '1987-11-19' });
        expect(lakeDateText(d!)).toBe('1987-11-19');
        expect(lakeDateTime(d!)).toBe(Date.UTC(1987, 10, 19));
      }
    }
  });

  it('with a time: an instant, a zone-less hour read in the import zone only', () => {
    const at = (text: string, zone?: string) => {
      const d = lakeDate(text, zone);
      return d && 'instant' in d ? d.instant.toISOString() : null;
    };
    expect(at('2024-03-01 10:00', 'America/New_York')).toBe('2024-03-01T15:00:00.000Z');
    expect(at('01/03/2024 10:00:30', 'Asia/Tokyo')).toBe('2024-03-01T01:00:30.000Z');
    expect(at('2024-03-01T10:00:00Z', 'America/New_York')).toBe('2024-03-01T10:00:00.000Z');
    expect(at('2024-03-01T10:00:00+02:00', 'Asia/Tokyo')).toBe('2024-03-01T08:00:00.000Z');
    expect(at('2024-03-01 10:00')).toBe(new Date(2024, 2, 1, 10).toISOString());
  });

  it('no date: null', () => {
    expect(lakeDate('hier')).toBeNull();
    expect(lakeDate('')).toBeNull();
    expect(lakeDate(null)).toBeNull();
  });

  it('coerceForTarget reads a zone-less hour in the zone given, on the canvas too, and leaves days alone', () => {
    expect((coerceForTarget('2024-03-01 10:00', 'date', 'America/New_York') as Date).toISOString()).toBe('2024-03-01T15:00:00.000Z');
    const day = coerceForTarget('2024-03-01', 'date', 'Pacific/Kiritimati') as Date;
    expect([day.getFullYear(), day.getMonth(), day.getDate(), day.getHours()]).toEqual([2024, 2, 1, 0]);
  });
});

describe('instants are stored exactly as given', () => {
  it('an instant at an exact UTC midnight keeps its text and its time field, and is no day', () => {
    const d = lakeDate('2024-03-13 09:00:00', 'Asia/Tokyo')!;
    expect('instant' in d).toBe(true);
    expect(lakeDateText(d)).toBe('2024-03-13T00:00:00.000Z');
    expect(lakeDateTime(d)).toBe(Date.UTC(2024, 2, 13));
    const z = lakeDate('2024-03-13T00:00:00Z')!;
    expect(lakeDateText(z)).toBe('2024-03-13T00:00:00.000Z');
    expect(lakeDateTime(z)).toBe(Date.UTC(2024, 2, 13));
  });

  it('a day has the same time field as that instant, and only its kind tells them apart', () => {
    const day = lakeDate('13/03/2024')!;
    expect('day' in day).toBe(true);
    expect(lakeDateTime(day)).toBe(lakeDateTime(lakeDate('2024-03-13T00:00:00Z')!));
  });
});
