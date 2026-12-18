// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import JSZip from 'jszip';
import {
  buildPluginParts, isPluginPartKey, markdownText, pluginPartHTML, pluginPartKey, pluginPartMarkdown, sanitizeBlocks,
  type PluginPart,
} from './synthesisParts';
import { reportService, DEFAULT_REPORT_OPTIONS, normalizeSectionOrder, REPORT_SECTIONS } from './reportService';
import type { SynthesisPartExtension } from '../types/plugins';
import { registerPlugin, unregisterPlugin } from '../plugins/pluginRegistry';

vi.mock('i18next', () => ({
  default: { t: (key: string) => key, language: 'fr', changeLanguage: () => {} },
}));

const ctx = { dossierId: 'd1', elementIds: ['a'], wholeDossier: false, language: 'fr' };
const ext = (id: string, build: SynthesisPartExtension['build'], pluginId = 'demo'): SynthesisPartExtension =>
  ({ id, label: `Part ${id}`, build, pluginId });

describe('synthesis parts from plugins', () => {
  it('keys a part by plugin and id', () => {
    expect(pluginPartKey(ext('x', async () => null))).toBe('plugin:demo:x');
    expect(isPluginPartKey('plugin:demo:x')).toBe(true);
    expect(isPluginPartKey('plugin:')).toBe(false);
    expect(isPluginPartKey('elements')).toBe(false);
  });

  it('keys a part by the plugin it was registered for', () => {
    const bare = { id: 'sources', label: 'Sources', build: async () => null };
    registerPlugin('synthesis:parts', bare, 'fn-demo');
    expect(pluginPartKey(bare)).toBe('plugin:fn-demo:sources');
    unregisterPlugin('synthesis:parts', (e) => e === bare);
  });

  it('keeps only plain text blocks', () => {
    expect(sanitizeBlocks([
      { type: 'paragraph', text: 'ok' },
      { type: 'paragraph', text: { evil: true } },
      { type: 'html', text: '<b>x</b>' },
      { type: 'table', columns: ['A', 'B'], rows: [['1', 2, 'extra'], 'bad', [null]] },
      { type: 'list', items: ['i', 3, null] },
      null,
    ])).toEqual([
      { type: 'paragraph', text: 'ok' },
      { type: 'table', columns: ['A', 'B'], rows: [['1', '2'], ['', '']] },
      { type: 'list', items: ['i', '3'] },
    ]);
    expect(sanitizeBlocks('nope')).toEqual([]);
  });

  it('builds the included parts in order, a failing one left out', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const seen: unknown[] = [];
    const parts = await buildPluginParts(
      ['plugin:demo:b', 'elements', 'plugin:demo:a', 'plugin:demo:boom', 'plugin:demo:off', 'plugin:gone:x', 'plugin:demo:empty'],
      [
        ext('a', async (c) => { seen.push(c); return [{ type: 'paragraph', text: 'A' }]; }),
        ext('b', async () => [{ type: 'paragraph', text: 'B' }]),
        ext('boom', async () => { throw new Error('x'); }),
        ext('off', async () => [{ type: 'paragraph', text: 'never' }]),
        ext('empty', async () => null),
      ],
      ctx,
      ['plugin:demo:off'],
    );
    expect(parts.map((p) => p.key)).toEqual(['plugin:demo:b', 'plugin:demo:a']);
    expect(parts[1].title).toBe('Part a');
    expect(seen).toEqual([ctx]);
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });

  const part: PluginPart = {
    key: 'plugin:demo:a',
    title: 'Sources <b>',
    blocks: [
      { type: 'heading', text: 'Fichiers' },
      { type: 'paragraph', text: '<script>alert(1)</script>' },
      { type: 'list', items: ['un', 'deux'] },
      { type: 'table', columns: ['Nom', 'Note'], rows: [['a|b', 'ligne\nsuivante']] },
    ],
  };

  it('escapes the text in HTML', () => {
    const html = pluginPartHTML(part);
    expect(html).toContain('<h2>Sources &lt;b&gt;</h2>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('<td>a|b</td>');
  });

  it('keeps Markdown tables whole', () => {
    const md = pluginPartMarkdown(part);
    expect(md).toContain('## Sources \\<b\\>');
    expect(md).toContain('| a\\|b | ligne suivante |');
    expect(md).toContain('- un\n- deux');
    expect(markdownText('*x* [y](z)')).toBe('\\*x\\* \\[y\\](z)');
  });

  describe('in the synthesis', () => {
    const dossier = { id: 'd1', name: 'Enquête', description: 'Contexte', createdAt: new Date(), updatedAt: new Date() } as never;
    const options = {
      ...DEFAULT_REPORT_OPTIONS, title: 'Rapport', includeSummary: false, includeInsights: false, includeTimeline: false,
      includeElements: false, includeLinks: false,
      sectionOrder: normalizeSectionOrder(['plugin:demo:a', 'description']),
      pluginParts: [part],
    };

    it('keeps a plugin part in the stored order, even unknown now', () => {
      expect(normalizeSectionOrder(['plugin:x:y', 'fiches', 'plugin:x:y'])).toEqual(['plugin:x:y', 'fiches', ...REPORT_SECTIONS.filter((s) => s !== 'fiches')]);
    });

    it('writes it in its place in HTML, Markdown and JSON', () => {
      const html = reportService.generate('html', dossier, [], [], [], options, 'fr');
      expect(html.indexOf('Sources &lt;b&gt;')).toBeGreaterThan(0);
      expect(html.indexOf('Sources &lt;b&gt;')).toBeLessThan(html.indexOf('class="description'));
      const md = reportService.generate('markdown', dossier, [], [], [], options, 'fr');
      expect(md.indexOf('## Sources')).toBeLessThan(md.indexOf('Contexte'));
      const json = JSON.parse(reportService.generate('extended-json', dossier, [], [], [], options, 'fr'));
      expect(json.pluginParts).toEqual([{ key: part.key, title: part.title, blocks: part.blocks }]);
    });

    it('skips a part no plugin wrote', () => {
      const html = reportService.generate('html', dossier, [], [], [], { ...options, pluginParts: [] }, 'fr');
      expect(html).not.toContain('plugin-part');
    });

    it('writes it in Word', async () => {
      const blob = await reportService.generateDocx(dossier, [], [], [], options, 'fr');
      const zip = await JSZip.loadAsync(await blob.arrayBuffer());
      const xml = await zip.file('word/document.xml')!.async('string');
      expect(xml).toContain('Sources &lt;b&gt;');
      expect(xml).toContain('a|b');
      expect(xml.indexOf('Sources &lt;b&gt;')).toBeLessThan(xml.indexOf('Contexte'));
    });
  });
});
