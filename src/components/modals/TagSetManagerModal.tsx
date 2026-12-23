import { useState, useCallback, useRef, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, RotateCcw, Pencil, Trash2, Circle, Square, Diamond, RectangleHorizontal, Hexagon, Download, Upload, HelpCircle, Search } from 'lucide-react';
import { Modal, Button, IconButton, ResolvedIcon, iconNameResolves } from '../common';
import { useTagSetStore, useUIStore, useCustomIconStore } from '../../stores';
import { CUSTOM_ICON_PREFIX, isCustomIconName, customIconIdFromName } from '../../types';
import { sanitizeSvgIcon } from '../../utils/svgIcon';
import { TagSetEditorModal } from './TagSetEditorModal';
import { ConfirmDeleteModal } from './ConfirmDeleteModal';
import type { TagSet, TagSetId, ElementShape, SuggestedProperty, TagSetDefaultVisual } from '../../types';
import { downloadBlob } from '../../utils/download';
import { escapeCsvField, parseCSVLine as parseCSVRow, splitCSVRecords, unescapeCsvField } from '../../utils/csv';
import { useShallow } from 'zustand/react/shallow';

// This app's own CSV export: its formula guard is dropped on the way back
const parseCSVLine = (line: string): string[] => parseCSVRow(line, ',').map(unescapeCsvField);

interface TagSetManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Tags in use where the manager is opened (a dossier, a DataLake): those without a TagSet listed apart */
  usedTags?: readonly string[];
}

const shapeIcons: Record<ElementShape, typeof Circle> = {
  circle: Circle,
  square: Square,
  diamond: Diamond,
  rectangle: RectangleHorizontal,
  hexagon: Hexagon,
};

// Export format version for future compatibility
// v2: adds customIcons (user-imported SVG referenced as custom:<id>)
const EXPORT_VERSION = 2;

interface ExportedTagSet {
  name: string;
  description: string;
  defaultVisual: TagSetDefaultVisual;
  suggestedProperties: SuggestedProperty[];
}

interface ExportedTagSetCustomIcon {
  id: string;
  name: string;
  svg: string;
}

interface TagSetExportData {
  version: number;
  exportedAt: string;
  tagSets: ExportedTagSet[];
  customIcons?: ExportedTagSetCustomIcon[];
}

// Validation helpers
function isValidExportData(data: unknown): data is TagSetExportData {
  if (!data || typeof data !== 'object') return false;
  const obj = data as Record<string, unknown>;

  if (typeof obj.version !== 'number') return false;
  if (!Array.isArray(obj.tagSets)) return false;

  return obj.tagSets.every(isValidExportedTagSet);
}

function isValidExportedTagSet(data: unknown): data is ExportedTagSet {
  if (!data || typeof data !== 'object') return false;
  const obj = data as Record<string, unknown>;

  if (typeof obj.name !== 'string' || !obj.name.trim()) return false;
  if (typeof obj.description !== 'string') return false;
  if (!obj.defaultVisual || typeof obj.defaultVisual !== 'object') return false;
  if (!Array.isArray(obj.suggestedProperties)) return false;

  return true;
}

