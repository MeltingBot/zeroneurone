import { describe, expect, it } from 'vitest';
import { dateFromText, textColumnType, urlsOf } from '../textColumnType';
import { typeTextProperties } from '../../services/importPropertyTypes';
import { buildGMLGraph } from '../../services/importGML';
import { buildDOTGraph } from '../../services/importDOT';
import type { Property } from '../../types';

const ymd = (d: Date | null) => d && [d.getFullYear(), d.getMonth() + 1, d.getDate()];

describe('dateFromText', () => {
  it('reads an ISO day as a local calendar day', () => {
    const d = dateFromText('2024-03-15');
    expect(ymd(d)).toEqual([2024, 3, 15]);
    expect(d!.getHours()).toBe(0);
  });

  it('reads ISO date-times, local or zoned', () => {
    expect(dateFromText('2024-03-15T10:30')!.getHours()).toBe(10);
    expect(dateFromText('2024-03-15 10:30:12')!.getSeconds()).toBe(12);
    expect(dateFromText('2024-03-15T09:30:00.000Z')!.getTime()).toBe(Date.UTC(2024, 2, 15, 9, 30));
  });

  it('reads NN/NN/YYYY only with an order', () => {
    expect(dateFromText('03/04/2024')).toBeNull();
    expect(ymd(dateFromText('03/04/2024', 'dmy'))).toEqual([2024, 4, 3]);
    expect(ymd(dateFromText('03/04/2024', 'mdy'))).toEqual([2024, 3, 4]);
    expect(ymd(dateFromText('15.03.2024', 'dmy'))).toEqual([2024, 3, 15]);
  });

  it('refuses days that do not exist', () => {
    expect(dateFromText('2024-02-31')).toBeNull();
    expect(dateFromText('2024-03-15T25:99')).toBeNull();
    expect(dateFromText('2024-13-01')).toBeNull();
    expect(dateFromText('31/02/2024', 'dmy')).toBeNull();
  });

  it('refuses values that only contain a date-like part', () => {
    for (const v of ['10.12.13.14', '06.12.34.56', '06 12 34 56 78', '1.10.25', 'REF-2024-01-05-A', '2019', '20240315', 'le 15/03/2024']) {
      expect(dateFromText(v, 'dmy'), v).toBeNull();
    }
  });
});

describe('textColumnType', () => {
  it('types a column of ISO days, or of date-times', () => {
    expect(textColumnType(['2024-03-15', '', null, '2023-01-02'])).toEqual({ type: 'date' });
    expect(textColumnType(['2024-03-15', '2024-03-16T08:00'])).toEqual({ type: 'datetime' });
  });

  it('types a column of URLs', () => {
    expect(textColumnType(['https://example.org/a', 'www.example.org'])).toEqual({ type: 'link' });
  });

  it('types a column of URL lists (SocialLinks media), one URL or several per value', () => {
    expect(textColumnType([
      'https://cdn.example/a.jpg?x=1&y=2',
      'https://cdn.example/b.jpg, https://cdn.example/c.jpg',
    ])).toEqual({ type: 'link' });
  });

  it('leaves a column with one value of another kind', () => {
    expect(textColumnType(['2024-03-15', 'inconnue'])).toBeNull();
    expect(textColumnType(['https://example.org', 'voir le site https://example.org'])).toBeNull();
    expect(textColumnType(['2024-03-15', 'https://example.org'])).toBeNull();
    expect(textColumnType(['2024-03-15', 2024])).toBeNull();
    expect(textColumnType(['', null])).toBeNull();
  });

  it('decides the day-month order once for the column', () => {
    expect(textColumnType(['03/04/2024', '15/03/2024'])).toEqual({ type: 'date', order: 'dmy' });
    expect(textColumnType(['03/04/2024', '12/25/2024'])).toEqual({ type: 'date', order: 'mdy' });
  });

  it('leaves a column whose values tell both orders', () => {
    expect(textColumnType(['15/03/2024', '12/25/2024'])).toBeNull();
    expect(textColumnType(['15/25/2024'])).toBeNull();
  });

  it('reads day first, flagged, when no value tells the order', () => {
    expect(textColumnType(['03/04/2024', '05/06/2023'])).toEqual({ type: 'date', order: 'dmy', assumedOrder: true });
  });
});

describe('typeTextProperties', () => {
  const el = (...properties: Property[]) => ({ properties });

  it('types a key over every item, and reports an assumed order', () => {
    const items = [
      el({ key: 'naissance', value: '03/04/1980', type: 'text' }, { key: 'site', value: 'https://a.example' }),
      el({ key: 'naissance', value: '05/06/1975', type: 'text' }),
    ];
    expect(typeTextProperties(items)).toEqual(['naissance']);
    expect(items[0].properties[0].type).toBe('date');
    expect(ymd(items[0].properties[0].value as Date)).toEqual([1980, 4, 3]);
    expect(items[0].properties[1]).toEqual({ key: 'site', value: 'https://a.example', type: 'link' });
  });

  it('leaves a key that holds a value of another type elsewhere', () => {
    const items = [
      el({ key: 'k', value: '2024-03-15', type: 'text' }),
      el({ key: 'k', value: 12, type: 'number' }),
    ];
    typeTextProperties(items);
    expect(items[0].properties[0]).toEqual({ key: 'k', value: '2024-03-15', type: 'text' });
  });
});

