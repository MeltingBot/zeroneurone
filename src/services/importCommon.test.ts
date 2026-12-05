import { describe, it, expect } from 'vitest';
import { DEFAULT_ELEMENT_VISUAL, DEFAULT_LINK_VISUAL } from '../types';
import { emptyImportResult, importedElement, importedLink, importT } from './importCommon';

describe('importCommon', () => {
  it('starts a result with nothing imported, a new one each time', () => {
    const a = emptyImportResult();
    expect(a).toEqual({ success: false, elementsImported: 0, linksImported: 0, assetsImported: 0, reportImported: false, errors: [], warnings: [] });
    a.errors.push('x');
    expect(emptyImportResult().errors).toEqual([]);
  });

  it('builds an element with the imported defaults, the fields given winning', () => {
    const el = importedElement('d1', { label: 'Durand', position: { x: 3, y: 4 } });
    expect(el).toMatchObject({ dossierId: 'd1', label: 'Durand', position: { x: 3, y: 4 }, tags: [], events: [], isGroup: false, parentGroupId: null });
    expect(el.visual).toEqual(DEFAULT_ELEMENT_VISUAL);
    expect(el.visual).not.toBe(DEFAULT_ELEMENT_VISUAL);
    expect(el.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(importedElement('d1', { id: 'fixed' }).id).toBe('fixed');
  });

  it('builds an undirected link with the imported defaults', () => {
    const link = importedLink('d1', 'a', 'b', { label: 'connaît' });
    expect(link).toMatchObject({ fromId: 'a', toId: 'b', label: 'connaît', directed: false, direction: 'none', sourceHandle: null, curveOffset: { x: 0, y: 0 } });
    expect(link.visual).toEqual(DEFAULT_LINK_VISUAL);
    expect(link.visual).not.toBe(DEFAULT_LINK_VISUAL);
  });

  it('gives the messages of a format, in French before i18next starts', () => {
    expect(importT('common')('unknownError')).not.toBe('common.unknownError');
  });
});
