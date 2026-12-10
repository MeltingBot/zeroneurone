import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { useJsonMappingStore } from './jsonMappingStore';
import type { MappingConfig } from '../utils/jsonMapping';

const base: MappingConfig = { labelTemplate: '{name}', tagName: 'Personne', mapping: {}, childMappings: {}, ignoreEmpty: true, layout: 'force', format: 'csv' };

describe('mapping templates and the import time zone', () => {
  it('a template keeps its time zone through save, update and reload; an older one has none', async () => {
    const store = useJsonMappingStore.getState();
    const old = await store.save('ancien', ['a'], base);
    const withZone = await store.save('zone', ['a', 'b'], { ...base, timeZone: 'America/New_York' });
    await store.update(old.id, { config: { ...base, timeZone: 'Asia/Tokyo' } });
    useJsonMappingStore.setState({ templates: [], loaded: false });
    await useJsonMappingStore.getState().load();
    const byName = Object.fromEntries(useJsonMappingStore.getState().templates.map((t) => [t.name, t.config.timeZone]));
    expect(byName).toEqual({ ancien: 'Asia/Tokyo', zone: 'America/New_York' });
    await useJsonMappingStore.getState().update(withZone.id, { config: base });
    useJsonMappingStore.setState({ templates: [], loaded: false });
    await useJsonMappingStore.getState().load();
    expect(useJsonMappingStore.getState().templates.find((t) => t.name === 'zone')!.config.timeZone).toBeUndefined();
  });
});
