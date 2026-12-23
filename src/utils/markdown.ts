/**
 * Markdown as the exported reports show it (synthesis, interactive report,
 * DOCX): read like the editor of the app reads it (GFM, a line break is a
 * break), turned into HTML that is sanitized before it leaves the app.
 *
 * Notes and report sections come from imports and collaborators: none of the
 * HTML they produce can be trusted.
 */
import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import { escapeHtml, sanitizeUrl } from './escapeHtml';
import { escapeRefPipes } from './reportRefs';
import { BR_TAG } from './remarkBrTags';

/** How the reports read Markdown: GFM, a single line break is kept */
export const MARKDOWN_OPTIONS = { gfm: true, breaks: true } as const;

const REPORT_TAGS = [
  'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'del',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li',
  'blockquote', 'pre', 'code',
  'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'hr', 'span', 'div',
];
const REPORT_ATTRIBUTES = ['href', 'title', 'target', 'rel', 'class', 'align'];

/**
 * Raw HTML is shown as text, as the editor of the app shows it, except <br>. A link keeps
 * only a web, mail or in-page address, else it is its text alone; it opens in
 * a new tab, away from the report.
 */
const markdown = new Marked({
  ...MARKDOWN_OPTIONS,
  renderer: {
    html({ text }) {
      // <br> breaks the line (the only way in a table cell); other HTML is text
      if (BR_TAG.test(text.trim())) return '<br>';
      return escapeHtml(text);
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const url = sanitizeUrl(href);
      if (!url) return text;
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return `<a href="${escapeHtml(url)}"${titleAttr} target="_blank" rel="noopener noreferrer">${text}</a>`;
    },
  },
});

/**
 * HTML of a Markdown text, sanitized: only the tags of a report, links in a
 * new tab, raw HTML as text, no javascript: URL.
 * `extraAttributes` lets a report keep attributes of its own (data-element-id).
 */
export function markdownToSafeHtml(text: string, extraAttributes: readonly string[] = []): string {
  if (!text) return '';
  try {
    // [[Label|id]] in a table: its pipe must not split the cell
    const html = markdown.parse(escapeRefPipes(text), { async: false });
    return DOMPurify.sanitize(html, {
      ALLOWED_TAGS: REPORT_TAGS,
      ALLOWED_ATTR: [...REPORT_ATTRIBUTES, ...extraAttributes],
      ALLOW_DATA_ATTR: false,
    }) as string;
  } catch {
    return escapeHtml(text).replace(/\n/g, '<br>');
  }
}