export function TagSetManagerModal({ isOpen, onClose, usedTags }: TagSetManagerModalProps) {
  const { t } = useTranslation(['modals', 'common']);
  const { delete: deleteTagSet, resetToDefaults, create, nameExists } = useTagSetStore(useShallow((s) => ({ delete: s.delete, resetToDefaults: s.resetToDefaults, create: s.create, nameExists: s.nameExists })));
  const showToast = useUIStore((state) => state.showToast);

  const [editingTagSet, setEditingTagSet] = useState<TagSet | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  // The name a new TagSet starts with (a tag in use without one)
  const [createName, setCreateName] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<TagSet | null>(null);
  const [query, setQuery] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const tagSetsById = useTagSetStore((s) => s.tagSets);
  const tagSets = useMemo(
    () => Array.from(tagSetsById.values()).sort((a, b) => a.name.localeCompare(b.name, 'fr')),
    [tagSetsById],
  );

  const filteredTagSets = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tagSets;
    return tagSets.filter((ts) => ts.name.toLowerCase().includes(q));
  }, [tagSets, query]);

  // Tags in use without a TagSet, the search applied
  const bareTags = useMemo(() => {
    if (!usedTags?.length) return [];
    const named = new Set(tagSets.map((ts) => ts.name.toLowerCase()));
    const q = query.trim().toLowerCase();
    return [...new Set(usedTags.map((tag) => tag.trim()).filter(Boolean))]
      .filter((tag) => !named.has(tag.toLowerCase()) && (!q || tag.toLowerCase().includes(q)))
      .sort((a, b) => a.localeCompare(b, 'fr'));
  }, [usedTags, tagSets, query]);

  const handleEdit = useCallback((tagSet: TagSet) => {
    setEditingTagSet(tagSet);
  }, []);

  const handleCreate = useCallback((name = '') => {
    setCreateName(name);
    setIsCreating(true);
  }, []);

  const handleCloseEditor = useCallback(() => {
    setEditingTagSet(null);
    setIsCreating(false);
  }, []);

  const handleDelete = useCallback(async (id: TagSetId, name: string) => {
    await deleteTagSet(id);
    showToast('success', t('tagSets.tagDeleted', { name }));
  }, [deleteTagSet, showToast, t]);

  const handleReset = useCallback(async () => {
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    await resetToDefaults();
    showToast('success', t('tagSets.tagsReset'));
    setConfirmReset(false);
  }, [confirmReset, resetToDefaults, showToast, t]);

  // Export all TagSets to JSON file (embedding referenced custom icons)
  const handleExportJSON = useCallback(() => {
    const iconStore = useCustomIconStore.getState();
    const customIcons: ExportedTagSetCustomIcon[] = [];
    const seenIconIds = new Set<string>();
    for (const ts of tagSets) {
      const iconName = ts.defaultVisual.icon;
      if (!isCustomIconName(iconName)) continue;
      const id = customIconIdFromName(iconName);
      if (seenIconIds.has(id)) continue;
      seenIconIds.add(id);
      const icon = iconStore.icons.get(id);
      if (icon) customIcons.push({ id: icon.id, name: icon.name, svg: icon.svg });
    }

    const exportData: TagSetExportData = {
      version: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      tagSets: tagSets.map((ts) => ({
        name: ts.name,
        description: ts.description,
        defaultVisual: ts.defaultVisual,
        suggestedProperties: ts.suggestedProperties,
      })),
      customIcons: customIcons.length > 0 ? customIcons : undefined,
    };

    const blob = new Blob([JSON.stringify(exportData, null, 2)], {
      type: 'application/json',
    });
    downloadBlob(blob, `zeroneurone-tagsets-${new Date().toISOString().split('T')[0]}.json`);

    showToast('success', t('tagSets.tagsExportedJson', { count: tagSets.length }));
  }, [tagSets, showToast, t]);

  const handleExportCSV = useCallback(() => {
    // Properties are joined with ';': quoted too
    const escapeCSV = (value: string) => escapeCsvField(value, ';');

    const headers = ['nom', 'description', 'couleur', 'forme', 'proprietes'];
    const rows = tagSets.map((ts) => {
      // Format properties as "key:type;key:type;..."
      const propsStr = ts.suggestedProperties
        .map((p) => `${p.key}:${p.type}${p.choices ? ':' + p.choices.join('|') : ''}`)
        .join(';');
      return [
        escapeCSV(ts.name),
        escapeCSV(ts.description),
        ts.defaultVisual.color || '',
        ts.defaultVisual.shape || '',
        escapeCSV(propsStr),
      ].join(',');
    });

    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    downloadBlob(blob, `zeroneurone-tagsets-${new Date().toISOString().split('T')[0]}.csv`);

    showToast('success', t('tagSets.tagsExportedCsv', { count: tagSets.length }));
  }, [tagSets, showToast, t]);

  const handleDownloadTemplate = useCallback(() => {
    const template = `nom,description,couleur,forme,proprietes
Personne,Une personne physique,#3b82f6,circle,prenom:text;nom:text;date_naissance:date
Entreprise,Une societe,#22c55e,square,raison_sociale:text;siret:text
Vehicule,Un vehicule,#f97316,diamond,immatriculation:text;marque:text;modele:text
Adresse,Une adresse postale,#8b5cf6,rectangle,rue:text;ville:text;code_postal:text`;

    const blob = new Blob([template], { type: 'text/csv' });
    downloadBlob(blob, 'modele-tagsets.csv');
  }, []);

  // Trigger file input for import
  const handleImportClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);


  // Handle file selection for import (JSON or CSV)
  const handleFileChange = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    // Reset input for future imports
    event.target.value = '';

    try {
      const text = await file.text();
      let imported = 0;
      let skipped = 0;

      if (file.name.endsWith('.csv')) {
        // CSV import
        const lines = splitCSVRecords(text);
        if (lines.length < 2) {
          showToast('error', t('tagSets.csvEmptyOrInvalid'));
          return;
        }

        const headers = parseCSVLine(lines[0]).map((h) => h.toLowerCase().trim());
        const nameIdx = headers.findIndex((h) => ['nom', 'name'].includes(h));
        const descIdx = headers.findIndex((h) => ['description', 'desc'].includes(h));
        const colorIdx = headers.findIndex((h) => ['couleur', 'color'].includes(h));
        const shapeIdx = headers.findIndex((h) => ['forme', 'shape'].includes(h));
        const propsIdx = headers.findIndex((h) => ['proprietes', 'properties', 'props'].includes(h));

        if (nameIdx === -1) {
          showToast('error', t('tagSets.csvMissingNameColumn'));
          return;
        }

        for (let i = 1; i < lines.length; i++) {
          const values = parseCSVLine(lines[i]);
          const name = values[nameIdx]?.trim();
          if (!name) continue;

          if (nameExists(name)) {
            skipped++;
            continue;
          }

          // Parse properties from "key:type;key:type" format
          const suggestedProperties: SuggestedProperty[] = [];
          if (propsIdx >= 0 && values[propsIdx]) {
            const propsStr = values[propsIdx].trim();
            if (propsStr) {
              const propParts = propsStr.split(';');
              for (const part of propParts) {
                const [key, type, choicesStr] = part.split(':');
                if (key && type) {
                  const prop: SuggestedProperty = {
                    key: key.trim(),
                    type: type.trim() as SuggestedProperty['type'],
                    description: '',
                    placeholder: '',
                  };
                  if (choicesStr) {
                    prop.choices = choicesStr.split('|').map((c) => c.trim());
                  }
                  suggestedProperties.push(prop);
                }
              }
            }
          }

          const shape = shapeIdx >= 0 ? values[shapeIdx]?.trim() : '';
          const validShapes = ['circle', 'square', 'diamond', 'rectangle'];

          await create({
            name,
            description: descIdx >= 0 ? values[descIdx] || '' : '',
            defaultVisual: {
              color: colorIdx >= 0 && values[colorIdx] ? values[colorIdx].trim() : null,
              shape: validShapes.includes(shape) ? shape as ElementShape : null,
              icon: null,
            },
            suggestedProperties,
            isBuiltIn: false,
          });
          imported++;
        }
      } else {
        // JSON import
        const data = JSON.parse(text);

        if (!isValidExportData(data)) {
          showToast('error', t('tagSets.invalidJsonFormat'));
          return;
        }

        // Recreate embedded custom icons (v2), remapping custom:<id> references
        const iconIdMap = new Map<string, string>();
        if (Array.isArray(data.customIcons)) {
          const createIcon = useCustomIconStore.getState().create;
          for (const exportedIcon of data.customIcons.slice(0, 500)) {
            try {
              if (typeof exportedIcon.svg !== 'string' || typeof exportedIcon.id !== 'string') continue;
              const svg = sanitizeSvgIcon(exportedIcon.svg);
              const name = typeof exportedIcon.name === 'string' && exportedIcon.name.trim()
                ? exportedIcon.name.trim().slice(0, 100)
                : 'icon';
              const icon = await createIcon(name, svg);
              iconIdMap.set(exportedIcon.id, icon.id);
            } catch { /* invalid SVG skipped; the referencing TagSet falls back to no icon */ }
          }
        }
        const remapIcon = (iconName: string | null): string | null => {
          if (!isCustomIconName(iconName)) return iconName;
          const newId = iconIdMap.get(customIconIdFromName(iconName));
          return newId ? `${CUSTOM_ICON_PREFIX}${newId}` : null;
        };

        for (const exportedTagSet of data.tagSets) {
          if (nameExists(exportedTagSet.name)) {
            skipped++;
            continue;
          }

          await create({
            name: exportedTagSet.name,
            description: exportedTagSet.description,
            defaultVisual: {
              ...exportedTagSet.defaultVisual,
              icon: remapIcon(exportedTagSet.defaultVisual.icon),
            },
            suggestedProperties: exportedTagSet.suggestedProperties,
            isBuiltIn: false,
          });
          imported++;
        }
      }

      if (imported > 0 && skipped > 0) {
        showToast('success', t('tagSets.tagsImportedWithSkipped', { imported, skipped }));
      } else if (imported > 0) {
        showToast('success', t('tagSets.tagsImported', { imported }));
      } else if (skipped > 0) {
        showToast('warning', t('tagSets.noTagsImported', { skipped }));
      } else {
        showToast('warning', t('tagSets.noTagsToImport'));
      }
    } catch (err) {
      console.error('Import error:', err);
      showToast('error', t('tagSets.importError'));
    }
  }, [create, nameExists, showToast, t]);

  return (
    <>
      <Modal
        isOpen={isOpen && !editingTagSet && !isCreating}
        onClose={onClose}
        title={t('tagSets.title')}
        width="lg"
        fixedHeight
        footer={
          <div className="flex justify-between w-full">
            <div className="flex gap-2">
              <Button
                variant="secondary"
                onClick={handleReset}
                className={confirmReset ? 'text-error border-error' : ''}
              >
                <RotateCcw size={14} />
                {confirmReset ? t('tagSets.confirmReset') : t('tagSets.reset')}
              </Button>
            </div>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={handleImportClick}>
                <Download size={14} />
                {t('common:actions.import')}
              </Button>
              <Button variant="secondary" onClick={handleExportCSV}>
                <Upload size={14} />
                CSV
              </Button>
              <Button variant="secondary" onClick={handleExportJSON}>
                <Upload size={14} />
                JSON
              </Button>
              <Button variant="secondary" onClick={onClose}>
                {t('common:actions.close')}
              </Button>
            </div>
          </div>
        }
      >
        <div className="space-y-3">
          {/* Help section */}
          <div className="border border-border-default rounded">
            <button
              onClick={() => setShowHelp(!showHelp)}
              className="w-full flex items-center gap-2 px-3 py-2 text-xs text-text-secondary hover:text-text-primary transition-colors"
            >
              <HelpCircle size={14} />
              <span>{t('tagSets.help.title')}</span>
              <span className="ml-auto text-text-tertiary">{showHelp ? '−' : '+'}</span>
            </button>
            {showHelp && (
              <div className="px-3 pb-3 text-xs text-text-tertiary space-y-3 border-t border-border-default pt-2">
                <div>
                  <p className="font-medium text-text-secondary mb-1">{t('tagSets.help.whatIsTag')}</p>
                  <p>{t('tagSets.help.tagDescription')}</p>
                </div>
                <div>
                  <p className="font-medium text-text-secondary mb-1">{t('tagSets.help.suggestedPropertiesTitle')}</p>
                  <p>{t('tagSets.help.suggestedPropertiesDesc')}</p>
                </div>
                <div>
                  <p className="font-medium text-text-secondary mb-1">{t('tagSets.help.importTitle')}</p>
                  <p className="mb-2">{t('tagSets.help.importDesc')}</p>
                  <div className="bg-bg-secondary p-2 rounded text-xs font-mono">
                    <p className="text-text-secondary mb-1">{t('tagSets.help.csvFormat')}</p>
                    <p>nom,description,couleur,forme,proprietes</p>
                    <p>Personne,Une personne,#3b82f6,circle,prenom:text;nom:text</p>
                  </div>
                  <button
                    onClick={handleDownloadTemplate}
                    className="mt-2 flex items-center gap-1 text-accent hover:underline"
                  >
                    <Download size={12} />
                    {t('tagSets.help.downloadTemplate')}
                  </button>
                </div>
                <div>
                  <p className="font-medium text-text-secondary mb-1">{t('tagSets.help.propertyTypesTitle')}</p>
                  <p className="font-mono text-xs">
                    text, number, date, datetime, boolean, choice, country, geo, link
                  </p>
                  <p className="mt-1">
                    {t('tagSets.help.propertyTypesChoiceDesc')} <code className="bg-bg-tertiary px-1 rounded">statut:choice:actif|inactif|suspendu</code>
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Search, and the new tag at hand above a long list */}
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-tertiary pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('common:actions.search')}
                aria-label={t('common:actions.search')}
                className="w-full pl-7 pr-2 py-1.5 text-sm sketchy-border border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent"
              />
            </div>
            <Button variant="secondary" onClick={() => handleCreate()} data-testid="tagset-new" className="shrink-0">
              <Plus size={14} />
              {t('tagSets.newTag')}
            </Button>
          </div>

          {/* TagSet list */}
          {filteredTagSets.map((tagSet) => (
            <TagSetListItem
              key={tagSet.id}
              tagSet={tagSet}
              onEdit={() => handleEdit(tagSet)}
              onDelete={() => setPendingDelete(tagSet)}
            />
          ))}
          {bareTags.length > 0 && (
            <div className="pt-2" data-testid="tagset-bare-list">
              <p className="text-xs font-medium text-text-secondary mb-1">{t('tagSets.withoutLook')}</p>
              {bareTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => handleCreate(tag)}
                  data-testid="tagset-bare"
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-sm text-left text-text-primary hover:bg-bg-secondary rounded"
                >
                  <Circle size={14} className="text-text-tertiary shrink-0" />
                  <span className="truncate">{tag}</span>
                </button>
              ))}
            </div>
          )}
          {query.trim() && filteredTagSets.length === 0 && bareTags.length === 0 && (
            <p className="text-xs text-text-tertiary text-center py-3">
              {t('search.noResults', { query: query.trim() })}
            </p>
          )}

          {/* Hidden file input for import */}
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.csv"
            onChange={handleFileChange}
            className="hidden"
          />
        </div>
      </Modal>

      {/* Delete confirmation, stacked over the manager */}
      {pendingDelete && (
        <ConfirmDeleteModal
          isOpen={true}
          onClose={() => setPendingDelete(null)}
          onConfirm={() => handleDelete(pendingDelete.id, pendingDelete.name)}
          title={t('common:actions.delete')}
          message={t('tagSets.deleteConfirm', { name: pendingDelete.name })}
        />
      )}

      {/* Editor modal for editing */}
      {editingTagSet && (
        <TagSetEditorModal
          isOpen={true}
          onClose={handleCloseEditor}
          tagSet={editingTagSet}
        />
      )}

      {/* Editor modal for creating */}
      {isCreating && (
        <TagSetEditorModal
          isOpen={true}
          onClose={handleCloseEditor}
          initialName={createName}
        />
      )}
    </>
  );
}

