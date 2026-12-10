import { describe, it, expect } from 'vitest';
import { datePropertyKeys, dateOrderOf, formatLocalDate, parseLocalDate } from './localDate';

describe('dateOrderOf', () => {
  it('reads the order of the language', () => {
    expect(dateOrderOf('fr')).toBe('dmy');
    expect(dateOrderOf('de')).toBe('dmy');
    expect(dateOrderOf('en-US')).toBe('mdy');
    expect(dateOrderOf('eu')).toBe('ymd');
  });
});

describe('parseLocalDate', () => {
  it('reads a whole date, as the day at local midnight', () => {
    const d = parseLocalDate('15/01/1982', 'fr')!;
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([1982, 0, 15, 0]);
    expect(parseLocalDate('5.1.1982', 'fr')!.getDate()).toBe(5);
    expect(parseLocalDate('15-01-1982', 'fr')!.getMonth()).toBe(0);
    expect(parseLocalDate('01/15/1982', 'en-US')!.getDate()).toBe(15);
    expect(parseLocalDate('1982/01/15', 'eu')!.getDate()).toBe(15);
  });
  it('refuses what is not a day', () => {
    expect(parseLocalDate('32/13/1982', 'fr')).toBeNull();
    expect(parseLocalDate('31/02/1982', 'fr')).toBeNull();
    expect(parseLocalDate('15/01/82', 'fr')).toBeNull();
    expect(parseLocalDate('15/01/1982 x', 'fr')).toBeNull();
    expect(parseLocalDate('15/01', 'fr')).toBeNull();
    expect(parseLocalDate('3.5', 'fr')).toBeNull();
    expect(parseLocalDate('1982-01-15', 'fr')).toBeNull();
  });
  it('is the format the table shows', () => {
    expect(parseLocalDate(formatLocalDate(new Date(1982, 0, 15), 'fr'), 'fr')!.getDate()).toBe(15);
    expect(parseLocalDate(formatLocalDate(new Date(1982, 0, 5), 'en-US'), 'en-US')!.getDate()).toBe(5);
  });
});

describe('datePropertyKeys', () => {
  const el = (props: Record<string, unknown>) => ({ properties: Object.entries(props).map(([key, value]) => ({ key, value: value as never })) });
  it('keeps the properties whose values are mostly ISO days or instants', () => {
    const keys = datePropertyKeys([
      el({ Naissance: '1982-01-15', Ville: 'Paris', Mixte: '1982-01-15' }),
      el({ Naissance: '1990-06-01T10:00:00.000Z', Ville: '2020-01-01', Mixte: 'inconnu' }),
      el({ Naissance: '', Ville: 'Lyon', Mixte: 'x' }),
    ]);
    expect([...keys]).toEqual(['naissance']);
  });
  it('keeps the typed ones and the Date values, lists included', () => {
    const keys = datePropertyKeys([
      { properties: [{ key: 'Du', value: 'hier', type: 'date' as const }, { key: 'Au', value: new Date(2020, 0, 1) }, { key: 'Liste', value: ['2020-01-01', '2021-02-02'] as never }, { key: 'Nombre', value: 3 }] },
    ]);
    expect([...keys].sort()).toEqual(['au', 'du', 'liste']);
  });
});
