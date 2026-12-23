import { useState, useEffect, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Ban, Check, ChevronLeft, ChevronRight, Copy, FileText, Info, X } from 'lucide-react';
import type { Asset } from '../../types';
import { fileService } from '../../services/fileService';
import { metadataService, type ExtractedMetadata, type ImageTags, type TagGroup } from '../../services/metadataService';
import { formatPropertyValue } from '../../utils/dates';
import { formatBytes } from '../../utils/formatBytes';
import { PdfPreview } from '../common/PdfPreview';
import { ImagePreview } from '../common/ImagePreview';
import { DialogFrame } from '../common/DialogFrame';
import { isEmlFile, isTextFile } from '../../utils/fileTypes';
import { isDrawableImage } from '../../utils/attachmentTypes';
import { imageDecoderFor, decodeImage } from '../../plugins/imageDecoders';
import type { EmlAttachment } from '../../services/emlParser';
import { EmlAttachments } from './EmlAttachments';

interface AssetPreviewModalProps {
  asset: Asset;
  /** Files browsed from the preview (arrows, ← →), when there are several */
  assets?: readonly Asset[];
  onClose: () => void;
  /** The content of a file the dossier does not store (a mail's attachment), read instead of the stored one */
  file?: File;
  /** Stacking layer, above the preview it is opened from */
  layer?: string;
}