interface TagSetListItemProps {
  tagSet: TagSet;
  onEdit: () => void;
  onDelete: () => void;
}

function TagSetListItem({ tagSet, onEdit, onDelete }: TagSetListItemProps) {
  const { t } = useTranslation(['modals', 'common']);

  // Get configured icon if it resolves, otherwise use shape icon
  const iconName = tagSet.defaultVisual.icon;
  const hasIcon = iconName ? iconNameResolves(iconName) : false;
  const ShapeIcon = tagSet.defaultVisual.shape
    ? shapeIcons[tagSet.defaultVisual.shape]
    : Circle;

  return (
    <div className="flex items-center gap-3 p-3 bg-bg-secondary border border-border-default rounded hover:border-border-strong transition-colors group">
      {/* Visual indicator */}
      <div
        className="flex-shrink-0 w-8 h-8 flex items-center justify-center rounded"
        style={{
          backgroundColor: tagSet.defaultVisual.color || 'var(--color-bg-tertiary)',
        }}
      >
        {hasIcon && iconName ? (
          <ResolvedIcon
            name={iconName}
            size={18}
            style={{
              color: tagSet.defaultVisual.color ? 'white' : 'var(--color-text-secondary)',
            }}
          />
        ) : (
          <ShapeIcon
            size={18}
            style={{
              color: tagSet.defaultVisual.color ? 'white' : 'var(--color-text-secondary)',
            }}
          />
        )}
      </div>

      {/* Name and info */}
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium text-text-primary truncate">
          {tagSet.name}
        </div>
        <div className="text-xs text-text-tertiary">
          {t('tagSets.propertiesCount', { count: tagSet.suggestedProperties.length })}
          {tagSet.isBuiltIn && ` • ${t('tagSets.builtIn')}`}
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
        <IconButton onClick={onEdit} size="sm" title={t('common:actions.edit')}>
          <Pencil size={14} />
        </IconButton>
        {!tagSet.isBuiltIn && (
          <IconButton onClick={onDelete} size="sm" title={t('common:actions.delete')}>
            <Trash2 size={14} />
          </IconButton>
        )}
      </div>
    </div>
  );
}
