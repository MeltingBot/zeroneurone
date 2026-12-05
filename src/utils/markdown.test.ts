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
});
