/**
 * An element drawn as its icon, in place of its label or media: the icon and
 * its colour are copied onto the element from its main tag (as its colour and
 * shape are), so they travel with the dossier and its collaborators.
 *
 * One place resolves the icon and builds its markup, for the canvas, the map
 * and the SVG exports alike.
 */
import * as Lucide from 'lucide-react';
import { useCustomIconStore } from '../stores/customIconStore';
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
 * The icon an element is drawn as, null when it is drawn as usual: option off,
 * no icon, an icon unknown here (a custom icon not imported on this device),
 * or a group or an annotation.
 */
export function displayedIcon(element: Pick<Element, 'visual' | 'isGroup' | 'isAnnotation'>, enabled: boolean | undefined): string | null {
  if (!enabled || element.isGroup || element.isAnnotation) return null;
  const name = element.visual?.icon;
  return iconResolves(name) ? name : null;
}

/** Colour of the icon on the element: its own, else dark or light after the background */
export function elementIconColor(visual: Element['visual'], dark: boolean): string {
  const background = getThemeAwareColor(visual.color, dark);
  const auto = isLightColor(background) ? '#111827' : '#ffffff';
  const own = visual.iconColor ? safeColor(visual.iconColor, '') : '';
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
