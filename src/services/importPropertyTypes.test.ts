// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/database';
import type { DossierId, Element, Property } from '../types';
import { importService } from './importService';
import { importGEXF } from './importGephi';

const D = 'dossier-types' as DossierId;
const ymd = (v: Property['value'] | undefined) => v instanceof Date && [v.getFullYear(), v.getMonth() + 1, v.getDate()];
const prop = (el: Element | undefined, key: string) => el?.properties.find((p) => p.key === key);
const byLabel = async (label: string) => (await db.elements.toArray()).find((e) => e.label === label);

beforeEach(async () => {
  await db.links.clear();
  await db.elements.clear();
});

describe('dates and URLs of imported properties', () => {
  it('GraphML: node and edge attributes', async () => {
    const result = await importService.importFromGraphML(`<?xml version="1.0" encoding="UTF-8"?>
<graphml xmlns="http://graphml.graphdrawing.org/xmlns">
  <key id="d0" for="node" attr.name="label" attr.type="string"/>
  <key id="d1" for="node" attr.name="vu" attr.type="string"/>
  <key id="d2" for="node" attr.name="site" attr.type="string"/>
  <key id="d3" for="edge" attr.name="depuis" attr.type="string"/>
  <graph edgedefault="directed">
    <node id="a"><data key="d0">A</data><data key="d1">15/03/2024</data><data key="d2">https://a.example</data></node>
    <node id="b"><data key="d0">B</data><data key="d1">03/04/2024</data><data key="d2">www.b.example</data></node>
    <edge source="a" target="b"><data key="d3">2024-03-15T10:30</data></edge>
  </graph>
</graphml>`, D);
    expect(result.warnings).toEqual([]);
    const b = await byLabel('B');
    expect(prop(b, 'vu')?.type).toBe('date');
    expect(ymd(prop(b, 'vu')?.value)).toEqual([2024, 4, 3]); // day first, told by 15/03/2024
    expect(prop(b, 'site')).toMatchObject({ type: 'link', value: 'www.b.example' });
    const [link] = await db.links.toArray();
    expect(prop(link as unknown as Element, 'depuis')?.type).toBe('datetime');
  });

  it('CSV: free columns, and a warning naming an ambiguous column', async () => {
    const result = await importService.importFromCSV(
      'label,vu,naissance,site,note\n'
      + 'A,2024-03-15,03/04/1980,https://a.example,vu le 15/03/2024\n'
      + 'B,12/25/2024,05/06/1975,https://b.example,rien\n',
      D,
    );
    const a = await byLabel('A');
    const b = await byLabel('B');
    expect(ymd(prop(b, 'vu')?.value)).toEqual([2024, 12, 25]); // month first, told by 12/25/2024
    expect(ymd(prop(a, 'naissance')?.value)).toEqual([1980, 4, 3]);
    expect(prop(a, 'site')?.type).toBe('link');
    expect(prop(a, 'note')).toMatchObject({ value: 'vu le 15/03/2024' });
    expect(prop(a, 'note')?.type).toBeUndefined();
    expect(result.warnings.filter((w) => w.includes('naissance'))).toHaveLength(1);
    expect(result.warnings.some((w) => w.includes('vu'))).toBe(false);
  });

  it('CSV and GraphML: a list of URLs gives a link property, one URL per line', async () => {
    await importService.importFromCSV(
      'label,media\n'
      + 'A,"https://cdn.example/1.jpg, https://cdn.example/2.jpg"\n'
      + 'B,https://cdn.example/3.jpg\n',
      D,
    );
    expect(prop(await byLabel('A'), 'media')).toMatchObject({ type: 'link', value: 'https://cdn.example/1.jpg\nhttps://cdn.example/2.jpg' });
    expect(prop(await byLabel('B'), 'media')).toMatchObject({ type: 'link', value: 'https://cdn.example/3.jpg' });
    await importService.importFromGraphML(`<?xml version="1.0" encoding="UTF-8"?>
<graphml xmlns="http://graphml.graphdrawing.org/xmlns">
  <key id="n0" for="node" attr.name="label" attr.type="string"/>
  <key id="n12" for="node" attr.name="Media" attr.type="string"/>
  <graph edgedefault="directed">
    <node id="c"><data key="n0">C</data><data key="n12">https://cdn.example/a.jpg?x=1&amp;y=2, https://cdn.example/b.jpg?x=3</data></node>
  </graph>
</graphml>`, D);
    expect(prop(await byLabel('C'), 'media')).toMatchObject({ type: 'link', value: 'https://cdn.example/a.jpg?x=1&y=2\nhttps://cdn.example/b.jpg?x=3' });
  });

  it('GeoJSON: feature properties', async () => {
    await importService.importFromGeoJSON(JSON.stringify({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { name: 'P', releve: '2024-03-15T09:30:00Z', fiche: 'https://p.example' }, geometry: { type: 'Point', coordinates: [2.35, 48.85] } },
      ],
    }), D);
    const p = await byLabel('P');
    expect(prop(p, 'releve')?.type).toBe('datetime');
    expect((prop(p, 'releve')?.value as Date).getTime()).toBe(Date.UTC(2024, 2, 15, 9, 30));
    expect(prop(p, 'fiche')?.type).toBe('link');
  });

  it('GEXF: string attributes, the node id left as it is', async () => {
    await importGEXF(`<?xml version="1.0" encoding="UTF-8"?>
<gexf xmlns="http://www.gexf.net/1.3" version="1.3">
  <graph defaultedgetype="directed">
    <attributes class="node"><attribute id="0" title="vu" type="string"/></attributes>
    <nodes>
      <node id="2024-01-01" label="A"><attvalues><attvalue for="0" value="2024-03-15"/></attvalues></node>
    </nodes>
    <edges/>
  </graph>
</gexf>`, D);
    const a = await byLabel('A');
    expect(prop(a, 'vu')?.type).toBe('date');
    expect(prop(a, 'gephi_id')).toMatchObject({ value: '2024-01-01', type: 'text' });
  });
});
