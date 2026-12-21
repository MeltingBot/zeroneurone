// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { markdownToSafeHtml } from './markdown';

describe('markdownToSafeHtml', () => {
  it('reads GFM as the editor of the app does', () => {
    const html = markdownToSafeHtml('1. un\n2. deux\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n~~barré~~\nligne');
    expect(html).toContain('<ol>');
    expect(html).toContain('<table>');
    expect(html).toContain('<del>barré</del>');
    expect(html).toContain('<br>');
  });

  it('shows raw HTML as text', () => {
    const html = markdownToSafeHtml('<img src=x onerror=alert(1)><script>alert(2)</script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;script&gt;');
  });

  it('breaks the line on <br>, the only way in a table cell', () => {
    const html = markdownToSafeHtml('| A | B |\n|---|---|\n| un<br>deux<br/>trois | x <b>y</b> |');
    const cells = [...html.matchAll(/<td>(.*?)<\/td>/g)].map((m) => m[1]);
    expect(cells).toEqual(['un<br>deux<br>trois', 'x &lt;b&gt;y&lt;/b&gt;']);
  });

  it('opens web links in a new tab and drops other addresses', () => {
    expect(markdownToSafeHtml('[site](https://example.com)')).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer">site</a>');
    const js = markdownToSafeHtml('[clic](javascript:alert(1))');
    expect(js).not.toContain('<a');
    expect(js).toContain('clic');
  });

  it('keeps an attribute only when asked', () => {
    expect(markdownToSafeHtml('x')).toBe('<p>x</p>\n');
    expect(markdownToSafeHtml('')).toBe('');
  });

  it('keeps a reference whole in a table cell', () => {
    const html = markdownToSafeHtml([
      '| Personne | Véhicule | Confiance |',
      '|---|---|---|',
      '| **[[Jean Exemple|11111111-aaaa]]** | [[Clio|33-cc]] | Élevée |',
    ].join('\n'));
    const cells = [...html.matchAll(/<td>(.*?)<\/td>/g)].map((m) => m[1]);
    expect(cells).toEqual(['<strong>[[Jean Exemple|11111111-aaaa]]</strong>', '[[Clio|33-cc]]', 'Élevée']);
  });

  it('keeps a reference whose pipe is already escaped whole in a cell', () => {
    const html = markdownToSafeHtml([
      '| Véhicule | Marque | VIN |',
      '|---|---|---|',
      '| **[[AA-000-ZZ\\|11-aa]]** | Exemple | **[[VF0000\\|22-bb]]** |',
    ].join('\n'));
    const cells = [...html.matchAll(/<td>(.*?)<\/td>/g)].map((m) => m[1]);
    expect(cells).toEqual(['<strong>[[AA-000-ZZ|11-aa]]</strong>', 'Exemple', '<strong>[[VF0000|22-bb]]</strong>']);
  });

  it('gives a reference back as written outside a table', () => {
    expect(markdownToSafeHtml('Voir [[Marie Test|22-bb]].')).toBe('<p>Voir [[Marie Test|22-bb]].</p>\n');
  });
});
