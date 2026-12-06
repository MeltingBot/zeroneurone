import { describe, it, expect, beforeEach } from 'vitest';
import type { Element } from '../types';
import { DEFAULT_ELEMENT_VISUAL } from '../types';
import { useCustomIconStore } from '../stores/customIconStore';
import { useTagSetStore } from '../stores/tagSetStore';
import { NO_ICON, displayedIcon, elementIconColor, iconSvgMarkup } from './elementIcon';

const el = (visual: Partial<Element['visual']>, extra: Partial<Element> = {}) =>
  ({ visual: { ...DEFAULT_ELEMENT_VISUAL, ...visual }, isGroup: false, isAnnotation: false, ...extra }) as Element;

describe('displayedIcon', () => {
  beforeEach(() => {
    useCustomIconStore.setState({ icons: new Map() });
  });

  it('gives the element icon only when the option is on', () => {
    expect(displayedIcon(el({ icon: 'User' }), true)).toBe('User');
    // Aliases, as the picker and the built-in tag families name them
    expect(displayedIcon(el({ icon: 'AlertCircle' }), true)).toBe('AlertCircle');
    expect(displayedIcon(el({ icon: 'Home' }), true)).toBe('Home');
    expect(displayedIcon(el({ icon: 'User' }), false)).toBeNull();
    expect(displayedIcon(el({ icon: null }), true)).toBeNull();
  });

  it('ignores an unknown icon, a group and an annotation', () => {
    expect(displayedIcon(el({ icon: 'NoSuchIcon' }), true)).toBeNull();
    expect(displayedIcon(el({ icon: 'createLucideIcon' }), true)).toBeNull();
    expect(displayedIcon(el({ icon: 'Icon' }), true)).toBeNull();
    expect(displayedIcon(el({ icon: 'icons' }), true)).toBeNull();
    expect(displayedIcon(el({ icon: 'User' }, { isGroup: true }), true)).toBeNull();
    expect(displayedIcon(el({ icon: 'User' }, { isAnnotation: true }), true)).toBeNull();
  });

  it('takes a custom icon once it is on this device', () => {
    expect(displayedIcon(el({ icon: 'custom:abc' }), true)).toBeNull();
    useCustomIconStore.setState({ icons: new Map([['abc', { id: 'abc', name: 'Abc', svg: '<svg viewBox="0 0 24 24"><path d="M0 0" fill="currentColor"/></svg>', createdAt: new Date() }]]) as never });
    expect(displayedIcon(el({ icon: 'custom:abc' }), true)).toBe('custom:abc');
  });
});

describe('icon of the tag', () => {
  beforeEach(() => {
    const tagSet = (name: string, icon: string | null, iconColor?: string) =>
      [name, { id: name, name, description: '', defaultVisual: { color: null, shape: null, icon, iconColor }, suggestedProperties: [], isBuiltIn: false }] as const;
    useTagSetStore.setState({ tagSets: new Map([tagSet('Lieu', null), tagSet('Personne', 'User', '#2563eb')]) as never });
  });

  it('shows the icon of the first tag that has one when the element has none of its own', () => {
    // Tagged before its tag had an icon: no copy on the element
    expect(displayedIcon(el({ icon: null }, { tags: ['Lieu', 'personne'] }), true)).toBe('User');
    expect(displayedIcon(el({ icon: 'Home' }, { tags: ['Personne'] }), true)).toBe('Home');
    expect(displayedIcon(el({ icon: null }, { tags: ['Lieu'] }), true)).toBeNull();
    expect(displayedIcon(el({ icon: null }, { tags: ['Personne'] }), false)).toBeNull();
  });

  it('shows no icon once it was removed from the element', () => {
    expect(displayedIcon(el({ icon: NO_ICON }, { tags: ['Personne'] }), true)).toBeNull();
  });

  it("takes the colour set with the tag's icon, the element's own first", () => {
    expect(elementIconColor(el({ icon: null }, { tags: ['Personne'] }), false)).toBe('#2563eb');
    expect(elementIconColor(el({ icon: null, iconColor: '#dc2626' }, { tags: ['Personne'] }), false)).toBe('#dc2626');
  });
});

describe('elementIconColor', () => {
  it('uses the icon colour, else dark or light after the background', () => {
    expect(elementIconColor(el({ iconColor: '#dc2626' }), false)).toBe('#dc2626');
    expect(elementIconColor(el({ color: '#ffffff' }), false)).toBe('#111827');
    expect(elementIconColor(el({ color: '#111111' }), false)).toBe('#ffffff');
  });

  it('falls back to automatic on an unsafe colour', () => {
    expect(elementIconColor(el({ color: '#ffffff', iconColor: 'red" onload="x' }), false)).toBe('#111827');
  });
});

describe('iconSvgMarkup', () => {
  it('draws a Lucide icon as a standalone SVG in the colour', () => {
    const svg = iconSvgMarkup('User', '#dc2626', 20)!;
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="20" height="20" viewBox="0 0 24 24"/);
    expect(svg).toContain('stroke="#dc2626"');
    expect(svg).toContain('<circle cx="12" cy="7" r="4"/>');
    expect(svg).not.toContain('key=');
  });

  it('sets the size and colour of a custom icon', () => {
    useCustomIconStore.setState({ icons: new Map([['abc', { id: 'abc', name: 'Abc', svg: '<svg viewBox="0 0 24 24"><path d="M0 0" fill="currentColor"/></svg>', createdAt: new Date() }]]) as never });
    expect(iconSvgMarkup('custom:abc', '#2563eb', 16)).toBe('<svg width="16" height="16" color="#2563eb" viewBox="0 0 24 24"><path d="M0 0" fill="currentColor"/></svg>');
  });

  it('gives nothing for an unknown icon, and a safe colour only', () => {
    expect(iconSvgMarkup('NoSuchIcon', '#000', 16)).toBeNull();
    expect(iconSvgMarkup('User', '"/><script>', 16)).toContain('stroke="#111827"');
  });
});
