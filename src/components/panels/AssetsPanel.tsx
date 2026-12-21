import { useCallback, useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { File, Image, ImageOff, FileText, FileX2, Film, Music, X, Download, Eye, GripVertical, ScanText, ChevronDown, ChevronUp, Info, ArrowUpRight } from 'lucide-react';
import { useDossierStore, useHistoryStore } from '../../stores';
import { toast } from '../../stores';
import { useUIStore, type MetadataImportBatch } from '../../stores/uiStore';
import type { Element, Link, Asset } from '../../types';
import { fileService, isFileStorageRefused } from '../../services/fileService';
import { metadataService } from '../../services/metadataService';
import { generateUUID } from '../../utils';
import { formatBytes } from '../../utils/formatBytes';
import { downloadBlob } from '../../utils/download';
import { ConfirmDeleteModal } from '../modals/ConfirmDeleteModal';
import { AssetPreviewModal } from '../modals/AssetPreviewModal';
import { emitExport } from '../../plugins/pluginEventBus';
import { isEmlFile } from '../../utils/fileTypes';
import { useShallow } from 'zustand/react/shallow';
import { extractFileToElement } from './assetActions';

/** The files of an element, or of a link (no metadata import nor canvas thumbnail there) */
type AssetsPanelProps = { element: Element; link?: never } | { link: Link; element?: never };

export function AssetsPanel({ element, link }: AssetsPanelProps) {
  const { t } = useTranslation(['panels', 'modals']);
  const { assets, addAsset, removeAsset, reorderAssets, addLinkAsset, removeLinkAsset, reorderLinkAssets, clearAssetText, extractAssetText, updateElement } = useDossierStore(useShallow((s) => ({ assets: s.assets, addAsset: s.addAsset, removeAsset: s.removeAsset, reorderAssets: s.reorderAssets, addLinkAsset: s.addLinkAsset, removeLinkAsset: s.removeLinkAsset, reorderLinkAssets: s.reorderLinkAssets, clearAssetText: s.clearAssetText, extractAssetText: s.extractAssetText, updateElement: s.updateElement })));
  const pushAction = useHistoryStore((s) => s.pushAction);

  const ownerId = element ? element.id : link.id;
  const ownerAssetIds = (element ? element.assetIds : link.assetIds) ?? [];

  // Per-element toggle: hide attached media on the canvas node, keeping the label.
  const hideMedia = element?.visual.hideMedia === true;
  const handleToggleHideMedia = useCallback(() => {
    if (!element) return;
    const next = !hideMedia;
    updateElement(element.id, { visual: { hideMedia: next } });
    pushAction({
      type: 'update-element',
      undo: { elementId: element.id, changes: { visual: { hideMedia } as Element['visual'] } },
      redo: { elementId: element.id, changes: { visual: { hideMedia: next } as Element['visual'] } },
    });
  }, [element, hideMedia, updateElement, pushAction]);
  const pushMetadataImport = useUIStore((s) => s.pushMetadataImport);

  // Attach an asset and record it in history so it can be undone (Ctrl+Z removes the asset).
  const addAssetWithHistory = useCallback(
    async (file: File): Promise<Asset> => {
      const asset = element ? await addAsset(ownerId, file) : await addLinkAsset(ownerId, file);
      const owner = element ? { elementId: ownerId } : { linkId: ownerId };
      pushAction({
        type: 'add-asset',
        undo: { snapshot: { ...owner, assetId: asset.id } },
        redo: { snapshot: { ...owner, file } },
      });
      return asset;
    },
    [addAsset, addLinkAsset, element, ownerId, pushAction]
  );
  const [isDragging, setIsDragging] = useState(false);
  const [previewAsset, setPreviewAsset] = useState<Asset | null>(null);
  const [isUploading, setIsUploading] = useState(false);

  const [deleteAssetId, setDeleteAssetId] = useState<string | null>(null);

  // Drag-and-drop reordering state
  const [draggingAssetId, setDraggingAssetId] = useState<string | null>(null);
  const [dragOverAssetId, setDragOverAssetId] = useState<string | null>(null);
  const dragCounter = useRef(0);

  // Get assets for this element or link, preserving order from assetIds
  const elementAssets = ownerAssetIds
    .map((id) => assets.find((a) => a.id === id))
    .filter((a): a is Asset => a !== undefined);

  // Extract metadata from a file and queue for import if found (elements only:
  // the import fills an element's properties and position)
  const extractAndQueueMetadata = useCallback(
    async (file: File, batch?: MetadataImportBatch) => {
      if (!element) return false;
      try {
        const buffer = await file.arrayBuffer();
        const metadata = await metadataService.extractMetadata(file, buffer);
        if (metadata && (metadata.properties.length > 0 || metadata.geo)) {
          pushMetadataImport({
            elementId: element.id,
            elementLabel: element.label,
            filename: file.name,
            metadata,
            batch,
          });
          return true;
        }
        return false;
      } catch (error) {
        console.error('Metadata extraction failed:', error);
        return false;
      }
    },
    [element, pushMetadataImport]
  );

  const handlePaste = useCallback(
    async (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;

      const files: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === 'file') {
          const file = item.getAsFile();
          if (file) {
            files.push(file);
          }
        }
      }

      if (files.length === 0) return;

      e.preventDefault();

      setIsUploading(true);
      try {
        const batchId = generateUUID();
        for (const [index, file] of files.entries()) {
          let uploadedFile = file;
          // If the file doesn't have a name (clipboard images), give it one
          if (!file.name || file.name === 'image.png') {
            const ext = file.type.split('/')[1] || 'png';
            const blob = file.slice(0, file.size, file.type);
            uploadedFile = new window.File([blob], `pasted-${Date.now()}.${ext}`, { type: file.type });
          }
          await addAssetWithHistory(uploadedFile);
          await extractAndQueueMetadata(uploadedFile, { id: batchId, index, size: files.length });
        }
      } catch (error) {
        console.error('Error pasting files:', error);
        if (isFileStorageRefused(error)) toast.error(t('common:errors.storageUnavailable'));
      } finally {
        setIsUploading(false);
      }
    },
    [addAssetWithHistory, extractAndQueueMetadata, t]
  );

  // Listen for paste events when this element is selected
  useEffect(() => {
    document.addEventListener('paste', handlePaste);
    return () => document.removeEventListener('paste', handlePaste);
  }, [handlePaste]);

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);

      const files = Array.from(e.dataTransfer.files);
      if (files.length === 0) return;

      setIsUploading(true);
      try {
        const batchId = generateUUID();
        for (const [index, file] of files.entries()) {
          await addAssetWithHistory(file);
          await extractAndQueueMetadata(file, { id: batchId, index, size: files.length });
        }
      } catch (error) {
        console.error('Error uploading files:', error);
        if (isFileStorageRefused(error)) toast.error(t('common:errors.storageUnavailable'));
      } finally {
        setIsUploading(false);
      }
    },
    [addAssetWithHistory, extractAndQueueMetadata, t]
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  }, []);

  const handleFileInput = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;

      setIsUploading(true);
      try {
        const batchId = generateUUID();
        for (const [index, file] of Array.from(files).entries()) {
          await addAssetWithHistory(file);
          await extractAndQueueMetadata(file, { id: batchId, index, size: files.length });
        }
      } catch (error) {
        console.error('Error uploading files:', error);
        if (isFileStorageRefused(error)) toast.error(t('common:errors.storageUnavailable'));
      } finally {
        setIsUploading(false);
      }

      // Reset input
      e.target.value = '';
    },
    [addAssetWithHistory, extractAndQueueMetadata, t]
  );

  const handleRemove = useCallback(
    (assetId: string) => {
      setDeleteAssetId(assetId);
    },
    []
  );

  const handleConfirmRemove = useCallback(
    async () => {
      if (!deleteAssetId) return;
      if (element) await removeAsset(ownerId, deleteAssetId);
      else await removeLinkAsset(ownerId, deleteAssetId);
    },
    [element, ownerId, deleteAssetId, removeAsset, removeLinkAsset]
  );

  const handleClearText = useCallback(
    async (assetId: string) => {
      await clearAssetText(assetId);
    },
    [clearAssetText]
  );

  const [extractingAssetId, setExtractingAssetId] = useState<string | null>(null);
  const handleExtractText = useCallback(
    async (assetId: string) => {
      setExtractingAssetId(assetId);
      try {
        await extractAssetText(assetId);
      } finally {
        setExtractingAssetId(null);
      }
    },
    [extractAssetText]
  );

  const [extractingMetadataId, setExtractingMetadataId] = useState<string | null>(null);

  // Re-run metadata extraction on an already-attached file. Extraction only
  // ever happened at attach time, so dismissing the proposal — or simply
  // wanting to revisit it — used to mean detaching and re-adding the file.
  const handleExtractMetadata = useCallback(
    async (asset: Asset) => {
      setExtractingMetadataId(asset.id);
      try {
        const file = await fileService.getAssetFile(asset);
        const found = await extractAndQueueMetadata(file);
        // A user-initiated action must say something even when it finds nothing.
        if (!found) toast.info(t('detail.files.noMetadata'));
      } catch (error) {
        console.error('Metadata extraction failed:', error);
        toast.error(t('detail.files.metadataFailed'));
      } finally {
        setExtractingMetadataId(null);
      }
    },
    [extractAndQueueMetadata, t]
  );

  // Drag-and-drop reordering handlers
  const handleReorderDragStart = useCallback((assetId: string) => {
    setDraggingAssetId(assetId);
  }, []);

  const handleReorderDragEnter = useCallback((assetId: string) => {
    dragCounter.current++;
    if (assetId !== draggingAssetId) {
      setDragOverAssetId(assetId);
    }
  }, [draggingAssetId]);

  const handleReorderDragLeave = useCallback(() => {
    dragCounter.current--;
    if (dragCounter.current === 0) {
      setDragOverAssetId(null);
    }
  }, []);

  const handleReorderDrop = useCallback(
    (targetAssetId: string) => {
      if (!draggingAssetId || draggingAssetId === targetAssetId) {
        setDraggingAssetId(null);
        setDragOverAssetId(null);
        dragCounter.current = 0;
        return;
      }

      // Reorder: move draggingAssetId to the position of targetAssetId
      const currentOrder = [...ownerAssetIds];
      const dragIndex = currentOrder.indexOf(draggingAssetId);
      const dropIndex = currentOrder.indexOf(targetAssetId);

      if (dragIndex !== -1 && dropIndex !== -1) {
        currentOrder.splice(dragIndex, 1);
        currentOrder.splice(dropIndex, 0, draggingAssetId);
        if (element) reorderAssets(ownerId, currentOrder);
        else reorderLinkAssets(ownerId, currentOrder);
      }

      setDraggingAssetId(null);
      setDragOverAssetId(null);
      dragCounter.current = 0;
    },
    [draggingAssetId, element, ownerId, ownerAssetIds, reorderAssets, reorderLinkAssets]
  );

  const handleReorderDragEnd = useCallback(() => {
    setDraggingAssetId(null);
    setDragOverAssetId(null);
    dragCounter.current = 0;
  }, []);

  const handleDownload = useCallback(async (asset: Asset) => {
    try {
      // Get file from OPFS using fileService (handles directory navigation)
      const file = await fileService.getAssetFile(asset);

      downloadBlob(file, asset.filename);
      emitExport('asset', { assetId: asset.id }, asset.dossierId);
    } catch (error) {
      console.error('Error downloading file:', error);
    }
  }, []);

  return (
    <div className="space-y-3">
      {/* Drop zone */}
      <div
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        className={`
          p-4 border-2 border-dashed rounded transition-colors
          ${isDragging
            ? 'border-accent bg-accent/5'
            : 'border-border-default hover:border-accent/50'
          }
          ${isUploading ? 'opacity-50 pointer-events-none' : ''}
        `}
      >
        <div className="flex flex-col items-center gap-2 text-center">
          <Download size={20} className="text-text-tertiary" />
          <p className="text-xs text-text-secondary">
            {isUploading ? t('assets.uploading') : t('assets.dropOrPaste')}
          </p>
          <label className="text-xs text-accent hover:underline cursor-pointer">
            {t('assets.browse')}
            <input
              type="file"
              multiple
              onChange={handleFileInput}
              className="hidden"
              disabled={isUploading}
            />
          </label>
        </div>
      </div>

      {/* Assets list */}
      {elementAssets.length > 0 && (
        <div className="space-y-2">
          {elementAssets.map((asset, index) => (
            <AssetItem
              key={asset.id}
              asset={asset}
              index={index}
              showFirstMarker={!!element}
              onRemove={() => handleRemove(asset.id)}
              onClearText={asset.extractedText ? () => handleClearText(asset.id) : undefined}
              onExtractText={
                (asset.mimeType === 'application/pdf' || asset.mimeType.startsWith('text/')
                  || asset.filename.toLowerCase().endsWith('.docx') || asset.filename.toLowerCase().endsWith('.odt')
                  || isEmlFile(asset.filename, asset.mimeType))
                  ? () => handleExtractText(asset.id)
                  : undefined
              }
              isExtracting={extractingAssetId === asset.id}
              onExtractMetadata={element ? () => handleExtractMetadata(asset) : undefined}
              isExtractingMetadata={extractingMetadataId === asset.id}
              onDownload={() => handleDownload(asset)}
              onExtractToElement={element ? () => { void extractFileToElement(element, asset).catch((err) => console.error('Extract file failed:', err)); } : undefined}
              onPreview={() => setPreviewAsset(asset)}
              isDragging={draggingAssetId === asset.id}
              isDragOver={dragOverAssetId === asset.id}
              onDragStart={() => handleReorderDragStart(asset.id)}
              onDragEnter={() => handleReorderDragEnter(asset.id)}
              onDragLeave={handleReorderDragLeave}
              onDrop={() => handleReorderDrop(asset.id)}
              onDragEnd={handleReorderDragEnd}
            />
          ))}
        </div>
      )}

      {/* Per-element toggle: hide media on the canvas node, keep the label */}
      {element && elementAssets.some((a) => a.thumbnailDataUrl) && (
        <button
          type="button"
          onClick={handleToggleHideMedia}
          className="inline-flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
        >
          {hideMedia ? (
            <Image size={13} className="flex-shrink-0" />
          ) : (
            <ImageOff size={13} className="flex-shrink-0" />
          )}
          <span>{hideMedia ? t('assets.showMediaOnNode') : t('assets.hideMediaOnNode')}</span>
        </button>
      )}

      {elementAssets.length === 0 && (
        <p className="text-xs text-text-tertiary text-center">
          Aucun fichier attaché
        </p>
      )}

      {/* Preview modal */}
      {previewAsset && (
        <AssetPreviewModal
          asset={previewAsset}
          assets={elementAssets}
          onClose={() => setPreviewAsset(null)}
        />
      )}

      <ConfirmDeleteModal
        isOpen={deleteAssetId !== null}
        onClose={() => setDeleteAssetId(null)}
        onConfirm={handleConfirmRemove}
        title={t('modals:confirmDelete.title')}
        message={t('panels:assets.deleteConfirm')}
      />
    </div>
  );
}