export function AssetPreviewModal({ asset: opened, assets, onClose, file: given, layer = 'z-50' }: AssetPreviewModalProps) {
  const { t: tCommon } = useTranslation('common');
  const { t: tPanels, i18n } = useTranslation('panels');
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [rawContent, setRawContent] = useState<string | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [emlAttachments, setEmlAttachments] = useState<EmlAttachment[]>([]);
  // An attachment shown above: the arrows are its, not this list's
  const [attachmentOpen, setAttachmentOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  // Metadata pane: open across files; tags of the shown image (undefined while read)
  const [showInfo, setShowInfo] = useState(false);
  const [tags, setTags] = useState<ImageTags | null | undefined>(undefined);

  const list = assets && assets.length > 1 && assets.some((a) => a.id === opened.id) ? assets : [opened];
  const [index, setIndex] = useState(() => Math.max(0, list.findIndex((a) => a.id === opened.id)));
  const asset = list[Math.min(index, list.length - 1)];
  const step = (delta: number) => setIndex((i) => (i + delta + list.length) % list.length);
  // Another file: what the previous one loaded goes
  const [shownId, setShownId] = useState(asset.id);
  if (shownId !== asset.id) {
    setShownId(asset.id);
    setFileUrl(null);
    setPdfFile(null);
    setTextContent(null);
    setRawContent(null);
    setShowRaw(false);
    setEmlAttachments([]);
    setIsLoading(true);
    setTags(undefined);
  }

  // ← → browse the files, unless typing in a field (PDF search)
  const browsable = list.length > 1;
  useEffect(() => {
    if (!browsable || attachmentOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      setIndex((i) => (i + (e.key === 'ArrowRight' ? 1 : -1) + list.length) % list.length);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [browsable, attachmentOpen, list.length]);

  // HEIC/HEIF: not drawable here, decoded by a plugin's decoder when one is
  // lent, else shown through the stored thumbnail
  const isImage = isDrawableImage(asset.mimeType, asset.filename);
  const decoder = isImage ? null : imageDecoderFor(asset.mimeType, asset.filename);
  const isDecoded = decoder !== null;
  const isPdf = asset.mimeType === 'application/pdf';
  const isVideo = asset.mimeType.startsWith('video/');
  const isAudio = asset.mimeType.startsWith('audio/');
  const isEml = isEmlFile(asset.filename, asset.mimeType);
  const isText = isTextFile(asset.filename, asset.mimeType);
  const isDoc = /\.(docx|odt)$/i.test(asset.filename);
  const hasPreview = isImage || isDecoded || isPdf || isText || isDoc || isEml || isVideo || isAudio;

  // Load file from OPFS
  useEffect(() => {
    let mounted = true;
    let url: string | null = null;

    const loadFile = async () => {
      try {
        setIsLoading(true);
        if (isText) {
          const file = await readFile(asset, given);
          const text = await file.text();
          if (mounted) setTextContent(text);
        } else if (isEml) {
          const file = await readFile(asset, given);
          const { parseEml, readFileAsLatin1 } = await import('../../services/emlParser');
          const rawLatin1 = await readFileAsLatin1(await file.arrayBuffer());
          if (mounted) setRawContent(rawLatin1);
          const eml = parseEml(rawLatin1);
          if (mounted) setEmlAttachments(eml.attachments);
          let body = eml.textBody;
          if (!body && eml.htmlBody) {
            const doc = new DOMParser().parseFromString(eml.htmlBody, 'text/html');
            body = doc.body?.textContent?.trim() || null;
          }
          const headerLines = [
            eml.from && `${tPanels('detail.files.emlFrom')} : ${eml.from}`,
            eml.to && `${tPanels('detail.files.emlTo')} : ${eml.to}`,
            eml.cc && `${tPanels('detail.files.emlCc')} : ${eml.cc}`,
            eml.date && `${tPanels('detail.files.emlDate')} : ${eml.date.toLocaleString()}`,
            eml.subject && `${tPanels('detail.files.emlSubject')} : ${eml.subject}`,
          ].filter(Boolean) as string[];
          const preview = [headerLines.join('\n'), body ?? ''].filter(Boolean).join('\n\n' + '─'.repeat(40) + '\n\n');
          if (mounted) setTextContent(preview || null);
        } else if (isDoc) {
          // Use extractedText if available, otherwise show notice
          if (mounted) setTextContent(asset.extractedText || null);
        } else if (isPdf) {
          const file = await readFile(asset, given);
          if (mounted) setPdfFile(file);
        } else if (decoder) {
          // A failed decode leaves the stored thumbnail shown
          const decoded = await decodeImage(decoder, await readFile(asset, given));
          url = URL.createObjectURL(decoded);
          if (mounted) setFileUrl(url);
        } else {
          url = given ? URL.createObjectURL(given) : await fileService.getAssetUrl(asset);
          if (mounted) setFileUrl(url);
        }
      } catch (error) {
        console.error('Error loading file:', error);
      } finally {
        if (mounted) setIsLoading(false);
      }
    };

    if (hasPreview) {
      loadFile();
    } else {
      setIsLoading(false);
    }

    return () => {
      mounted = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [asset, given, isImage, decoder, isPdf, isText, isDoc, isEml, isVideo, isAudio, hasPreview]);

  // Images: every tag block (EXIF, GPS, XMP…); documents and mails: what the
  // metadata import reads; other files (video, sound): nothing past the file itself
  const readsImageTags = asset.mimeType.startsWith('image/');
  const readsDocument = hasDocumentMetadata(asset.filename, asset.mimeType);
  useEffect(() => {
    if (!showInfo || tags !== undefined || (!readsImageTags && !readsDocument)) return;
    let live = true;
    readFile(asset, given)
      .then(async (file) => readsImageTags
        ? metadataService.readImageTags(file)
        : documentTags(await metadataService.extractMetadata(file, await file.arrayBuffer()), asset.filename, i18n.language))
      .then((read) => { if (live) setTags(read); })
      .catch(() => { if (live) setTags(null); });
    return () => { live = false; };
  }, [showInfo, readsImageTags, readsDocument, asset, given, tags, i18n.language]);

  const titleId = useId();

  return (
    <DialogFrame
      onClose={onClose}
      layer={layer}
      backdrop="bg-black/70"
      labelledBy={titleId}
      className={`bg-bg-primary rounded shadow-lg ${
        isPdf || isText || isDoc || isEml || isImage || isVideo || isAudio ? 'w-[90vw] h-[90vh] flex flex-col' : 'max-w-[90vw] max-h-[90vh] flex flex-col'
      }`}
    >
      <div className="flex items-center justify-between p-3 border-b border-border-default flex-shrink-0">
        <h3 id={titleId} className="text-sm font-medium text-text-primary truncate pr-4">
          {asset.filename}
        </h3>
        <div className="flex items-center gap-1 flex-shrink-0">
        <button
          onClick={() => setShowInfo((v) => !v)}
          data-testid="preview-info"
          className={`p-1 rounded ${showInfo ? 'text-accent bg-accent-light' : 'text-text-tertiary hover:text-text-primary'}`}
          title={tPanels('detail.files.metadata')}
          aria-label={tPanels('detail.files.metadata')}
          aria-pressed={showInfo}
        >
          <Info size={16} />
        </button>
        {browsable && (
          <>
            <button
              onClick={() => step(-1)}
              className="p-1 text-text-tertiary hover:text-text-primary"
              title={tPanels('detail.files.previous')}
              aria-label={tPanels('detail.files.previous')}
            >
              <ChevronLeft size={16} />
            </button>
            <span className="text-xs text-text-secondary tabular-nums">{index + 1} / {list.length}</span>
            <button
              onClick={() => step(1)}
              className="p-1 text-text-tertiary hover:text-text-primary"
              title={tPanels('detail.files.next')}
              aria-label={tPanels('detail.files.next')}
            >
              <ChevronRight size={16} />
            </button>
          </>
        )}
        {isEml && rawContent !== null && (
          <button
            onClick={() => setShowRaw((v) => !v)}
            className={`px-2 py-1 text-xs rounded border ${
              showRaw
                ? 'border-accent text-accent bg-accent-light'
                : 'border-border-default text-text-secondary hover:text-text-primary hover:bg-bg-secondary'
            }`}
            title={showRaw ? tPanels('detail.files.emlFormatted') : tPanels('detail.files.emlRaw')}
          >
            {showRaw ? tPanels('detail.files.emlFormatted') : tPanels('detail.files.emlRaw')}
          </button>
        )}
        <button
          onClick={onClose}
          className="p-1 text-text-tertiary hover:text-text-primary flex-shrink-0"
          title={tPanels('detail.files.closeEsc')}
        >
          <X size={16} />
        </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex">
      <div className={`flex-1 min-w-0 ${isPdf || isText || isDoc || isEml || isImage || isDecoded || isVideo || isAudio ? 'overflow-hidden' : 'overflow-auto'}`}>
        {isLoading ? (
          <div className="flex items-center justify-center p-8">
            <div className="flex flex-col items-center gap-2">
              <div className="w-6 h-6 border-2 border-accent border-t-transparent rounded-full animate-spin" />
              <span className="text-xs text-text-secondary">{tCommon('status.loading')}</span>
            </div>
          </div>
        ) : isPdf && pdfFile ? (
          <PdfPreview file={pdfFile} />
        ) : (isText || isDoc || isEml) && textContent !== null ? (
          <div className="w-full h-full flex flex-col">
            {isEml && !showRaw && emlAttachments.length > 0 && <EmlAttachments mail={asset} attachments={emlAttachments} onPreviewOpen={setAttachmentOpen} />}
            <pre className="flex-1 min-h-0 w-full overflow-auto p-4 text-xs text-text-primary font-mono whitespace-pre-wrap leading-relaxed">
              {isEml && showRaw && rawContent !== null ? rawContent : textContent}
            </pre>
          </div>
        ) : isDoc && textContent === null ? (
          <div className="flex flex-col items-center justify-center gap-4 py-8 text-text-tertiary">
            <FileText size={48} />
            <p className="text-sm">{tPanels('detail.files.extractForPreview')}</p>
          </div>
        ) : isVideo && fileUrl ? (
          <div className="w-full h-full flex items-center justify-center bg-black">
            <video key={fileUrl} src={fileUrl} controls className="max-w-full max-h-full" />
          </div>
        ) : isAudio && fileUrl ? (
          <div className="w-full h-full flex items-center justify-center p-4">
            <audio key={fileUrl} src={fileUrl} controls className="w-full max-w-xl" />
          </div>
        ) : (isImage || isDecoded) && fileUrl ? (
          <ImagePreview key={fileUrl} url={fileUrl} alt={asset.filename} />
        ) : asset.thumbnailDataUrl ? (
          <div className="p-4 text-center">
            <img
              src={asset.thumbnailDataUrl}
              alt={asset.filename}
              className="max-w-full inline-block"
            />
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-4 py-8 text-text-tertiary">
            <FileText size={48} />
            <p className="text-sm">{tPanels('detail.files.previewUnavailable')}</p>
          </div>
        )}
      </div>
      {showInfo && <ImageTagsPane tags={readsImageTags || readsDocument ? tags : null} file={fileFacts(asset, tPanels, i18n.language)} />}
      </div>
    </DialogFrame>
  );
}


/** Files whose metadata the import reads (PDF, Office, mail) */
function hasDocumentMetadata(filename: string, mimeType: string): boolean {
  return mimeType === 'application/pdf' || /\.(docx|xlsx|pptx)$/i.test(filename) || isEmlFile(filename, mimeType);
}

/** The metadata of a document as a block of tags, named after its format (PDF, EML…) */
function documentTags(meta: ExtractedMetadata | null, filename: string, language: string): ImageTags | null {
  if (!meta || (meta.properties.length === 0 && !meta.geo)) return null;
  const format = filename.includes('.') ? filename.slice(filename.lastIndexOf('.') + 1).toUpperCase() : '';
  return {
    gps: meta.geo ? { lat: meta.geo.lat, lng: meta.geo.lng } : undefined,
    groups: meta.properties.length === 0 ? [] : [{
      name: format || '—',
      tags: meta.properties.map((p) => [p.key, formatPropertyValue(p.value, p.type, language, p.timeZone)] as [string, string]),
    }],
  };
}

/** The file itself: name, size, type, fingerprint */
function fileFacts(asset: Asset, t: (key: string) => string, language: string): TagGroup {
  return {
    name: t('detail.files.metaFile'),
    tags: [
      [t('detail.files.metaName'), asset.filename],
      [t('detail.files.metaSize'), formatBytes(asset.size, language)],
      [t('detail.files.metaType'), asset.mimeType || '—'],
      ...(asset.hash ? [['SHA-256', asset.hash] as [string, string]] : []),
    ],
  };
}

/** The file shown: the one given (not stored), else the stored one */
function readFile(asset: Asset, given: File | undefined): Promise<File> {
  return given ? Promise.resolve(given) : fileService.getAssetFile(asset);
}

/** The tags read from the shown image: summary, then every block as found */
function ImageTagsPane({ tags, file }: { tags: ImageTags | null | undefined; file: TagGroup }) {
  const { t } = useTranslation('panels');
  const { t: tCommon } = useTranslation('common');
  const [copied, setCopied] = useState(false);

  const copyAll = () => {
    const text = [file, ...(tags?.groups ?? [])]
      .map((g) => [`[${g.name}]`, ...g.tags.map(([k, v]) => `${k}: ${v}`)].join('\n'))
      .join('\n\n');
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  const summary: [string, string][] = tags ? [
    ...(tags.camera ? [[t('detail.files.metaCamera'), tags.camera] as [string, string]] : []),
    ...(tags.taken ? [[t('detail.files.metaTaken'), metadataService.localStamp(tags.taken)] as [string, string]] : []),
    ...(tags.gps ? [['GPS', `${tags.gps.lat}, ${tags.gps.lng}`] as [string, string]] : []),
  ] : [];

  const section = (group: TagGroup) => (
    <section key={group.name} className="p-3 border-b border-border-default">
      <h4 className="font-semibold text-text-primary mb-1">{group.name}</h4>
      <dl className="grid grid-cols-[minmax(0,40%)_minmax(0,1fr)] gap-x-2 gap-y-0.5">
        {group.tags.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-text-secondary [overflow-wrap:anywhere]">{k}</dt>
            <dd className="text-text-primary font-mono [overflow-wrap:anywhere]">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );

  return (
    <aside className="w-80 flex-shrink-0 border-l border-border-default overflow-auto text-xs select-text" aria-label={t('detail.files.metadata')}>
      <div className="flex items-start gap-2 p-3 border-b border-border-default">
        <dl className="flex-1 min-w-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
          {summary.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-text-secondary">{k}</dt>
              <dd className="text-text-primary font-medium [overflow-wrap:anywhere]">{v}</dd>
            </div>
          ))}
        </dl>
        <button
          onClick={copyAll}
          className="p-1 text-text-tertiary hover:text-text-primary flex-shrink-0"
          title={tCommon('actions.copy')}
          aria-label={tCommon('actions.copy')}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </div>
      {section(file)}
      {tags === undefined ? (
        <div className="flex justify-center p-4">
          <div className="w-4 h-4 border-2 border-accent border-t-transparent rounded-full animate-spin" />
        </div>
      ) : tags === null ? (
        <div className="flex justify-center p-4 text-text-tertiary" title={t('detail.files.noMetadata')}>
          <Ban size={16} aria-label={t('detail.files.noMetadata')} />
        </div>
      ) : (
        tags.groups.map(section)
      )}
    </aside>
  );
}
