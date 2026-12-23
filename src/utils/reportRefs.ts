/**
 * [[Label|id]]: a reference to an element or a link inside report text.
 * One pattern for everything that reads or rewrites report content.
 *
 * Ids are UUIDs, in any case; the short ids some hand-written archives use
 * are matched too. They are kept to word characters and hyphens, so an id is
 * safe to put in a URL (#element:id) or an HTML attribute.
 *
 * In a table the pipe may already be escaped ([[Label\|id]], as GFM asks):
 * that is the same reference, the backslash is not part of the label.
 */
export const REPORT_REF_SOURCE = String.raw`\[\[([^\]|]+?)\\?\|([\w-]+)\]\]`;

/** Older form, still found in some content: [Label](#element:id) */
export const LEGACY_ELEMENT_LINK_SOURCE = String.raw`\[([^\]]+)\]\(#element:([\w-]+)\)`;

/** A fresh global regex: label in group 1, id in group 2 */
export function reportRefRegex(): RegExp {
  return new RegExp(REPORT_REF_SOURCE, 'g');
}

export function replaceReportRefs(content: string, replace: (label: string, id: string) => string): string {
  return content.replace(reportRefRegex(), (_match, label: string, id: string) => replace(label, id));
}

/**
 * References with their pipe escaped ([[Label\|id]]), for a Markdown reader:
 * in a GFM table the pipe would split the cell. The reader gives the
 * reference back whole, to be turned into a link afterwards.
 */
export function escapeRefPipes(markdown: string): string {
  return replaceReportRefs(markdown, (label, id) => `[[${label}\\|${id}]]`);
}

/** The labels alone, references dropped */
export function stripReportRefs(content: string): string {
  return replaceReportRefs(content, (label) => label);
}
