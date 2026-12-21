/**
 * File type checks needed outside the parsers, kept apart so that using
 * them does not pull a lazily loaded parser into the main bundle.
 */

/** An email message (.eml) */
export function isEmlFile(name: string, mimeType: string): boolean {
  return mimeType === 'message/rfc822' || name.toLowerCase().endsWith('.eml');
}

/** A text file the preview shows as text */
export function isTextFile(name: string, mimeType: string): boolean {
  return !isEmlFile(name, mimeType)
    && (mimeType.startsWith('text/') || /\.(md|mdx|json|xml|csv|yaml|yml|toml|ini|conf|log)$/i.test(name));
}

/**
 * A file the preview window shows (image, PDF, video, audio, text, Word or
 * OpenDocument text, mail): the files panel and the canvas menu offer it.
 */
export function hasFilePreview(name: string, mimeType: string): boolean {
  return /^(image|video|audio)\//.test(mimeType) || mimeType === 'application/pdf'
    || /\.(docx|odt)$/i.test(name) || isEmlFile(name, mimeType) || isTextFile(name, mimeType);
}
