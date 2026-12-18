import type { Dossier } from '../types';
import { dateLocale } from './dates';

/**
 * Generate a UUID v4
 */
export function generateUUID(): string {
  return crypto.randomUUID();
}

/**
 * Parse a pasted date string in common formats into a Date, so dates can be
 * pasted into native date inputs (which otherwise reject free text).
 * Accepts ISO (2000-04-18), and slash/dot/dash separated values, day-first by
 * default (18/04/2000) — matching the European display — but disambiguates when
 * a part is > 12 (handles 04/18/2000 too). An optional trailing time (HH:MM[:SS])
 * is parsed as well; date-only values are local midnight (a whole day).
 * An ISO date-time carrying its zone (`Z`, `+02:00`) is that exact instant.
 * Returns null when the text isn't a recognizable date.
 */
const ZONED_ISO_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

export function parseFlexibleDate(text: string): Date | null {
  if (!text) return null;
  const s = text.trim();
  if (!s) return null;

  // Zoned ISO timestamp (logs, APIs, exports): keep the exact instant
  if (ZONED_ISO_RE.test(s)) {
    const exact = new Date(s.replace(' ', 'T'));
    return Number.isNaN(exact.getTime()) ? null : exact;
  }

  const timeMatch = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  const hasTime = !!timeMatch;
  const hours = hasTime ? parseInt(timeMatch![1], 10) : 0;
  const minutes = hasTime ? parseInt(timeMatch![2], 10) : 0;
  const seconds = hasTime && timeMatch![3] ? parseInt(timeMatch![3], 10) : 0;
  if (hours > 23 || minutes > 59 || seconds > 59) return null;

  let year: number, month: number, day: number;
  const iso = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    year = +iso[1]; month = +iso[2]; day = +iso[3];
  } else {
    const dmy = s.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
    if (!dmy) return null;
    const a = +dmy[1], b = +dmy[2];
    year = +dmy[3];
    if (year < 100) year += year < 50 ? 2000 : 1900;
    if (a > 12 && b <= 12) { day = a; month = b; }
    else if (b > 12 && a <= 12) { month = a; day = b; }
    else { day = a; month = b; } // default day-first (European)
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day, hours, minutes, seconds, 0);
  // Reject impossible dates (e.g. 31/02 rolled over by the Date constructor).
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

/**
 * Format a Date for copying to the clipboard as `DD/MM/YYYY` (optionally with
 * ` HH:MM`). The result round-trips through {@link parseFlexibleDate}.
 */
export function formatDateForCopy(date: Date, withTime = false): string {
  const d = String(date.getDate()).padStart(2, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const y = date.getFullYear();
  let out = `${d}/${m}/${y}`;
  if (withTime) {
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    out += ` ${hh}:${mm}`;
  }
  return out;
}

/**
 * Convert ArrayBuffer to hex string
 */
export function bufferToHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Validate that a URL is safe for external fetch (anti-SSRF).
 * Rejects private/loopback IPs, non-http(s) protocols.
 */
export function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const h = parsed.hostname;
    if (/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|127\.|0\.0\.0\.0|localhost|\[::1\])/.test(h)) return false;
    return true;
  } catch {
    return false;
  }
}

/** A real extension: short and alphanumeric. Anything else is not one. */
const EXTENSION_PATTERN = /^[a-z0-9]{1,8}$/;

/**
 * Get file extension from filename.
 *
 * Returns 'bin' unless the name actually carries a plausible extension. Two
 * cases matter beyond tidiness: a name without any dot used to return the whole
 * name, and filenames reach us from imported archives and collaboration peers,
 * while the result is concatenated into an OPFS handle name ("<hash>.<ext>").
 */
export function getExtension(filename: string): string {
  const parts = filename.split('.');
  if (parts.length < 2) return 'bin';
  const ext = parts.pop()!.toLowerCase();
  return EXTENSION_PATTERN.test(ext) ? ext : 'bin';
}

/**
 * "now", "5 min ago", "yesterday"… in the UI language, up to a week; the
 * date beyond.
 */
export function formatRelativeTime(date: Date, language: string | undefined): string {
  const locale = dateLocale(language);
  const diffSec = Math.round((date.getTime() - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
  if (Math.abs(diffSec) < 60) return rtf.format(0, 'second');
  const diffMin = Math.round(diffSec / 60);
  if (Math.abs(diffMin) < 60) return rtf.format(diffMin, 'minute');
  const diffHour = Math.round(diffMin / 60);
  if (Math.abs(diffHour) < 24) return rtf.format(diffHour, 'hour');
  const diffDay = Math.round(diffHour / 24);
  if (Math.abs(diffDay) < 7) return rtf.format(diffDay, 'day');
  return date.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
}

/**
 * Sanitize a label for use in [[Label|uuid]] wiki-style links.
 * Escapes special characters that would break the link format:
 * - | (pipe) is replaced with similar Unicode character
 * - ]] (closing brackets) are replaced with similar Unicode character
 * Falls back to a short ID if the label is empty.
 */
export function sanitizeLinkLabel(label: string, id: string): string {
  if (!label || label.trim() === '') {
    return `#${id.slice(-6)}`;
  }
  return label
    .replace(/\|/g, '\u2223') // ∣ (divides)
    .replace(/\]\]/g, '\u3015'); // 〕 (right tortoise shell bracket)
}

/** True if the string looks like an http(s) or www URL. */
export function isUrl(str: unknown): boolean {
  if (typeof str !== 'string' || !str) return false;
  const t = str.trim();
  return t.startsWith('http://') || t.startsWith('https://') || t.startsWith('www.');
}

/** Normalize a URL-ish string to a safe http(s) URL (adds https:// when missing). */
export function toUrl(str: string): string {
  const t = str.trim();
  if (t.startsWith('www.')) return `https://${t}`;
  if (/^https?:\/\//i.test(t)) return t;
  return `https://${t}`;
}

/**
 * Drop the device-local fields of a dossier before it leaves the device
 * (export, backup). `lastSharedKey` is the E2E key of the last shared session:
 * anyone holding the file could otherwise join that session.
 */
export function stripLocalOnlyDossierFields(dossier: Dossier): Dossier {
  const { lastSharedKey: _key, lastSharedAsync: _async, lastSharedWriteKey: _wkey, lastSharedWriteSeed: _wseed, origin: _origin, hiddenInDiscreet: _hidden, importedFiles: _importedFiles, lakeChangedAt: _lakeChangedAt, ...rest } = dossier;
  return rest;
}
