import JSZip from 'jszip';
import { db } from '../db/database';
import { generateUUID, bufferToHex, getExtension } from '../utils';
import type { Asset, AssetId, DossierId } from '../types';
import { useEncryptionStore } from '../stores/encryptionStore';
import { encryptOpfsBuffer, decryptOpfsBuffer, isOpfsEncrypted } from './encryption/opfsEncryption';
import { generateImageThumbnail } from '../utils/imageThumbnail';
import { decodedForThumbnail, imageDecoderFor } from '../plugins/imageDecoders';
import { ATTACHMENT_LIMITS } from '../utils/attachmentTypes';
import { safeDataImageUrl } from '../utils/escapeHtml';

import { loadPdfjs } from './pdfjsLoader';
import { isEmlFile } from '../utils/fileTypes';

// ============================================================================
// SECURITY LIMITS FOR FILE UPLOADS
// ============================================================================
// Limits and allowed types, shared with the mobile companion
const FILE_LIMITS = ATTACHMENT_LIMITS;

export class FileValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FileValidationError';
  }
}

/** The browser refuses its file storage (OPFS), as Safari's and Firefox's private browsing do: no file kept. */
export class FileStorageUnavailableError extends Error {
  readonly code = 'NO_OPFS';
  constructor() {
    super('OPFS is not available in this browser session');
    this.name = 'FileStorageUnavailableError';
  }
}

/** Whether `err` says the browser refuses its file storage (said to the analyst in a short toast). */
export function isFileStorageRefused(err: unknown): boolean {
  return err instanceof FileStorageUnavailableError;
}

class FileService {
  private root: FileSystemDirectoryHandle | null = null;
  private initialized = false;
  private opfsWritable: boolean | null = null;

  /**
   * Probe whether OPFS is actually writable — not just present. Some contexts
   * (notably private/incognito windows, restricted storage, or unsupported
   * browsers) expose `navigator.storage.getDirectory()` but fail on write, which
   * silently breaks media storage (assets stay stuck loading). Result is cached.
   */
  async isOpfsWritable(): Promise<boolean> {
    if (this.opfsWritable !== null) return this.opfsWritable;
    try {
      const root = await navigator.storage.getDirectory();
      const name = `.opfs-write-probe-${Date.now()}`;
      const handle = await root.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(new Uint8Array([1]));
      await writable.close();
      await root.removeEntry(name).catch(() => { /* best-effort cleanup */ });
      this.opfsWritable = true;
    } catch {
      this.opfsWritable = false;
    }
    return this.opfsWritable;
  }

