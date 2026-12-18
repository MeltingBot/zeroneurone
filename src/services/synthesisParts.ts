/**
 * Parts plugins add to the synthesis (`synthesis:parts`): checked, gathered
 * before writing, and laid out as plain text in each format. A plugin hands
 * over text, never markup.
 */
import type { SynthesisBlock, SynthesisPartContext, SynthesisPartExtension } from '../types/plugins';
import { escapeHtml } from '../utils/escapeHtml';
import { pluginIdOf } from '../plugins/pluginRegistry';

/** Key of a plugin part in the order of the parts */
export const PLUGIN_PART_PREFIX = 'plugin:';
export type PluginPartKey = `plugin:${string}`;

/** A plugin part ready to write */
export interface PluginPart {
  key: PluginPartKey;
  title: string;
  blocks: SynthesisBlock[];
}

export function isPluginPartKey(key: unknown): key is PluginPartKey {
  return typeof key === 'string' && key.startsWith(PLUGIN_PART_PREFIX) && key.length > PLUGIN_PART_PREFIX.length;
}

/** Key of an extension: its plugin and its id, so two plugins never clash */
export function pluginPartKey(ext: SynthesisPartExtension): PluginPartKey {
  return `${PLUGIN_PART_PREFIX}${ext.pluginId ?? pluginIdOf(ext) ?? ''}:${ext.id}`;
}

/** Limits that keep one part from swamping the synthesis */
const MAX_BLOCKS = 200;
const MAX_ROWS = 5000;
const MAX_COLUMNS = 30;
const MAX_TEXT = 4000;

const text = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  const s = typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
  return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s;
};

/** What a plugin returned, kept to valid blocks of plain text */
export function sanitizeBlocks(raw: unknown): SynthesisBlock[] {
  if (!Array.isArray(raw)) return [];
  const out: SynthesisBlock[] = [];
  for (const b of raw.slice(0, MAX_BLOCKS)) {
    if (!b || typeof b !== 'object') continue;
    const block = b as Record<string, unknown>;
    if (block.type === 'heading' || block.type === 'paragraph') {
      const t = text(block.text);
      if (t) out.push({ type: block.type, text: t });
    } else if (block.type === 'list' && Array.isArray(block.items)) {
      const items = block.items.slice(0, MAX_ROWS).map(text).filter(Boolean);
      if (items.length > 0) out.push({ type: 'list', items });
    } else if (block.type === 'table' && Array.isArray(block.columns) && Array.isArray(block.rows)) {
      const columns = block.columns.slice(0, MAX_COLUMNS).map(text);
      if (columns.length === 0) continue;
      const rows = block.rows.slice(0, MAX_ROWS)
        .filter((r): r is unknown[] => Array.isArray(r))
        .map((r) => columns.map((_, i) => text(r[i])));
      out.push({ type: 'table', columns, rows });
    }
  }
  return out;
}

/**
 * The plugin parts to write, in the order given: each one built for the
 * context, a part that fails or writes nothing left out without stopping the
 * others.
 */
export async function buildPluginParts(
  order: readonly string[],
  extensions: readonly SynthesisPartExtension[],
  context: SynthesisPartContext,
  excluded: readonly string[] = [],
): Promise<PluginPart[]> {
  const byKey = new Map(extensions.map((ext) => [pluginPartKey(ext), ext]));
  const skip = new Set(excluded);
  const parts: PluginPart[] = [];
  for (const key of order) {
    if (!isPluginPartKey(key) || skip.has(key)) continue;
    const ext = byKey.get(key);
    if (!ext) continue;
    try {
      const blocks = sanitizeBlocks(await ext.build(context));
      if (blocks.length > 0) parts.push({ key, title: text(ext.label) || ext.id, blocks });
    } catch (err) {
      console.error(`[synthesis] part "${key}" not written:`, err);
    }
  }
  return parts;
}

/** A part as HTML: every text escaped */
export function pluginPartHTML(part: PluginPart): string {
  let out = `  <section class="plugin-part">\n    <h2>${escapeHtml(part.title)}</h2>\n`;
  for (const b of part.blocks) {
    if (b.type === 'heading') out += `    <h3>${escapeHtml(b.text)}</h3>\n`;
    else if (b.type === 'paragraph') out += `    <p>${escapeHtml(b.text)}</p>\n`;
    else if (b.type === 'list') out += `    <ul>${b.items.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>\n`;
    else {
      out += `    <table>\n      <tr>${b.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr>\n`;
      for (const r of b.rows) out += `      <tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>\n`;
      out += `    </table>\n`;
    }
  }
  return out + `  </section>\n`;
}

/** Text safe in a Markdown line: no markup taken from the plugin */
export function markdownText(value: string): string {
  return value
    .replace(/\r?\n|\r/g, ' ')
    .replace(/([\\`*_[\]<>#|])/g, '\\$1');
}

/** A part as Markdown */
export function pluginPartMarkdown(part: PluginPart): string {
  let out = `## ${markdownText(part.title)}\n\n`;
  for (const b of part.blocks) {
    if (b.type === 'heading') out += `### ${markdownText(b.text)}\n\n`;
    else if (b.type === 'paragraph') out += `${markdownText(b.text)}\n\n`;
    else if (b.type === 'list') out += b.items.map((i) => `- ${markdownText(i)}`).join('\n') + '\n\n';
    else {
      const cell = (c: string) => markdownText(c) || ' ';
      out += `| ${b.columns.map(cell).join(' | ')} |\n`;
      out += `|${b.columns.map(() => '---').join('|')}|\n`;
      for (const r of b.rows) out += `| ${r.map(cell).join(' | ')} |\n`;
      out += '\n';
    }
  }
  return out;
}
