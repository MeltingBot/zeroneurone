/**
 * An element drawn as its icon, in place of its label or media: the icon and
 * its colour are copied onto the element from its main tag (as its colour and
 * shape are), so they travel with the dossier and its collaborators. The copy
 * is made when the element gets its first tag: an element tagged before its
 * tag had an icon has none of its own, and shows the one of its tag, unless
 * its icon was removed in Appearance (NO_ICON).
 *
 * One place resolves the icon and builds its markup, for the canvas, the map
 * and the SVG exports alike.
 */
import * as Lucide from 'lucide-react';
import { useCustomIconStore } from '../stores/customIconStore';
import { useTagSetStore } from '../stores/tagSetStore';
import { customIconIdFromName, isCustomIconName, type Element } from '../types';
import { escapeXml, safeColor } from './escapeHtml';
import { getThemeAwareColor, isLightColor } from './themeColors';

type IconNode = [string, Record<string, string>][];
type LucideComponent = { render: (props: object, ref: null) => { props: { iconNode: IconNode } } };

/**
 * Drawing of a Lucide icon by name, canonical ("CircleAlert") or alias
 * ("AlertCircle", as the icon picker and the built-in tag families name them);
 * null for anything else the package exports (Icon, createLucideIcon…).
 */
function lucideIconNode(name: string): IconNode | null {
  const exports = Lucide as unknown as Record<string, unknown>;
  const icons = exports.icons as Record<string, unknown>;
  const component = (Object.prototype.hasOwnProperty.call(icons, name) ? icons[name] : exports[name]) as LucideComponent | undefined;
  if (!component || typeof component.render !== 'function') return null;
  try {
    const nodes = component.render({}, null).props.iconNode;
    return Array.isArray(nodes) ? nodes : null;
  } catch {
    return null;
  }
}

/** Whether the name is a Lucide icon or a custom icon available on this device */
export function iconResolves(name: string | null | undefined): name is string {
  if (!name) return false;
  if (isCustomIconName(name)) return useCustomIconStore.getState().icons.has(customIconIdFromName(name));
  return lucideBody(name) !== null;
}

/**
 * Icon of an element removed in Appearance: unlike null (none set), the
 * element does not take its tag's. Empty, it reads as no icon everywhere else
 * (exports, imports, older versions).
 */
export const NO_ICON = '';

/** An element as its icon reads it: its visual, and its tags when it has none of its own */
type IconBearer = Pick<Element, 'visual'> & { tags?: readonly string[] };

/** The icon of the first of these tags that has one (tag families of this device), and its colour */
export function tagIcon(tags: readonly string[] | undefined): { name: string; color: string | null } | null {
  const { getByName } = useTagSetStore.getState();
  for (const tag of tags ?? []) {
    const visual = getByName(tag)?.defaultVisual;
    const name = visual?.icon;
    if (iconResolves(name)) return { name, color: visual?.iconColor ?? null };
  }
  return null;
}

/** The icon an element carries and the colour set with it: its own, else its tag's (none when removed) */
function iconOf(element: IconBearer): { name: string; color: string | null } | null {
  const own = element.visual?.icon;
  if (own === NO_ICON) return null;
  if (iconResolves(own)) return { name: own, color: element.visual.iconColor ?? null };
  return tagIcon(element.tags);
}

/**
 * The icon an element is drawn as, null when it is drawn as usual: option off,
 * no icon on it nor on its tags, an icon unknown here (a custom icon not
 * imported on this device), or a group or an annotation.
 */
export function displayedIcon(element: IconBearer & Pick<Element, 'isGroup' | 'isAnnotation'>, enabled: boolean | undefined): string | null {
  if (!enabled || element.isGroup || element.isAnnotation) return null;
  return iconOf(element)?.name ?? null;
}

/**
 * Colour of the icon on the element: its own, else the one set with its tag's
 * icon, else dark or light after the background
 */
export function elementIconColor(element: IconBearer, dark: boolean): string {
  const background = getThemeAwareColor(element.visual.color, dark);
  const auto = isLightColor(background) ? '#111827' : '#ffffff';
  const color = element.visual.iconColor || iconOf(element)?.color;
  const own = color ? safeColor(color, '') : '';
  return own ? getThemeAwareColor(own, dark) : auto;
}

const lucideCache = new Map<string, string | null>();

/** Inner drawing of a Lucide icon (its paths), cached */
function lucideBody(name: string): string | null {
  const cached = lucideCache.get(name);
  if (cached !== undefined) return cached;
  const nodes = lucideIconNode(name);
  if (!nodes) {
    lucideCache.set(name, null);
    return null;
  }
  const body = nodes.map(([tag, attrs]) => {
    const attributes = Object.entries(attrs)
      .filter(([key]) => key !== 'key')
      .map(([key, value]) => `${key}="${escapeXml(String(value))}"`)
      .join(' ');
    return `<${tag} ${attributes}/>`;
  }).join('');
  lucideCache.set(name, body);
  return body;
}

/**
 * Standalone SVG of an icon, drawn in `color`, `size` pixels square; null when
 * the name resolves to nothing. Custom icons were sanitized at import
 * (utils/svgIcon.ts) and drawn in currentColor, set here by `color`.
 */
export function iconSvgMarkup(name: string, color: string, size: number): string | null {
  const stroke = safeColor(color, '#111827');
  if (isCustomIconName(name)) {
    const custom = useCustomIconStore.getState().icons.get(customIconIdFromName(name));
    if (!custom) return null;
    return custom.svg.replace(/^\s*<svg\b/i, `<svg width="${size}" height="${size}" color="${stroke}"`);
  }
  if (!iconResolves(name)) return null;
  const body = lucideBody(name);
  if (body === null) return null;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}