  /** The DEK when encryption is active, null otherwise */
  private getDek(): Uint8Array | null {
    return useEncryptionStore.getState().dek;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;

    try {
      this.root = await navigator.storage.getDirectory();
      this.initialized = true;
    } catch (error) {
      console.error('Failed to initialize OPFS:', error);
      throw new FileStorageUnavailableError();
    }
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initialized) {
      await this.initialize();
    }
  }

  /**
   * Validate a file before saving
   * @throws FileValidationError if file is invalid
   */
  validateFile(file: File): void {
    this.validateSizeAndType(file.size, file.type, file.name);
  }

  /**
   * Validate synced asset metadata + binary size before writing to OPFS.
   * @throws FileValidationError if invalid.
   */
  private validateSyncedAsset(
    binarySize: number,
    mimeType: string,
    filename: string,
    declaredSize: number,
  ): void {
    // The size a peer announces counts as much as the bytes that arrived
    this.validateSizeAndType(Math.max(binarySize, declaredSize), mimeType, filename);
  }

  private validateSizeAndType(size: number, mimeType: string, filename: string): void {
    if (size > FILE_LIMITS.MAX_FILE_SIZE) {
      const maxMB = (FILE_LIMITS.MAX_FILE_SIZE / 1024 / 1024).toFixed(0);
      throw new FileValidationError(`Fichier trop volumineux. Taille max: ${maxMB} Mo`);
    }

    const ext = '.' + getExtension(filename).toLowerCase();
    // The extension decides. On the ZIP import path the MIME type is supplied by
    // the archive itself (importService builds the File from assetMeta.mimeType),
    // so an OR let an attacker satisfy whichever side was convenient.
    if (!FILE_LIMITS.ALLOWED_EXTENSIONS.has(ext)) {
      throw new FileValidationError(`Type de fichier non autorisé: ${mimeType || 'inconnu'} (${ext})`);
    }

    // An empty or generic type is the browser saying it does not know, not a
    // claim. Any other declared type has to be one we recognise.
    const mimeDeclared = mimeType && mimeType !== 'application/octet-stream';
    if (mimeDeclared && !FILE_LIMITS.ALLOWED_MIME_TYPES.has(mimeType)) {
      throw new FileValidationError(`Type de fichier non autorisé: ${mimeType} (${ext})`);
    }
  }

  /**
   * @param options.thumbnailDataUrl thumbnail the caller made itself (a plugin
   *   that can decode a format the browser cannot, e.g. HEIC), used only when
   *   ZN cannot make one. Must be a data:image URL.
   */
  async saveAsset(dossierId: DossierId, file: File, options?: { thumbnailDataUrl?: string | null }): Promise<Asset> {
    await this.ensureInitialized();

    this.validateFile(file);
    const suppliedThumbnail = safeDataImageUrl(options?.thumbnailDataUrl) || null;

    // 1. Calculate hash
    const arrayBuffer = await file.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
    const hash = bufferToHex(hashBuffer);

    // 2. Check if already exists (deduplication)
    const existing = await db.assets
      .where({ dossierId, hash })
      .first();

    if (existing) {
      // If existing asset has no thumbnail, try to generate one now
      if (!existing.thumbnailDataUrl) {
        const thumbnailDataUrl = (await this.generateThumbnail(file, arrayBuffer)) ?? suppliedThumbnail;
        if (thumbnailDataUrl) {
          await db.assets.update(existing.id, { thumbnailDataUrl });
          existing.thumbnailDataUrl = thumbnailDataUrl;
        }
      }
      return existing;
    }

    // 3. Create OPFS path
    const dirHandle = await this.getAssetDirectory(dossierId);
    const extension = getExtension(file.name);
    const filename = `${hash}.${extension}`;

    // 4. Write file (encrypted when a DEK is available)
    const dek = this.getDek();
    const bufferToWrite = dek
      ? await encryptOpfsBuffer(dek, arrayBuffer)
      : arrayBuffer;
    const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(bufferToWrite);
    await writable.close();

    // 5. Generate thumbnail if image or PDF, else the caller's
    const thumbnailDataUrl = (await this.generateThumbnail(file, arrayBuffer)) ?? suppliedThumbnail;

    // 6. Extract text if possible
    const extractedText = await this.extractText(file, arrayBuffer);

    // 7. Create Asset entry
    const asset: Asset = {
      id: generateUUID(),
      dossierId,
      filename: file.name,
      mimeType: file.type,
      size: file.size,
      hash,
      opfsPath: `dossiers/${dossierId}/assets/${filename}`,
      thumbnailDataUrl,
      extractedText,
      createdAt: new Date(),
    };

    await db.assets.add(asset);
    return asset;
  }

  async getAssetFile(asset: Asset): Promise<File> {
    await this.ensureInitialized();

    const pathParts = asset.opfsPath.split('/');
    let handle: FileSystemDirectoryHandle = this.root!;

    for (const part of pathParts.slice(0, -1)) {
      handle = await handle.getDirectoryHandle(part);
    }

    const fileHandle = await handle.getFileHandle(pathParts.at(-1)!);
    const rawFile = await fileHandle.getFile();

    // Decrypt when the file is encrypted (magic header present)
    const dek = this.getDek();
    if (dek) {
      const rawBuf = await rawFile.arrayBuffer();
      if (isOpfsEncrypted(rawBuf)) {
        const plainBuf = await decryptOpfsBuffer(dek, rawBuf);
        return new File([plainBuf], asset.filename, { type: asset.mimeType });
      }
    }

    // OPFS stores files under their content hash: hand back a File carrying
    // the asset's real filename so consumers (metadata modal, downloads…)
    // never surface the internal hash name.
    return new File([rawFile], asset.filename, { type: asset.mimeType || rawFile.type });
  }

  /**
   * A thumbnail made now, through a decoder a plugin lends, for a stored file
   * ZN cannot draw and that has none (a HEIC imported with a dossier, or
   * added before the plugin gave one). Saved with the asset; null when none
   * can be made.
   */
  async makeMissingThumbnail(asset: Asset): Promise<string | null> {
    if (asset.thumbnailDataUrl || !imageDecoderFor(asset.mimeType, asset.filename)) return null;
    const decoded = await decodedForThumbnail(await this.getAssetFile(asset));
    const thumbnailDataUrl = decoded ? await generateImageThumbnail(decoded) : null;
    if (thumbnailDataUrl) await db.assets.update(asset.id, { thumbnailDataUrl });
    return thumbnailDataUrl;
  }

  async getAssetUrl(asset: Asset): Promise<string> {
    const file = await this.getAssetFile(asset);
    return URL.createObjectURL(file);
  }

  async deleteAsset(asset: Asset): Promise<void> {
    await this.ensureInitialized();

    try {
      // Delete OPFS file
      const pathParts = asset.opfsPath.split('/');
      let handle: FileSystemDirectoryHandle = this.root!;

      for (const part of pathParts.slice(0, -1)) {
        handle = await handle.getDirectoryHandle(part);
      }

      await handle.removeEntry(pathParts.at(-1)!);
    } catch (error) {
      console.warn('Failed to delete file from OPFS:', error);
    }

    await db.assets.delete(asset.id);
  }

  async deleteDossierAssets(dossierId: DossierId): Promise<void> {
    // No file storage (private browsing): no file can have been kept there, its rows still go
    const opfs = await this.ensureInitialized().then(
      () => true,
      (error: unknown) => {
        if (error instanceof FileStorageUnavailableError) return false;
        throw error;
      },
    );

    if (opfs) {
      try {
        const dossiers = await this.root!.getDirectoryHandle('dossiers');
        await dossiers.removeEntry(dossierId, { recursive: true });
      } catch (error) {
        console.warn('Failed to delete dossier directory:', error);
      }
    }

    await db.assets.where({ dossierId }).delete();
  }

  async getAssetsByDossier(dossierId: DossierId): Promise<Asset[]> {
    return db.assets.where({ dossierId }).toArray();
  }

  async getAssetById(id: AssetId): Promise<Asset | undefined> {
    return db.assets.get(id);
  }

  /**
   * Save an asset from raw binary data received via chunked sync.
   * Returns null if asset already exists locally (dedup by hash) or if hash mismatch.
   */
  async saveAssetFromBinary(
    assetData: {
      id: string;
      dossierId: DossierId;
      filename: string;
      mimeType: string;
      size: number;
      hash: string;
      thumbnailDataUrl: string | null;
      extractedText: string | null;
      createdAt: Date;
    },
    data: Uint8Array,
  ): Promise<Asset | null> {
    await this.ensureInitialized();

    this.validateSyncedAsset(data.byteLength, assetData.mimeType, assetData.filename, assetData.size);

    const existing = await db.assets
      .where({ dossierId: assetData.dossierId, hash: assetData.hash })
      .first();
    if (existing) return null;

    // Copy into a standalone ArrayBuffer (the Uint8Array may be a Y.js view).
    const arrayBuffer = new ArrayBuffer(data.byteLength);
    new Uint8Array(arrayBuffer).set(data);

    // Verify integrity against the announced hash.
    const verifyHashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
    const verifyHash = bufferToHex(verifyHashBuffer);
    if (verifyHash !== assetData.hash) {
      console.warn(
        `[FileService] Hash mismatch for synced asset "${assetData.filename}": expected ${assetData.hash}, got ${verifyHash}`,
      );
      return null;
    }

    const dirHandle = await this.getAssetDirectory(assetData.dossierId);
    const extension = getExtension(assetData.filename);
    const filename = `${assetData.hash}.${extension}`;

    const dek = this.getDek();
    const bufToWrite = dek ? await encryptOpfsBuffer(dek, arrayBuffer) : arrayBuffer;
    const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(bufToWrite);
    await writable.close();

    const asset: Asset = {
      id: assetData.id,
      dossierId: assetData.dossierId,
      filename: assetData.filename,
      mimeType: assetData.mimeType,
      size: assetData.size,
      hash: assetData.hash,
      opfsPath: `dossiers/${assetData.dossierId}/assets/${filename}`,
      thumbnailDataUrl: assetData.thumbnailDataUrl,
      extractedText: assetData.extractedText,
      createdAt: assetData.createdAt,
    };

    await db.assets.put(asset);
    return asset;
  }

  private async getAssetDirectory(
    dossierId: DossierId
  ): Promise<FileSystemDirectoryHandle> {
    const dossiers = await this.root!.getDirectoryHandle('dossiers', {
      create: true,
    });
    const dossier = await dossiers.getDirectoryHandle(dossierId, {
      create: true,
    });
    return dossier.getDirectoryHandle('assets', { create: true });
  }

  private async generateThumbnail(file: File, arrayBuffer: ArrayBuffer): Promise<string | null> {
    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      return this.generatePdfThumbnail(arrayBuffer);
    }

    if (file.type.startsWith('image/')) {
      const thumbnail = await generateImageThumbnail(file);
      if (thumbnail) return thumbnail;
    }

    // An image the browser cannot draw (HEIC): a decoder a plugin lends
    const decoded = await decodedForThumbnail(file);
    return decoded ? generateImageThumbnail(decoded) : null;
  }

  private async generatePdfThumbnail(arrayBuffer: ArrayBuffer): Promise<string | null> {
    try {
      // Use a copy: getDocument() transfers the ArrayBuffer to the worker,
      // which would detach the original and break subsequent extractPdfText()
      const pdfjsLib = await loadPdfjs();
      const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer.slice(0) });
      const pdf = await loadingTask.promise;

      const page = await pdf.getPage(1);

      const viewport = page.getViewport({ scale: 1 });
      const maxSize = 200;
      const scale = Math.min(maxSize / viewport.width, maxSize / viewport.height);
      const scaledViewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.round(scaledViewport.width);
      canvas.height = Math.round(scaledViewport.height);

      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvasContext: ctx,
        viewport: scaledViewport,
        canvas: canvas,
      }).promise;

      return canvas.toDataURL('image/jpeg', 0.8);
    } catch (error) {
      console.warn('Failed to generate PDF thumbnail:', error);
      return null;
    }
  }

  private async extractText(file: File, arrayBuffer: ArrayBuffer): Promise<string | null> {
    if (file.type.startsWith('text/') || file.name.endsWith('.md') || file.name.endsWith('.txt')) {
      try {
        return await file.text();
      } catch {
        return null;
      }
    }

    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      return this.extractPdfText(arrayBuffer);
    }

    // Extract text from DOCX
    const nameLower = file.name.toLowerCase();
    if (file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || nameLower.endsWith('.docx')) {
      return this.extractDocxText(arrayBuffer);
    }

    if (file.type === 'application/vnd.oasis.opendocument.text' || nameLower.endsWith('.odt')) {
      return this.extractOdtText(arrayBuffer);
    }

    // Extract text from EML emails (headers + text body)
    if (isEmlFile(file.name, file.type)) {
      return this.extractEmlText(arrayBuffer);
    }

    return null;
  }

  private async extractEmlText(arrayBuffer: ArrayBuffer): Promise<string | null> {
    try {
      const { parseEml, readFileAsLatin1 } = await import('./emlParser');
      const eml = parseEml(await readFileAsLatin1(arrayBuffer));
      const headerLines = [
        eml.from && `De: ${eml.from}`,
        eml.to && `À: ${eml.to}`,
        eml.cc && `Cc: ${eml.cc}`,
        eml.subject && `Sujet: ${eml.subject}`,
        eml.date && `Date: ${eml.date.toISOString()}`,
      ].filter(Boolean) as string[];
      // Fall back to HTML stripped of tags when there is no text/plain part
      let body = eml.textBody;
      if (!body && eml.htmlBody) {
        const doc = new DOMParser().parseFromString(eml.htmlBody, 'text/html');
        body = doc.body?.textContent?.trim() || null;
      }
      const full = [headerLines.join('\n'), body].filter(Boolean).join('\n\n');
      return full ? this.normalizeExtractedText(full) : null;
    } catch (error) {
      console.warn('Failed to extract EML text:', error);
      return null;
    }
  }

  private async extractPdfText(arrayBuffer: ArrayBuffer): Promise<string | null> {
    try {
      const pdfjsLib = await loadPdfjs();
      const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
      const pdf = await loadingTask.promise;

      const textParts: string[] = [];
      const maxPages = Math.min(pdf.numPages, 100);

      for (let i = 1; i <= maxPages; i++) {
        const page = await pdf.getPage(i);
        const textContent = await page.getTextContent();
        const pageText = textContent.items
          .map((item) => ('str' in item ? item.str : ''))
          .join(' ');
        textParts.push(pageText);
      }

      return this.normalizeExtractedText(textParts.join('\n\n'));
    } catch (error) {
      console.warn('Failed to extract PDF text:', error);
      return null;
    }
  }

  private async extractDocxText(arrayBuffer: ArrayBuffer): Promise<string | null> {
    try {
      const zip = await JSZip.loadAsync(arrayBuffer);
      const docXml = await zip.file('word/document.xml')?.async('string');
      if (!docXml) return null;

      // Parse XML and extract text from <w:t> elements
      const parser = new DOMParser();
      const doc = parser.parseFromString(docXml, 'application/xml');
      const paragraphs = doc.getElementsByTagName('w:p');
      const textParts: string[] = [];

      for (let i = 0; i < paragraphs.length; i++) {
        const texts = paragraphs[i].getElementsByTagName('w:t');
        const parts: string[] = [];
        for (let j = 0; j < texts.length; j++) {
          parts.push(texts[j].textContent || '');
        }
        textParts.push(parts.join(''));
      }

      return this.normalizeExtractedText(textParts.join('\n'));
    } catch (error) {
      console.warn('Failed to extract DOCX text:', error);
      return null;
    }
  }

  private async extractOdtText(arrayBuffer: ArrayBuffer): Promise<string | null> {
    try {
      const zip = await JSZip.loadAsync(arrayBuffer);
      const contentXml = await zip.file('content.xml')?.async('string');
      if (!contentXml) return null;

      // Parse XML and extract text from <text:p> elements
      const parser = new DOMParser();
      const doc = parser.parseFromString(contentXml, 'application/xml');
      const paragraphs = doc.getElementsByTagNameNS('urn:oasis:names:tc:opendocument:xmlns:text:1.0', 'p');
      const textParts: string[] = [];

      for (let i = 0; i < paragraphs.length; i++) {
        textParts.push(paragraphs[i].textContent || '');
      }

      return this.normalizeExtractedText(textParts.join('\n'));
    } catch (error) {
      console.warn('Failed to extract ODT text:', error);
      return null;
    }
  }

  private normalizeExtractedText(text: string): string | null {
    let result = text;
    // Remove control characters (keep newlines and tabs)
    // eslint-disable-next-line no-control-regex -- matching control characters is the point
    result = result.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
    // Normalize common ligatures
    result = result.replace(/\uFB01/g, 'fi').replace(/\uFB02/g, 'fl');
    // Normalize unicode quotes and dashes
    result = result.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');
    result = result.replace(/[\u2013\u2014]/g, '-');
    // Collapse multiple spaces to one (preserve newlines)
    result = result.replace(/[^\S\n]+/g, ' ');
    // Collapse 3+ newlines to 2
    result = result.replace(/\n{3,}/g, '\n\n');
    // Trim each line
    result = result.split('\n').map((l) => l.trim()).join('\n');
    result = result.trim();
    return result || null;
  }

  /**
   * Extract (or re-extract) text from an existing asset on demand.
   * Reads the file from OPFS, runs extraction, and updates the DB.
   */
  async extractAssetText(asset: Asset): Promise<string | null> {
    const file = await this.getAssetFile(asset);
    const arrayBuffer = await file.arrayBuffer();
    const extractedText = await this.extractText(file, arrayBuffer);
    await db.assets.update(asset.id, { extractedText });
    return extractedText;
  }

  async clearAssetText(assetId: string): Promise<void> {
    await db.assets.update(assetId, { extractedText: null });
  }
}

export const fileService = new FileService();
