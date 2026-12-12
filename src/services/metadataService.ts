import type { Property, GeoCoordinates } from '../types';
import { loadPdfjs } from './pdfjsLoader';
import { isEmlFile } from '../utils/fileTypes';

export interface ExtractedMetadata {
  properties: Property[];
  geo?: GeoCoordinates;
}

// MIME types that support EXIF
const EXIF_MIME_TYPES = ['image/jpeg', 'image/tiff', 'image/webp'];

// Office MIME types (OOXML)
const OFFICE_MIME_TYPES = [
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
];

/**
 * Parse PDF date format D:YYYYMMDDHHmmSS±HH'mm' to Date
 */
function parsePdfDate(raw: string): Date | null {
  if (!raw) return null;
  const s = raw.startsWith('D:') ? raw.slice(2) : raw;
  // Format: YYYYMMDDHHmmSS±HH'mm' (parts after YYYY are optional)
  const match = s.match(
    /^(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([+-Z])?(\d{2})?'?(\d{2})?'?$/
  );
  if (!match) return null;

  const [, year, month, day, hour, min, sec, tzSign, tzHour, tzMin] = match;
  const dateStr = `${year}-${month || '01'}-${day || '01'}T${hour || '00'}:${min || '00'}:${sec || '00'}`;

  if (tzSign && tzSign !== 'Z' && tzHour) {
    const offset = `${tzSign}${tzHour}:${tzMin || '00'}`;
    return new Date(dateStr + offset);
  }
  // `Z` is UTC; without zone the PDF spec leaves it unknown: read it as the
  // local wall clock, like every other zone-less date in the app
  return new Date(tzSign === 'Z' ? dateStr + 'Z' : dateStr);
}

/**
 * Extract metadata from PDF using pdf.js
 */
async function extractPdfMetadata(arrayBuffer: ArrayBuffer): Promise<ExtractedMetadata | null> {
  const pdfjsLib = await loadPdfjs();

  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const meta = await pdf.getMetadata();
  const info = meta?.info as Record<string, unknown> | undefined;

  const properties: Property[] = [];

  // Descriptive fields: the Info dictionary first, XMP (Dublin Core) when it
  // is empty there; some producers fill only one of the two.
  const xmp = meta?.metadata as { get(name: string): unknown } | null | undefined;
  const text = (value: unknown): string | null => {
    const v = Array.isArray(value) ? value.filter((x) => typeof x === 'string').join(', ') : value;
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  };
  const described: [string, unknown, string][] = [
    ['Auteur', info?.Author, 'dc:creator'],
    ['Titre', info?.Title, 'dc:title'],
    ['Sujet', info?.Subject, 'dc:description'],
    ['Mots-clés', info?.Keywords, 'pdf:keywords'],
  ];
  for (const [key, fromInfo, xmpName] of described) {
    const value = text(fromInfo) ?? text(xmp?.get(xmpName));
    if (value) properties.push({ key, value, type: 'text' });
  }

  if (info) {
    if (info.Producer && typeof info.Producer === 'string') {
      properties.push({ key: 'Producteur', value: info.Producer, type: 'text' });
    }
    if (info.Creator && typeof info.Creator === 'string') {
      properties.push({ key: 'Créateur', value: info.Creator, type: 'text' });
    }
    if (info.CreationDate && typeof info.CreationDate === 'string') {
      const date = parsePdfDate(info.CreationDate);
      if (date && !isNaN(date.getTime())) {
        properties.push({ key: 'Créé le', value: date, type: 'datetime' });
      }
    }
    if (info.ModDate && typeof info.ModDate === 'string') {
      const date = parsePdfDate(info.ModDate);
      if (date && !isNaN(date.getTime())) {
        properties.push({ key: 'Modifié le', value: date, type: 'datetime' });
      }
    }
    if (info.PDFFormatVersion) {
      properties.push({ key: 'Format PDF', value: String(info.PDFFormatVersion), type: 'text' });
    }
    if (info.IsAcroFormPresent) {
      properties.push({ key: 'Contient des formulaires', value: true, type: 'boolean' });
    }
  }

  properties.push({ key: 'Nombre de pages', value: pdf.numPages, type: 'number' });

  return properties.length > 0 ? { properties } : null;
}

/**
 * Extract EXIF metadata from images using exifr
 */
async function extractExifMetadata(file: File): Promise<ExtractedMetadata | null> {
  const exifr = await import('exifr');

  const data = await exifr.default.parse(file, {
    gps: true,
    exif: true,
    iptc: false,
    xmp: false,
  });

  if (!data) return null;

  const properties: Property[] = [];
  let geo: GeoCoordinates | undefined;

  if (data.Make) {
    properties.push({ key: 'Appareil (fabricant)', value: String(data.Make), type: 'text' });
  }
  if (data.Model) {
    properties.push({ key: 'Appareil (modèle)', value: String(data.Model), type: 'text' });
  }
  if (data.DateTimeOriginal) {
    const date = data.DateTimeOriginal instanceof Date
      ? data.DateTimeOriginal
      : new Date(data.DateTimeOriginal);
    if (!isNaN(date.getTime())) {
      properties.push({ key: 'Date de prise de vue', value: date, type: 'datetime' });
    }
  }
  if (data.ImageWidth && data.ImageHeight) {
    properties.push({ key: 'Dimensions', value: `${data.ImageWidth} x ${data.ImageHeight}`, type: 'text' });
  } else if (data.ExifImageWidth && data.ExifImageHeight) {
    properties.push({ key: 'Dimensions', value: `${data.ExifImageWidth} x ${data.ExifImageHeight}`, type: 'text' });
  }
  if (data.ExposureTime) {
    const exposure = data.ExposureTime < 1
      ? `1/${Math.round(1 / data.ExposureTime)}s`
      : `${data.ExposureTime}s`;
    properties.push({ key: 'Exposition', value: exposure, type: 'text' });
  }
  if (data.FNumber) {
    properties.push({ key: 'Ouverture', value: `f/${data.FNumber}`, type: 'text' });
  }
  if (data.ISO) {
    properties.push({ key: 'ISO', value: Number(data.ISO), type: 'number' });
  }
  if (data.FocalLength) {
    properties.push({ key: 'Focale', value: `${data.FocalLength}mm`, type: 'text' });
  }
  if (data.Software) {
    properties.push({ key: 'Logiciel', value: String(data.Software), type: 'text' });
  }

  // GPS coordinates
  if (data.latitude != null && data.longitude != null) {
    // Degrees-minutes-seconds conversion leaves float noise (-0.21000000000000002):
    // 7 decimals is ~1 cm, far below GPS precision
    geo = { lat: Number(data.latitude.toFixed(7)), lng: Number(data.longitude.toFixed(7)) };
  }

  if (properties.length === 0 && !geo) return null;
  return { properties, geo };
}

/**
 * Extract metadata from DOCX/XLSX/PPTX via JSZip (Dublin Core in docProps/)
 */
async function extractOfficeMetadata(arrayBuffer: ArrayBuffer): Promise<ExtractedMetadata | null> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(arrayBuffer);

  const properties: Property[] = [];

  // Parse docProps/core.xml (Dublin Core)
  const coreXml = await zip.file('docProps/core.xml')?.async('text');
  if (coreXml) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(coreXml, 'application/xml');

    const creator = doc.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', 'creator')[0]?.textContent;
    if (creator) {
      properties.push({ key: 'Auteur', value: creator, type: 'text' });
    }

    const lastModifiedBy = doc.getElementsByTagNameNS('http://schemas.openxmlformats.org/package/2006/metadata/core-properties', 'lastModifiedBy')[0]?.textContent;
    if (lastModifiedBy) {
      properties.push({ key: 'Modifié par', value: lastModifiedBy, type: 'text' });
    }

    const created = doc.getElementsByTagNameNS('http://purl.org/dc/terms/', 'created')[0]?.textContent;
    if (created) {
      const date = new Date(created);
      if (!isNaN(date.getTime())) {
        properties.push({ key: 'Créé le', value: date, type: 'datetime' });
      }
    }

    const modified = doc.getElementsByTagNameNS('http://purl.org/dc/terms/', 'modified')[0]?.textContent;
    if (modified) {
      const date = new Date(modified);
      if (!isNaN(date.getTime())) {
        properties.push({ key: 'Modifié le', value: date, type: 'datetime' });
      }
    }

    const title = doc.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', 'title')[0]?.textContent;
    if (title) {
      properties.push({ key: 'Titre', value: title, type: 'text' });
    }

    const subject = doc.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', 'subject')[0]?.textContent;
    if (subject) {
      properties.push({ key: 'Sujet', value: subject, type: 'text' });
    }
  }

  // Parse docProps/app.xml
  const appXml = await zip.file('docProps/app.xml')?.async('text');
  if (appXml) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(appXml, 'application/xml');
    const ns = 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties';

    const pages = doc.getElementsByTagNameNS(ns, 'Pages')[0]?.textContent;
    if (pages && Number(pages) > 0) {
      properties.push({ key: 'Nombre de pages', value: Number(pages), type: 'number' });
    }

    const words = doc.getElementsByTagNameNS(ns, 'Words')[0]?.textContent;
    if (words && Number(words) > 0) {
      properties.push({ key: 'Nombre de mots', value: Number(words), type: 'number' });
    }

    const application = doc.getElementsByTagNameNS(ns, 'Application')[0]?.textContent;
    if (application) {
      properties.push({ key: 'Application', value: application, type: 'text' });
    }
  }

  return properties.length > 0 ? { properties } : null;
}