describe('imports', () => {
  it('GML: date and URL attributes become typed properties', () => {
    const graph = buildGMLGraph(`graph [
      node [ id 1 label "A" vu "2024-03-15" site "https://a.example" ]
      node [ id 2 label "B" vu "2024-04-01T10:00" ]
      edge [ source 1 target 2 depuis "15/03/2024" ]
    ]`, 'd' as never);
    const a = graph.elements.find((e) => e.label === 'A')!;
    expect(a.properties.find((p) => p.key === 'vu')!.type).toBe('datetime');
    expect(a.properties.find((p) => p.key === 'site')!.type).toBe('link');
    const since = graph.links[0].properties.find((p) => p.key === 'depuis')!;
    expect(since.type).toBe('date');
    expect(ymd(since.value as Date)).toEqual([2024, 3, 15]);
    expect(graph.warnings).toEqual([]);
  });

  it('DOT: an ambiguous day-month column is read day first, with a warning', () => {
    const graph = buildDOTGraph('digraph { a [vu="03/04/2024"]; b [vu="05/06/2024"]; a -> b }', 'd' as never);
    const a = graph.elements.find((e) => e.label === 'a')!;
    expect(ymd(a.properties.find((p) => p.key === 'vu')!.value as Date)).toEqual([2024, 4, 3]);
    expect(graph.warnings.some((w) => w.includes('vu'))).toBe(true);
  });
});

describe('urlsOf', () => {
  it('splits a list of URLs, whatever the separator', () => {
    expect(urlsOf('https://a.example')).toEqual(['https://a.example']);
    expect(urlsOf('https://a.example/x?q=1, https://b.example')).toEqual(['https://a.example/x?q=1', 'https://b.example']);
    expect(urlsOf('https://a.example;https://b.example')).toEqual(['https://a.example', 'https://b.example']);
    expect(urlsOf('https://a.example\nwww.b.example')).toEqual(['https://a.example', 'www.b.example']);
    expect(urlsOf(['https://a.example', 'https://b.example'])).toEqual(['https://a.example', 'https://b.example']);
  });

  it('keeps a comma inside a URL', () => {
    expect(urlsOf('https://a.example/p?ids=1,2')).toEqual(['https://a.example/p?ids=1,2']);
  });

  it('refuses a value with anything but URLs', () => {
    expect(urlsOf('voir https://a.example')).toBeNull();
    expect(urlsOf('https://a.example, inconnue')).toBeNull();
    expect(urlsOf(['https://a.example', 3])).toBeNull();
    expect(urlsOf('')).toBeNull();
    expect(urlsOf([])).toBeNull();
  });

  it('stores a list one URL per line when typing the import', () => {
    const items = [
      { properties: [{ key: 'media', value: 'https://a.example/1.jpg, https://a.example/2.jpg', type: 'text' as const }] },
      { properties: [{ key: 'media', value: 'https://a.example/3.jpg', type: 'text' as const }] },
    ];
    typeTextProperties(items);
    expect(items[0].properties[0]).toEqual({ key: 'media', value: 'https://a.example/1.jpg\nhttps://a.example/2.jpg', type: 'link' });
    expect(items[1].properties[0]).toEqual({ key: 'media', value: 'https://a.example/3.jpg', type: 'link' });
  });
});

describe('JSON mapping', () => {
  it('maps an array of URLs to a link property, one URL per line', async () => {
    const { autoFieldMappings, collectFields, coerceForTarget } = await import('../jsonMapping');
    const recs = [
      { nom: 'A', media: ['https://a.example/1.jpg', 'https://a.example/2.jpg'] },
      { nom: 'B', media: ['https://a.example/3.jpg'] },
    ];
    const { mapping } = autoFieldMappings(recs, collectFields(recs), []);
    expect(mapping.media.target).toBe('link');
    expect(coerceForTarget(recs[0].media, 'link')).toBe('https://a.example/1.jpg\nhttps://a.example/2.jpg');
  });

  it('offers the Date target for a column of dates, whatever its name', async () => {
    const { autoFieldMappings, collectFields } = await import('../jsonMapping');
    const recs = [
      { nom: 'A', vu: '15/03/2024', site: 'https://a.example', tel: '06.12.34.56.78' },
      { nom: 'B', vu: '03/04/2024', site: 'https://b.example', tel: '06.12.34.56.79' },
    ];
    const { mapping } = autoFieldMappings(recs, collectFields(recs), []);
    expect(mapping.vu.target).toBe('date');
    expect(mapping.site.target).toBe('link');
    expect(mapping.tel.target).toBe('property');
  });

  it('decides the order and the date-time of a date field at import', async () => {
    const { dateColumnsOf } = await import('../jsonMapping');
    const field = (values: unknown[]) => dateColumnsOf(
      values.map((v) => ({ d: v })),
      { d: { enabled: true, target: 'date', propKey: 'd' } },
    ).get('d');
    expect(field(['03/04/1980', 'N/A', '12/25/1990'])).toEqual({ dayOrder: 'mdy', assumed: false, timed: false });
    expect(field(['03/04/1980', '05/06/1975'])).toEqual({ dayOrder: 'dmy', assumed: true, timed: false });
    expect(field(['15/03/2024', '12/25/2024'])?.dayOrder).toBeNull();
    expect(field(['2024-03-15', '2024-03-16 08:00'])?.timed).toBe(true);
  });

  it('leaves unread the NN/NN/YYYY dates of a column telling both orders', async () => {
    const { coerceForTarget } = await import('../jsonMapping');
    expect(coerceForTarget('15/03/2024', 'date', undefined, null)).toBeNull();
    expect(ymd(coerceForTarget('2024-03-15', 'date', undefined, null) as Date)).toEqual([2024, 3, 15]);
    expect(ymd(coerceForTarget('03/04/2024', 'date', undefined, 'mdy') as Date)).toEqual([2024, 3, 4]);
    // A field set to Date by hand, with no column decision, reads as before
    expect(ymd(coerceForTarget('03/04/2024', 'date') as Date)).toEqual([2024, 4, 3]);
  });
});
