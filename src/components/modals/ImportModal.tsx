import { useState, useCallback, useRef, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { storage } from '../../db/storage';
import type { DossierId } from '../../types';
import { X, AlertCircle, CheckCircle, Eye, EyeOff, Loader2, Copy, Check } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { importService, isEncryptedZipFile, decryptZipFile, type ImportResult } from '../../services/importService';
import { InvalidEncryptedZipError, WrongZipPasswordError } from '../../services/encryption/zipEncryption';
import { recordImportedFile } from '../../services/importedFiles';
import { importGEXF } from '../../services/importGephi';
import { importANX, isANXFormat } from '../../services/importANX';
import { importANB, isANBFormat } from '../../services/importANB';
import { importFEC } from '../../services/importFEC';
import { useImportOptionSteps } from '../../hooks/useImportOptionSteps';
import { useSpreadsheetToCsv } from '../../hooks/useSpreadsheetToCsv';
import { FECOptionsPanel } from './FECOptionsPanel';
import { GeoJSONOptionsPanel } from './GeoJSONOptionsPanel';
import { ImportProgressLine } from './ImportProgressLine';
import { ImportDropZone, ImportMappingEntry, CsvTemplateCard } from './ImportSections';
import { withImportProgress } from '../../services/importProgress';
import { isNativeCSV } from '../../utils/csv';
import { isMassGeoJSON } from '../../services/geoJSONRecords';
import { exportService } from '../../services/exportService';
import { useDossierStore, useUIStore, useViewStore, toast } from '../../stores';
import { DialogFrame } from '../common/DialogFrame';
import { emitImported, importFormatOf } from '../../plugins/pluginEventBus';
import { useShallow } from 'zustand/react/shallow';
import { isParquetName } from '../../services/parquetTable';

interface ImportModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function ImportModal({ isOpen, onClose }: ImportModalProps) {
  const { t, i18n } = useTranslation('modals');
  const navigate = useNavigate();
  const [isProcessing, setIsProcessing] = useState(false);
  // The archive has a DataLake and the new dossier is in the former storage: answered here
  const moveAnswer = useRef<((yes: boolean) => void) | null>(null);
  const [moveAsking, setMoveAsking] = useState(false);
  const answerMove = useCallback((yes: boolean) => {
    const answer = moveAnswer.current;
    moveAnswer.current = null;
    setMoveAsking(false);
    answer?.(yes);
  }, []);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  /** Dossier just imported, opened by the user once the result is read */
  const [importedDossierId, setImportedDossierId] = useState<string | null>(null);
  const [importedFile, setImportedFile] = useState<{ filename: string; sha256: string } | null>(null);
  const [fingerprintCopied, setFingerprintCopied] = useState(false);
  const [targetDossierId, setTargetDossierId] = useState<string>('new');
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Import in progress: Cancel aborts it (ZIP: between two media files)
  const abortRef = useRef<AbortController | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  // .znzip decryption
  const [pendingEncryptedFile, setPendingEncryptedFile] = useState<File | null>(null);
  const [znzipPassword, setZnzipPassword] = useState('');
  const [znzipError, setZnzipError] = useState<string | null>(null);
  const [showZnzipPassword, setShowZnzipPassword] = useState(false);
  const {
    pendingFEC, setPendingFEC, fecOptions, setFecOptions,
    pendingGeoJSON, setPendingGeoJSON,
    geoJSONLabelField, setGeoJSONLabelField,
    geoJSONFields, setGeoJSONFields,
    geoJSONTag, setGeoJSONTag,
    openOptionStep,
  } = useImportOptionSteps();

  const { dossiers, createDossier, deleteDossier } = useDossierStore(useShallow((s) => ({ dossiers: s.dossiers, createDossier: s.createDossier, deleteDossier: s.deleteDossier })));
  const setPendingDossierImport = useUIStore((state) => state.setPendingDossierImport);
  const requestFitView = useViewStore((state) => state.requestFitView);

  // An existing dossier shows its Y.Doc, not what an import writes to Dexie:
  // open it and let its own import modal run (options, placement, Y.Doc sync).
  const importIntoExistingDossier = useCallback((file: File) => {
    setPendingDossierImport({ dossierId: targetDossierId, file });
    if (fileInputRef.current) fileInputRef.current.value = '';
    setTargetDossierId('new');
    onClose();
    navigate(`/dossier/${targetDossierId}`);
  }, [targetDossierId, setPendingDossierImport, onClose, navigate]);

  /** `source`: the file chosen, when `file` was derived from it (decrypted .znzip) */
  const processFile = useCallback(async (file: File, source: File = file) => {
    setIsProcessing(true);
    setImportResult(null);
    setImportedDossierId(null);
    setImportedFile(null);
    setFingerprintCopied(false);

    // Decrypted .znzip into an existing dossier
    if (targetDossierId !== 'new') {
      setIsProcessing(false);
      importIntoExistingDossier(file);
      return;
    }

    let dossierId = targetDossierId;
    let createdNewDossier = false;
    const controller = new AbortController();
    abortRef.current = controller;
    // The new dossier's storage stays open for the whole import (one base per
    // dossier: otherwise opened and closed at each write); released before any
    // deletion of the dossier, which waits for its storage to be free
    let releaseStorage: () => Promise<void> = async () => {};

    try {
      // Create new dossier with file name (without extension)
      const name = file.name.replace(/\.(zip|geojson|json|csv|osintracker|graphml|gexf|gml|dot|gv|xml|drawio|anx|anb|ged|gw|mmd|mermaid|md|markdown|parquet)$/i, '');
      const dossier = await createDossier(name, '');
      dossierId = dossier.id;
      createdNewDossier = true;
      releaseStorage = await storage().hold(dossierId as DossierId);

      // CSV without the native columns, JSON of no known format, GeoJSON
      // offered in mass: the dossier opens on the field mapping
      if (/\.(csv|tsv|json|geojson|parquet)$/i.test(file.name)) {
        // A Parquet file: always mapped, read by the mapping itself
        const content = isParquetName(file.name) ? '' : await importService.readFileAsText(file);
        const toMapping = isParquetName(file.name) || (/\.(geo)?json$/i.test(file.name)
          ? isMassGeoJSON(content) || (/\.json$/i.test(file.name) && importService.isUnknownJson(content))
          : !isNativeCSV(content));
        if (toMapping) {
          useUIStore.getState().setProvisionalDossierId(dossierId);
          setPendingDossierImport({ dossierId, file });
          onClose();
          navigate(`/dossier/${dossierId}`);
          return;
        }
      }

      let result: ImportResult;

      if (file.name.endsWith('.zip')) {
        const askMove = () => new Promise<boolean>((resolve) => {
          moveAnswer.current = resolve;
          setMoveAsking(true);
        });
        result = await importService.importFromZip(file, dossierId, undefined, undefined, controller.signal, askMove);
      } else if (file.name.endsWith('.osintracker')) {
        const content = await importService.readFileAsText(file);
        result = await importService.importFromOsintracker(content, dossierId);
      } else if (file.name.endsWith('.json') || file.name.endsWith('.excalidraw')) {
        const content = await importService.readFileAsText(file);
        result = await importService.importFromJSON(content, dossierId);
      } else if (file.name.endsWith('.csv')) {
        const content = await importService.readFileAsText(file);
        result = await importService.importFromCSV(content, dossierId);
      } else if (file.name.endsWith('.anb')) {
        const buffer = await file.arrayBuffer();
        if (!isANBFormat(buffer)) {
          result = { success: false, elementsImported: 0, linksImported: 0, assetsImported: 0, reportImported: false, errors: [t('import.unknownFormat')], warnings: [] };
        } else {
          result = await importANB(buffer, dossierId);
        }
      } else if (file.name.endsWith('.gexf')) {
        const content = await importService.readFileAsText(file);
        result = await importGEXF(content, dossierId);
      } else if (file.name.toLowerCase().endsWith('.gml')) {
        const content = await importService.readFileAsText(file);
        const { importGML } = await import('../../services/importGML');
        result = await importGML(content, dossierId);
      } else if (/\.(dot|gv)$/i.test(file.name)) {
        const content = await importService.readFileAsText(file);
        const { importDOT } = await import('../../services/importDOT');
        result = await importDOT(content, dossierId);
      } else if (file.name.endsWith('.anx')) {
        const content = await importService.readFileAsText(file);
        result = await importANX(content, dossierId);
      } else if (file.name.endsWith('.graphml') || file.name.endsWith('.xml') || file.name.endsWith('.drawio')) {
        const content = await importService.readFileAsText(file);
        const { isDrawioFormat, importDrawio } = await import('../../services/importDrawio');
        if (isDrawioFormat(content)) {
          result = await importDrawio(content, dossierId);
        } else if (isANXFormat(content)) {
          result = await importANX(content, dossierId);
        } else {
          result = await importService.importFromGraphML(content, dossierId);
        }
      } else if (/\.(mmd|mermaid|md|markdown)$/i.test(file.name)) {
        const content = await importService.readFileAsText(file);
        const { importMermaid } = await import('../../services/importMermaid');
        result = await importMermaid(content, dossierId);
      } else if (file.name.endsWith('.geojson')) {
        const content = await importService.readFileAsText(file);
        result = await importService.importFromGeoJSON(content, dossierId);
      } else if (file.name.endsWith('.ged') || file.name.endsWith('.gw')) {
        result = await importService.importFromGenealogy(file, dossierId);
      } else {
        // Unknown extension: try JSON auto-detection (handles .excalidraw and similar)
        const content = await importService.readFileAsText(file);
        try {
          JSON.parse(content);
          result = await importService.importFromJSON(content, dossierId);
        } catch {
          result = {
            success: false,
            elementsImported: 0,
            linksImported: 0,
            assetsImported: 0,
          reportImported: false,
            errors: [t('import.unknownFormat')],
            warnings: [],
          };
        }
      }

      // Cancelled: nothing remains, even if the import finished in the meantime.
      // The storage released first: the deletion waits for it to be free
      if (controller.signal.aborted) {
        await releaseStorage();
        await deleteDossier(dossierId).catch(() => {});
        toast.info(t('import.cancelled'));
        return;
      }

      setImportResult(result);

      if (result.success) {
        // Fingerprint of the file received, shown here and with the dossier
        const recorded = await recordImportedFile(dossierId, source);
        if (recorded) setImportedFile(recorded);
        emitImported(dossierId, importFormatOf(file.name), false,
          { elements: result.elementsImported, links: result.linksImported, assets: result.assetsImported });
        toast.success(t('import.success'));
        // Request fitView to show the entire graph after import
        requestFitView();
        // The result (warnings, fingerprint) stays shown: the dossier opens on demand
        setImportedDossierId(dossierId);
      } else if (createdNewDossier) {
        // Import failed — delete the empty dossier we just created
        await releaseStorage();
        await deleteDossier(dossierId);
      }
    } catch (error) {
      // Delete the empty dossier if we created one before the error
      if (createdNewDossier) {
        await releaseStorage();
        await deleteDossier(dossierId).catch(() => {});
      }
      if (controller.signal.aborted) {
        toast.info(t('import.cancelled'));
        return;
      }
      setImportResult({
        success: false,
        elementsImported: 0,
        linksImported: 0,
        assetsImported: 0,
          reportImported: false,
        errors: [error instanceof Error ? error.message : t('import.unknownError')],
        warnings: [],
      });
    } finally {
      await releaseStorage();
      abortRef.current = null;
      setIsCancelling(false);
      setIsProcessing(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }, [targetDossierId, createDossier, deleteDossier, navigate, onClose, t, requestFitView, importIntoExistingDossier, setPendingDossierImport]);

  const handleDecryptAndImport = useCallback(async (encFile: File, password: string) => {
    setZnzipError(null);
    setIsProcessing(true);
    try {
      const decryptedFile = await decryptZipFile(encFile, password);
      setPendingEncryptedFile(null);
      setZnzipPassword('');
      await withImportProgress(() => processFile(decryptedFile, encFile));
    } catch (err) {
      setZnzipError(
        err instanceof WrongZipPasswordError ? t('import.wrongPassword')
          : err instanceof InvalidEncryptedZipError ? t('import.invalidEncryptedFile')
          : err instanceof Error ? err.message : String(err),
      );
    } finally {
      setIsProcessing(false);
    }
  }, [processFile, t]);

  const { toCsv, picker: sheetPicker } = useSpreadsheetToCsv();

  const handleFileSelect = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0];
    if (!chosen) return;

    // A workbook (XLSX, ODS) is imported as the CSV of the sheet chosen: the
    // dossier is named after it, and it may open on the column mapping
    const converted = await toCsv(chosen);
    if (!('file' in converted)) {
      if ('error' in converted) {
        setImportResult({ success: false, elementsImported: 0, linksImported: 0, assetsImported: 0, reportImported: false, errors: [converted.error], warnings: [] });
      }
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    const file = converted.file;

    // Detect .znzip before any processing
    if (file.name.endsWith('.znzip') || await isEncryptedZipFile(file)) {
      setPendingEncryptedFile(file);
      setZnzipPassword('');
      setZnzipError(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (targetDossierId !== 'new') {
      importIntoExistingDossier(file);
      return;
    }

    // FEC and GeoJSON with properties open an options step instead of
    // importing directly. The dossier is only created on confirmation, so a
    // cancelled step leaves nothing behind.
    if (/\.(txt|fec|json|geojson)$/i.test(file.name)) {
      const content = await importService.readFileAsText(file);
      // A GeoJSON offered in mass goes to the field mapping (processFile)
      if (!isMassGeoJSON(content) && openOptionStep(file, content)) {
        setImportResult(null);
        setImportedDossierId(null);
        setImportedFile(null);
        setFingerprintCopied(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
      }
    }

    setIsProcessing(true);
    setImportResult(null);
    setImportedDossierId(null);
    setImportedFile(null);
    setFingerprintCopied(false);
    await withImportProgress(() => processFile(file));
    setIsProcessing(false);
  }, [processFile, targetDossierId, importIntoExistingDossier, openOptionStep, toCsv]);

  // Confirming an options step (FEC, GeoJSON): the dossier is created
  // only here, and deleted if the import fails.
  const runPendingImport = useCallback(async (
    format: string,
    dossierName: string,
    run: (dossierId: string) => Promise<ImportResult>,
    clearPending: () => void,
  ) => {
    setIsProcessing(true);
    let dossierId = targetDossierId;
    let createdNewDossier = false;
    // The target's storage open for the whole import, released before any deletion (see processFile)
    let releaseStorage: () => Promise<void> = async () => {};
    try {
      if (targetDossierId === 'new') {
        const dossier = await createDossier(dossierName, '');
        dossierId = dossier.id;
        createdNewDossier = true;
      }
      releaseStorage = await storage().hold(dossierId as DossierId);
      const result = await withImportProgress(() => run(dossierId));
      setImportResult(result);
      if (result.success) {
        emitImported(dossierId, format, targetDossierId !== 'new',
          { elements: result.elementsImported, links: result.linksImported, assets: result.assetsImported });
        clearPending();
        toast.success(t('import.success'));
        requestFitView();
        setTimeout(() => {
          onClose();
          navigate(`/dossier/${dossierId}`);
        }, 1500);
      } else if (createdNewDossier) {
        await releaseStorage();
        await deleteDossier(dossierId).catch(() => {});
      }
    } catch (error) {
      if (createdNewDossier) {
        await releaseStorage();
        await deleteDossier(dossierId).catch(() => {});
      }
      setImportResult({
        success: false,
        elementsImported: 0,
        linksImported: 0,
        assetsImported: 0,
        reportImported: false,
        errors: [error instanceof Error ? error.message : t('import.unknownError')],
        warnings: [],
      });
    } finally {
      await releaseStorage();
      setIsProcessing(false);
    }
  }, [targetDossierId, createDossier, deleteDossier, navigate, onClose, requestFitView, t]);

  const handleFecImport = useCallback(() => {
    if (!pendingFEC) return;
    return runPendingImport(
      'fec',
      pendingFEC.fileName.replace(/\.(txt|fec)$/i, ''),
      (dossierId) => importFEC(pendingFEC.content, dossierId, fecOptions),
      () => setPendingFEC(null),
    );
  }, [pendingFEC, fecOptions, runPendingImport, setPendingFEC]);

  const handleGeoJSONImport = useCallback(() => {
    if (!pendingGeoJSON) return;
    return runPendingImport(
      'geojson',
      pendingGeoJSON.fileName.replace(/\.(geo)?json$/i, ''),
      (dossierId) => importService.importFromGeoJSON(pendingGeoJSON.content, dossierId, {
        labelField: geoJSONLabelField,
        fields: [...geoJSONFields],
        tag: geoJSONTag,
      }),
      () => setPendingGeoJSON(null),
    );
  }, [pendingGeoJSON, geoJSONLabelField, geoJSONFields, geoJSONTag, runPendingImport, setPendingGeoJSON]);

  // The mapping lives in a dossier: the chosen one, or a new one created here
  const setPendingJsonMapping = useUIStore((state) => state.setPendingJsonMapping);
  const openMapping = useCallback(async () => {
    const created = targetDossierId === 'new';
    const dossierId = created ? (await createDossier(t('import.newDossier'), '')).id : targetDossierId;
    if (created) useUIStore.getState().setProvisionalDossierId(dossierId);
    setPendingJsonMapping(dossierId);
    onClose();
    navigate(`/dossier/${dossierId}`);
  }, [targetDossierId, createDossier, t, setPendingJsonMapping, onClose, navigate]);

  const triggerFileSelect = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleCancelImport = useCallback(() => {
    abortRef.current?.abort();
    setIsCancelling(true);
    answerMove(false);
  }, [answerMove]);

  const handleClose = useCallback(() => {
    // While importing, only Cancel can close the modal
    if (abortRef.current) return;
    setImportResult(null);
    setImportedDossierId(null);
    setImportedFile(null);
    setFingerprintCopied(false);
    setTargetDossierId('new');
    setPendingFEC(null);
    setPendingGeoJSON(null);
    onClose();
  }, [onClose, setPendingFEC, setPendingGeoJSON]);

  const downloadCSVTemplate = useCallback(() => {
    const template = exportService.generateCSVTemplate();
    const filename = i18n.language === 'fr' ? 'modele_csv.csv' : 'csv_template.csv';
    exportService.download(template, filename, 'text/csv');
  }, [i18n.language]);

  const titleId = useId();
  // Import started from the drop zone (not an FEC/GeoJSON step, which has its own buttons)
  const importRunning = isProcessing && !pendingFEC && !pendingGeoJSON && !pendingEncryptedFile;

  if (!isOpen) return null;

  return (
    <>
      <DialogFrame
        onClose={handleClose}
        layer="z-[1000]"
        labelledBy={titleId}
        testId="import-modal"
        className="w-full max-w-md bg-bg-primary sketchy-border-soft modal-shadow flex flex-col max-h-[calc(100dvh-2rem)]"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-default">
          <h2 id={titleId} className="text-sm font-semibold text-text-primary">
            {t('import.title')}
          </h2>
          <button
            onClick={handleClose}
            disabled={importRunning}
            aria-label={t('common:actions.close')}
            className="p-1 text-text-tertiary hover:text-text-primary rounded disabled:opacity-40 disabled:pointer-events-none"
          >
            <X size={16} />
          </button>
        </div>

        {/* Content */}
        <div className="p-4 overflow-y-auto min-h-0 space-y-4">
          {/* Target selection */}
          <div>
            <label className="block text-xs font-medium text-text-secondary mb-2">
              {t('import.importInto')}
            </label>
            <select
              value={targetDossierId}
              onChange={(e) => setTargetDossierId(e.target.value)}
              disabled={isProcessing}
              className="w-full px-3 py-2 text-sm border border-border-default rounded bg-bg-primary text-text-primary disabled:opacity-50"
            >
              <option value="new">{t('import.newDossier')}</option>
              {dossiers.map((inv) => (
                <option key={inv.id} value={inv.id}>
                  {inv.name}
                </option>
              ))}
            </select>
          </div>

          {/* Hidden file input */}
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,.znzip,.json,.csv,.tsv,.parquet,.xlsx,.xlsm,.ods,.osintracker,.graphml,.gexf,.gml,.dot,.gv,.xml,.drawio,.anx,.anb,.excalidraw,.ged,.gw,.geojson,.txt,.fec,.mmd,.mermaid,.md,*/*"
            onChange={handleFileSelect}
            className="hidden"
            data-testid="import-file-input"
          />

          {/* An archive with a DataLake, the new dossier in the former storage */}
          {moveAsking && (
            <div className="space-y-2" data-testid="import-move-ask">
              <p className="text-xs text-text-primary">{t('import.moveAsk')}</p>
              <div className="flex gap-2">
                <button
                  onClick={() => answerMove(false)}
                  data-testid="import-move-no"
                  className="flex-1 text-xs text-text-secondary border border-border-default rounded py-1.5 hover:bg-bg-tertiary"
                >
                  {t('import.moveNo')}
                </button>
                <button
                  onClick={() => answerMove(true)}
                  data-testid="import-move-yes"
                  className="flex-1 text-xs font-medium bg-accent text-white rounded py-1.5 hover:bg-accent-hover"
                >
                  {t('import.moveYes')}
                </button>
              </div>
            </div>
          )}

          {/* FEC options step */}
          {pendingFEC && (
            <div className="space-y-2">
              <ImportProgressLine />
              <p className="text-xs font-medium text-text-primary">{t('import.fec.optionsTitle')}</p>
              <FECOptionsPanel
                fileName={pendingFEC.fileName}
                aggregate={pendingFEC.aggregate}
                options={fecOptions}
                onChange={setFecOptions}
              />
              <div className="flex gap-2">
                <button
                  onClick={() => setPendingFEC(null)}
                  className="flex-1 text-xs text-text-secondary border border-border-default rounded py-1.5 hover:bg-bg-tertiary"
                >
                  {t('common:actions.cancel')}
                </button>
                <button
                  onClick={handleFecImport}
                  disabled={isProcessing}
                  data-testid="fec-import-confirm"
                  className="flex-1 text-xs font-medium bg-accent text-white rounded py-1.5 hover:bg-accent-hover disabled:opacity-40"
                >
                  {isProcessing ? t('import.importing') : t('import.fec.confirm')}
                </button>
              </div>
            </div>
          )}

          {/* GeoJSON options step */}
          {pendingGeoJSON && (
            <div className="space-y-2">
              <ImportProgressLine />
              <p className="text-xs font-medium text-text-primary">{t('import.geojson.optionsTitle')}</p>
              <GeoJSONOptionsPanel
                pending={pendingGeoJSON}
                labelField={geoJSONLabelField}
                onLabelFieldChange={setGeoJSONLabelField}
                fields={geoJSONFields}
                onFieldsChange={setGeoJSONFields}
                tag={geoJSONTag}
                onTagChange={setGeoJSONTag}
              />
              <div className="flex gap-2">
                <button
                  onClick={() => setPendingGeoJSON(null)}
                  className="flex-1 text-xs text-text-secondary border border-border-default rounded py-1.5 hover:bg-bg-tertiary"
                >
                  {t('common:actions.cancel')}
                </button>
                <button
                  onClick={handleGeoJSONImport}
                  disabled={isProcessing}
                  data-testid="geojson-import-confirm"
                  className="flex-1 text-xs font-medium bg-accent text-white rounded py-1.5 hover:bg-accent-hover disabled:opacity-40"
                >
                  {isProcessing ? t('import.importing') : t('import.geojson.confirm')}
                </button>
              </div>
            </div>
          )}

          {/* .znzip decryption */}
          {pendingEncryptedFile && (
            <div className="p-3 border border-border-default rounded bg-bg-secondary space-y-2">
              <p className="text-xs text-text-secondary">
                <span className="font-mono block truncate">{pendingEncryptedFile.name}</span>
                {t('import.encryptedPrompt')}
              </p>
              <div className="relative">
                <input
                  type={showZnzipPassword ? 'text' : 'password'}
                  value={znzipPassword}
                  onChange={e => setZnzipPassword(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && znzipPassword && pendingEncryptedFile) {
                      handleDecryptAndImport(pendingEncryptedFile, znzipPassword);
                    }
                  }}
                  placeholder={t('passwordModal.passwordLabel')}
                  autoFocus
                  className="w-full text-sm border border-border-default rounded px-3 py-1.5 pr-8 focus:outline-none focus:border-accent bg-bg-primary"
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  onClick={() => setShowZnzipPassword(v => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-secondary"
                  aria-label={showZnzipPassword ? t('passwordModal.hidePassword') : t('passwordModal.showPassword')}
                  title={showZnzipPassword ? t('passwordModal.hidePassword') : t('passwordModal.showPassword')}
                >
                  {showZnzipPassword ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>
              </div>
              {znzipError && (
                <p className="text-xs text-error">{znzipError}</p>
              )}
              <div className="flex gap-2">
                <button
                  onClick={() => { setPendingEncryptedFile(null); setZnzipPassword(''); setZnzipError(null); }}
                  className="flex-1 text-xs text-text-secondary border border-border-default rounded py-1.5 hover:bg-bg-tertiary"
                >
                  {t('common:actions.cancel')}
                </button>
                <button
                  onClick={() => pendingEncryptedFile && handleDecryptAndImport(pendingEncryptedFile, znzipPassword)}
                  disabled={!znzipPassword || isProcessing}
                  className="flex-1 text-xs font-medium bg-accent text-white rounded py-1.5 hover:bg-accent-hover disabled:opacity-40"
                >
                  {isProcessing ? t('import.decrypting') : t('common:actions.import')}
                </button>
              </div>
            </div>
          )}

          {/* Import running: zone replaced by status and Cancel */}
          {importRunning && (
            <div className="w-full flex flex-col items-center gap-2 p-6 rounded border-2 border-dashed border-border-default bg-bg-secondary" data-testid="import-running">
              <Loader2 size={24} className="animate-spin text-text-tertiary" />
              <div className="text-sm font-medium text-text-primary">{t('import.importing')}</div>
              <ImportProgressLine className="text-xs text-text-secondary" />
              <div className="text-xs text-text-tertiary">{t('import.keepOpen')}</div>
              <button
                onClick={handleCancelImport}
                disabled={isCancelling}
                className="mt-1 px-3 py-1.5 text-sm font-medium rounded border border-border-default text-text-primary bg-bg-primary hover:bg-bg-tertiary disabled:opacity-50"
              >
                {isCancelling ? t('import.cancelling') : t('common:actions.cancel')}
              </button>
            </div>
          )}

          {/* Same zones as the import into a dossier: file, mapping, CSV template */}
          {!pendingFEC && !pendingGeoJSON && !importRunning && (
            <>
              <ImportDropZone onClick={triggerFileSelect} busy={isProcessing} />
              <ImportMappingEntry onClick={openMapping} />
              <CsvTemplateCard onDownload={downloadCSVTemplate} />
            </>
          )}

          {/* Import result */}
          {importResult && (
            <div
              className={`p-3 rounded ${
                importResult.success
                  ? 'bg-success/10 border border-success/30'
                  : 'bg-error/10 border border-error/30'
              }`}
            >
              <div className="flex items-center gap-2 mb-2">
                {importResult.success ? (
                  <CheckCircle size={16} className="text-success" />
                ) : (
                  <AlertCircle size={16} className="text-error" />
                )}
                <span
                  className={`text-sm font-medium ${
                    importResult.success ? 'text-success' : 'text-error'
                  }`}
                >
                  {importResult.success ? t('import.success') : t('import.error')}
                </span>
              </div>

              {importResult.success && (
                <div className="text-xs text-success space-y-1">
                  {importResult.elementsImported > 0 && (
                    <p>{t('import.successElements', { count: importResult.elementsImported })}</p>
                  )}
                  {importResult.linksImported > 0 && (
                    <p>{t('import.successLinks', { count: importResult.linksImported })}</p>
                  )}
                  {(importResult.eventsImported ?? 0) > 0 && (
                    <p>{t('import.successEvents', { count: importResult.eventsImported })}</p>
                  )}
                  {importResult.assetsImported > 0 && (
                    <p>{t('import.successAssets', { count: importResult.assetsImported })}</p>
                  )}
                </div>
              )}

              {importResult.errors.length > 0 && (
                <div className="text-xs text-error mt-2">
                  {importResult.errors.map((err, i) => (
                    <p key={i}>{err}</p>
                  ))}
                </div>
              )}

              {importResult.warnings.length > 0 && (
                <div className="text-xs text-warning mt-2">
                  <p className="font-medium">{t('import.warnings')}</p>
                  {importResult.warnings.slice(0, 5).map((warn, i) => (
                    <p key={i}>{warn}</p>
                  ))}
                  {importResult.warnings.length > 5 && (
                    <p>{t('import.andMore', { count: importResult.warnings.length - 5 })}</p>
                  )}
                </div>
              )}

              {importedFile && (
                <div className="mt-2 pt-2 border-t border-border-default" data-testid="import-fingerprint-panel">
                  <div className="flex items-baseline gap-2">
                    <span className="text-xs font-medium text-text-secondary">{t('export.fingerprint.title')}</span>
                    <span className="text-xs text-text-tertiary truncate">{importedFile.filename}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <code data-testid="import-fingerprint" className="flex-1 text-xs font-mono text-text-primary break-all select-all">
                      {importedFile.sha256}
                    </code>
                    <button
                      type="button"
                      onClick={() => navigator.clipboard.writeText(importedFile.sha256).then(() => setFingerprintCopied(true), () => {})}
                      title={t('export.fingerprint.copy')}
                      aria-label={t('export.fingerprint.copy')}
                      className="p-1 rounded text-text-secondary hover:bg-bg-secondary hover:text-text-primary"
                    >
                      {fingerprintCopied ? <Check size={14} /> : <Copy size={14} />}
                    </button>
                  </div>
                </div>
              )}

              {importedDossierId && (
                <div className="mt-3 flex justify-end">
                  <button
                    type="button"
                    data-testid="import-open-dossier"
                    autoFocus
                    onClick={() => {
                      const id = importedDossierId;
                      setImportedDossierId(null);
                      setImportedFile(null);
                      onClose();
                      navigate(`/dossier/${id}`);
                    }}
                    className="bg-accent text-white hover:bg-accent-hover px-3 py-1.5 text-sm font-medium rounded sketchy-border"
                  >
                    {t('import.openDossier')}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </DialogFrame>
      {sheetPicker}
    </>
  );
}