/**
 * Extract metadata from an EML email file (headers, origin, attachments).
 */
async function extractEmlMetadata(arrayBuffer: ArrayBuffer): Promise<ExtractedMetadata | null> {
  const { parseEml, readFileAsLatin1 } = await import('./emlParser');
  const eml = parseEml(await readFileAsLatin1(arrayBuffer));

  const properties: Property[] = [];

  if (eml.from) properties.push({ key: 'Expéditeur', value: eml.from, type: 'text' });
  if (eml.to) properties.push({ key: 'Destinataire', value: eml.to, type: 'text' });
  if (eml.cc) properties.push({ key: 'Copie (Cc)', value: eml.cc, type: 'text' });
  if (eml.replyTo && eml.replyTo !== eml.from) {
    properties.push({ key: 'Répondre à', value: eml.replyTo, type: 'text' });
  }
  if (eml.returnPath) {
    const clean = eml.returnPath.replace(/^<|>$/g, '');
    // Only worth surfacing when it differs from the sender (spoofing hint)
    if (clean && eml.from && !eml.from.includes(clean)) {
      properties.push({ key: 'Chemin de retour', value: clean, type: 'text' });
    }
  }
  if (eml.subject) properties.push({ key: 'Sujet', value: eml.subject, type: 'text' });
  if (eml.date) properties.push({ key: "Date d'envoi", value: eml.date, type: 'datetime' });
  if (eml.messageId) properties.push({ key: 'Message-ID', value: eml.messageId, type: 'text' });
  if (eml.mailer) properties.push({ key: 'Client de messagerie', value: eml.mailer, type: 'text' });
  if (eml.originIp) properties.push({ key: "IP d'origine", value: eml.originIp, type: 'text' });
  if (eml.attachments.length > 0) {
    properties.push({ key: 'Pièces jointes', value: eml.attachments.length, type: 'number' });
    properties.push({
      key: 'Noms des pièces jointes',
      value: eml.attachments.map((a) => a.filename).join(', '),
      type: 'text',
    });
  }

  // Body URLs — capped so a marketing email doesn't flood the proposal list
  const MAX_LINKS = 10;
  const MAX_IMAGE_LINKS = 5;
  eml.links.slice(0, MAX_LINKS).forEach((url, i) => {
    properties.push({ key: eml.links.length > 1 ? `Lien ${i + 1}` : 'Lien', value: url, type: 'link' });
  });
  if (eml.links.length > MAX_LINKS) {
    properties.push({ key: 'Autres liens', value: eml.links.length - MAX_LINKS, type: 'number' });
  }
  eml.imageLinks.slice(0, MAX_IMAGE_LINKS).forEach((url, i) => {
    properties.push({
      key: eml.imageLinks.length > 1 ? `Image distante ${i + 1}` : 'Image distante',
      value: url,
      type: 'link',
    });
  });
  if (eml.imageLinks.length > MAX_IMAGE_LINKS) {
    properties.push({
      key: 'Autres images distantes',
      value: eml.imageLinks.length - MAX_IMAGE_LINKS,
      type: 'number',
    });
  }

  return properties.length > 0 ? { properties } : null;
}