interface AssetItemProps {
  asset: Asset;
  index: number;
  /** Marks the first file, the one an element shows on the canvas */
  showFirstMarker: boolean;
  onRemove: () => void;
  onClearText?: () => void;
  onExtractText?: () => void;
  isExtracting: boolean;
  onExtractMetadata?: () => void;
  isExtractingMetadata: boolean;
  onDownload: () => void;
  /** Take the file out into an element of its own (elements only) */
  onExtractToElement?: () => void;
  onPreview: () => void;
  isDragging: boolean;
  isDragOver: boolean;
  onDragStart: () => void;
  onDragEnter: () => void;
  onDragLeave: () => void;
  onDrop: () => void;
  onDragEnd: () => void;
}

function AssetItem({
  asset,
  index,
  showFirstMarker,
  onRemove,
  onClearText,
  onExtractText,
  isExtracting,
  onExtractMetadata,
  isExtractingMetadata,
  onDownload,
  onExtractToElement,
  onPreview,
  isDragging,
  isDragOver,
  onDragStart,
  onDragEnter,
  onDragLeave,
  onDrop,
  onDragEnd,
}: AssetItemProps) {
  const { t, i18n } = useTranslation('common');
  const { t: tPanels } = useTranslation('panels');
  const [showText, setShowText] = useState(false);
  const isImage = asset.mimeType.startsWith('image/');
  const isPdf = asset.mimeType === 'application/pdf';
  const isText = asset.mimeType.startsWith('text/') || /\.(md|mdx|json|xml|csv|yaml|yml|toml|ini|conf|log)$/i.test(asset.filename);
  const isDoc = /\.(docx|odt)$/i.test(asset.filename);
  const isEml = isEmlFile(asset.filename, asset.mimeType);
  // Video and audio play in the preview (<video>, <audio>)
  const isVideo = asset.mimeType.startsWith('video/');
  const isAudio = asset.mimeType.startsWith('audio/');
  const hasText = !!asset.extractedText;

  const Icon = isImage ? Image : (isPdf || isDoc) ? FileText : isVideo ? Film : isAudio ? Music : File;

  return (
    <div>
      <div
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', asset.id);
          onDragStart();
        }}
        onDragEnter={(e) => {
          e.preventDefault();
          onDragEnter();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
        }}
        onDragLeave={onDragLeave}
        onDrop={(e) => {
          e.preventDefault();
          onDrop();
        }}
        onDragEnd={onDragEnd}
        className={`
          flex items-center gap-2 p-2 bg-bg-secondary rounded border transition-all group cursor-grab active:cursor-grabbing
          ${isDragging ? 'opacity-50 border-accent' : 'border-border-default'}
          ${isDragOver ? 'border-accent bg-accent/5' : ''}
        `}
      >
        {/* Drag handle */}
        <div className="flex-shrink-0 text-text-tertiary hover:text-text-secondary">
          <GripVertical size={14} />
        </div>

        {/* Thumbnail or icon */}
        <div className="w-10 h-10 flex-shrink-0 rounded bg-bg-tertiary flex items-center justify-center overflow-hidden relative">
          {asset.thumbnailDataUrl ? (
            <img
              src={asset.thumbnailDataUrl}
              alt={asset.filename}
              className="w-full h-full object-cover"
            />
          ) : (
            <Icon size={16} className="text-text-tertiary" />
          )}
          {/* First asset indicator */}
          {showFirstMarker && index === 0 && (
            <div className="absolute -top-1 -right-1 w-3 h-3 bg-accent rounded-full" title={tPanels('detail.files.defaultThumbnail')} />
          )}
        </div>

        {/* Info */}
        <div className="flex-1 min-w-0">
          <p className="text-xs font-medium text-text-primary truncate">
            {asset.filename}
          </p>
          <div className="flex items-center gap-1.5 text-xs text-text-tertiary">
            <span>{formatBytes(asset.size, i18n.language)}</span>
            {hasText && (
              <button
                onClick={() => setShowText(!showText)}
                className="flex items-center gap-0.5 text-text-secondary hover:text-text-primary transition-colors"
                title={tPanels('detail.files.toggleText')}
              >
                <ScanText size={11} />
                <span>{formatCharCount(asset.extractedText!.length)}</span>
                {showText ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
              </button>
            )}
            {isExtracting && (
              <span className="flex items-center gap-1 text-accent">
                <div className="w-3 h-3 border border-accent border-t-transparent rounded-full animate-spin" />
              </span>
            )}
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          {(isImage || isPdf || isText || isDoc || isEml || isVideo || isAudio) && (
            <button
              onClick={onPreview}
              data-testid="preview-asset"
              className="p-1 text-text-tertiary hover:text-text-primary"
              title={tPanels('detail.files.preview')}
            >
              <Eye size={14} />
            </button>
          )}
          {onExtractMetadata && (
            <button
              onClick={onExtractMetadata}
              disabled={isExtractingMetadata}
              data-testid="extract-metadata"
              className="p-1 text-text-tertiary hover:text-text-primary disabled:opacity-40"
              title={tPanels('detail.files.extractMetadata')}
            >
              <Info size={14} className={isExtractingMetadata ? 'animate-pulse' : ''} />
            </button>
          )}
          <button
            onClick={onDownload}
            className="p-1 text-text-tertiary hover:text-text-primary"
            title={t('actions.download')}
          >
            <Download size={14} />
          </button>
          {onExtractToElement && (
            <button
              onClick={onExtractToElement}
              data-testid="extract-file-to-element"
              className="p-1 text-text-tertiary hover:text-accent"
              title={tPanels('detail.files.extractToElement')}
              aria-label={tPanels('detail.files.extractToElement')}
            >
              <ArrowUpRight size={14} />
            </button>
          )}
          {onExtractText && !isExtracting && (
            <button
              onClick={onExtractText}
              className="p-1 text-text-tertiary hover:text-accent"
              title={hasText ? tPanels('detail.files.reExtractText') : tPanels('detail.files.extractText')}
            >
              <ScanText size={14} />
            </button>
          )}
          {onClearText && (
            <button
              onClick={onClearText}
              className="p-1 text-text-tertiary hover:text-warning"
              title={tPanels('detail.files.clearText')}
            >
              <FileX2 size={14} />
            </button>
          )}
          <button
            onClick={onRemove}
            className="p-1 text-text-tertiary hover:text-error"
            title={t('actions.delete')}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Extracted text preview */}
      {showText && hasText && (
        <div className="mt-1 ml-7 px-2 py-1.5 bg-bg-tertiary rounded text-xs text-text-secondary max-h-40 overflow-y-auto whitespace-pre-wrap leading-relaxed">
          {asset.extractedText!.length > 2000
            ? asset.extractedText!.substring(0, 2000) + '...'
            : asset.extractedText}
        </div>
      )}
    </div>
  );
}

function formatCharCount(count: number): string {
  if (count < 1000) return `${count}c`;
  return `${(count / 1000).toFixed(1)}k`;
}