/**
 * Main entry point: extract metadata from a file based on its MIME type.
 * Returns null if no metadata found or file type not supported.
 */
async function extractMetadata(file: File, arrayBuffer: ArrayBuffer): Promise<ExtractedMetadata | null> {
  try {
    if (file.type === 'application/pdf') {
      return await extractPdfMetadata(arrayBuffer);
    }

    if (EXIF_MIME_TYPES.includes(file.type)) {
      return await extractExifMetadata(file);
    }

    if (OFFICE_MIME_TYPES.includes(file.type)) {
      return await extractOfficeMetadata(arrayBuffer);
    }

    // Also detect Office files by extension if MIME type is generic
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (ext && ['docx', 'xlsx', 'pptx'].includes(ext)) {
      return await extractOfficeMetadata(arrayBuffer);
    }

    if (isEmlFile(file.name, file.type)) {
      return await extractEmlMetadata(arrayBuffer);
    }

    return null;
  } catch (error) {
    console.error('Metadata extraction error:', error);
    return null;
  }
}

/** One block of tags read from a file (EXIF, GPS, IPTC, XMP...), values as text */
export interface TagGroup {
  name: string;
  tags: [string, string][];
}

/** What an image says of itself: camera, shooting date, position */
export interface ImageTags {
  camera?: string;
  taken?: Date;
  gps?: { lat: number; lng: number };
  groups: TagGroup[];
}

const GROUP_NAMES: Record<string, string> = {
  ifd0: 'IFD0', exif: 'EXIF', gps: 'GPS', interop: 'Interop', iptc: 'IPTC',
  xmp: 'XMP', icc: 'ICC', jfif: 'JFIF', ihdr: 'IHDR',
};

const pad = (n: number) => String(n).padStart(2, '0');
function localStamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function tagText(value: unknown): string | null {
  if (value == null || value === '') return null;
  // EXIF dates carry no zone: exifr reads them as local time, shown as written
  if (value instanceof Date) return isNaN(value.getTime()) ? null : localStamp(value);
  if (ArrayBuffer.isView(value)) return `${value.byteLength} B`;
  if (Array.isArray(value)) {
    return value.length > 16 ? `[${value.length}]` : value.map((v) => tagText(v) ?? '').join(', ');
  }
  if (typeof value === 'number') return String(Number.isInteger(value) ? value : Number(value.toFixed(7)));
  return String(value);
}

/** Nested values (XMP) flattened to dotted keys */
function flattenTags(prefix: string, value: unknown, out: [string, string][]): void {
  if (value && typeof value === 'object' && !(value instanceof Date) && !Array.isArray(value) && !ArrayBuffer.isView(value)) {
    for (const [k, v] of Object.entries(value)) flattenTags(prefix ? `${prefix}.${k}` : k, v, out);
    return;
  }
  const text = tagText(value);
  if (text !== null) out.push([prefix, text]);
}

/**
 * Every tag exifr finds in an image, block by block, for reading (nothing is
 * written to the element). Null when the file holds none or cannot be read.
 */
async function readImageTags(file: File): Promise<ImageTags | null> {
  try {
    const exifr = await import('exifr');
    const raw = await exifr.default.parse(file, {
      tiff: true, exif: true, gps: true, interop: true, ifd1: false,
      iptc: true, xmp: true, icc: true, jfif: true, ihdr: true,
      userComment: true, makerNote: false, mergeOutput: false,
    }) as Record<string, unknown> | undefined;
    if (!raw) return null;
    const groups: TagGroup[] = [];
    for (const [key, block] of Object.entries(raw)) {
      const tags: [string, string][] = [];
      if (block && typeof block === 'object' && !ArrayBuffer.isView(block)) flattenTags('', block, tags);
      else flattenTags(key, block, tags);
      if (tags.length > 0) groups.push({ name: GROUP_NAMES[key] ?? key, tags });
    }
    if (groups.length === 0) return null;
    const ifd0 = (raw.ifd0 ?? {}) as Record<string, unknown>;
    const exif = (raw.exif ?? {}) as Record<string, unknown>;
    const gps = (raw.gps ?? {}) as Record<string, unknown>;
    const camera = [ifd0.Make, ifd0.Model].filter((v) => v != null && v !== '').join(' ') || undefined;
    const takenRaw = exif.DateTimeOriginal ?? exif.CreateDate;
    const taken = takenRaw instanceof Date && !isNaN(takenRaw.getTime()) ? takenRaw : undefined;
    const lat = gps.latitude, lng = gps.longitude;
    return {
      camera,
      taken,
      gps: typeof lat === 'number' && typeof lng === 'number'
        ? { lat: Number(lat.toFixed(7)), lng: Number(lng.toFixed(7)) } : undefined,
      groups,
    };
  } catch (error) {
    console.warn('Image tags unreadable:', error);
    return null;
  }
}

export const metadataService = { extractMetadata, readImageTags, localStamp };
