import { useState, useCallback, useRef, useEffect, useMemo, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { X, Plus, Sparkles, Check, Pencil } from 'lucide-react';
import { DropdownPortal, IconPickerCompact, ResolvedIcon, iconNameResolves } from '../common';
import { useTagSetStore } from '../../stores';
import { TagDot } from '../common/TagDot';
import { useTagColors } from '../../hooks/useTagColors';
import { TagColorPicker } from './TagColorPicker';

const TAG_DRAG_MIME = 'application/x-zeroneurone-tag';

interface TagsEditorProps {
  tags: string[];
  onChange: (tags: string[]) => void;
  /** Suggested tags from the dossier (existing tags used elsewhere) */
  suggestions?: string[];
  /** Callback when a new tag is created (to add to dossier settings) */
  onNewTag?: (tag: string) => void;
  /** Callback when a tag from a TagSet is added (to show suggested properties popup) */
  onTagSetTagAdded?: (tagSetName: string) => void;
  /** When provided, tags can be renamed inline (rename scope is the caller's: usually the whole dossier) */
  onRenameTag?: (oldName: string, newName: string) => void | Promise<void>;
}

export function TagsEditor({ tags, onChange, suggestions = [], onNewTag, onTagSetTagAdded, onRenameTag }: TagsEditorProps) {
  const { t } = useTranslation('panels');
  const [inputValue, setInputValue] = useState('');
  const [isAdding, setIsAdding] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [selectedSuggestionIndex, setSelectedSuggestionIndex] = useState(-1);
  const [newTagIcon, setNewTagIcon] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [editingTagIcon, setEditingTagIcon] = useState<string | null>(null);
  // Tag whose colour is being chosen, and the dot the picker opens under
  const [editingTagColor, setEditingTagColor] = useState<string | null>(null);
  const colorAnchorRef = useRef<HTMLElement | null>(null);

  const [renamingTag, setRenamingTag] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);

  // State for drag-and-drop reordering (tag order matters: the first tag drives some exports)
  const [draggingTag, setDraggingTag] = useState<string | null>(null);
  const [dragOverTag, setDragOverTag] = useState<string | null>(null);

  const tagColors = useTagColors();

  const tagSetsMap = useTagSetStore((state) => state.tagSets);
  const createTagSet = useTagSetStore((state) => state.create);
  const updateTagSet = useTagSetStore((state) => state.update);

  const tagSetNames = useMemo(() => {
    return new Set(Array.from(tagSetsMap.values()).map((ts) => ts.name));
  }, [tagSetsMap]);

  // Map tag names to their icons and IDs (from TagSets)
  const tagSetData = useMemo(() => {
    const data = new Map<string, { icon: string | null; id: string; tagSet: typeof tagSetsMap extends Map<string, infer T> ? T : never }>();
    for (const ts of tagSetsMap.values()) {
      data.set(ts.name, { icon: ts.defaultVisual.icon, id: ts.id, tagSet: ts });
    }
    return data;
  }, [tagSetsMap]);

  // For backward compatibility
  const tagIcons = useMemo(() => {
    const icons = new Map<string, string | null>();
    for (const [name, data] of tagSetData) {
      if (data.icon) {
        icons.set(name, data.icon);
      }
    }
    return icons;
  }, [tagSetData]);


  // Merge TagSet names with dossier suggestions (unique, sorted)
  const allSuggestions = useMemo(() => {
    const tagSetNamesList = Array.from(tagSetsMap.values()).map((ts) => ts.name);
    const merged = new Set([...tagSetNamesList, ...suggestions]);
    return Array.from(merged).sort((a, b) => a.localeCompare(b, 'fr'));
  }, [tagSetsMap, suggestions]);

  // Filter suggestions based on input value and exclude already added tags
  const filteredSuggestions = allSuggestions.filter(
    (s) =>
      !tags.includes(s) &&
      s.toLowerCase().includes(inputValue.toLowerCase())
  );

  const shouldShowSuggestions = showSuggestions && allSuggestions.length > 0;

  const handleAddTag = useCallback(async (tagToAdd?: string) => {
    const trimmed = (tagToAdd || inputValue).trim();
    if (trimmed && !tags.includes(trimmed)) {
      // If a new tag with an icon, create a TagSet for it
      if (newTagIcon && !tagSetNames.has(trimmed)) {
        await createTagSet({
          name: trimmed,
          description: '',
          defaultVisual: { color: null, shape: null, icon: newTagIcon },
          suggestedProperties: [],
          isBuiltIn: false,
        });
      }

      onChange([...tags, trimmed]);

      // Check if this tag is from a TagSet (to trigger property suggestions)
      if (onTagSetTagAdded && tagSetNames.has(trimmed)) {
        onTagSetTagAdded(trimmed);
      }

      // Notify parent to add to dossier settings if it's a new tag (not from TagSet or suggestions)
      if (onNewTag && !suggestions.includes(trimmed) && !tagSetNames.has(trimmed) && !newTagIcon) {
        onNewTag(trimmed);
      }
    }
    setInputValue('');
    setNewTagIcon(null);
    setShowSuggestions(false);
    setSelectedSuggestionIndex(-1);
    setIsAdding(false);
  }, [inputValue, tags, onChange, onNewTag, onTagSetTagAdded, suggestions, tagSetNames, newTagIcon, createTagSet]);

  const handleRemoveTag = useCallback(
    (tagToRemove: string) => {
      onChange(tags.filter((tag) => tag !== tagToRemove));
    },
    [tags, onChange]
  );

  const handleReorderDrop = useCallback(
    (targetTag: string) => {
      const from = draggingTag ? tags.indexOf(draggingTag) : -1;
      const to = tags.indexOf(targetTag);
      setDraggingTag(null);
      setDragOverTag(null);
      if (from < 0 || to < 0 || from === to) return;
      const reordered = [...tags];
      reordered.splice(from, 1);
      reordered.splice(to, 0, tags[from]);
      onChange(reordered);
    },
    [draggingTag, tags, onChange]
  );

  const handleStartRename = useCallback((tag: string) => {
    setRenamingTag(tag);
    setRenameValue(tag);
  }, []);

  const handleCommitRename = useCallback(async () => {
    const oldName = renamingTag;
    const trimmed = renameValue.trim();
    setRenamingTag(null);
    setRenameValue('');
    if (!oldName || !trimmed || trimmed === oldName || !onRenameTag) return;
    await onRenameTag(oldName, trimmed);
  }, [renamingTag, renameValue, onRenameTag]);

  const handleRenameKeyDown = useCallback((e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleCommitRename();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setRenamingTag(null);
      setRenameValue('');
    }
  }, [handleCommitRename]);

  useEffect(() => {
    if (renamingTag) renameInputRef.current?.focus();
  }, [renamingTag]);

  const handleTagIconChange = useCallback(async (tagName: string, newIcon: string | null) => {
    const existingData = tagSetData.get(tagName);

    if (existingData) {
      await updateTagSet(existingData.id, {
        defaultVisual: {
          ...existingData.tagSet.defaultVisual,
          icon: newIcon,
        },
      });
    } else if (newIcon) {
      await createTagSet({
        name: tagName,
        description: '',
        defaultVisual: { color: null, shape: null, icon: newIcon },
        suggestedProperties: [],
        isBuiltIn: false,
      });
    }
    setEditingTagIcon(null);
  }, [tagSetData, updateTagSet, createTagSet]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (selectedSuggestionIndex >= 0 && filteredSuggestions[selectedSuggestionIndex]) {
          handleAddTag(filteredSuggestions[selectedSuggestionIndex]);
        } else {
          handleAddTag();
        }
      } else if (e.key === 'Escape') {
        setInputValue('');
        setIsAdding(false);
        setShowSuggestions(false);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedSuggestionIndex((prev) =>
          prev < filteredSuggestions.length - 1 ? prev + 1 : prev
        );
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedSuggestionIndex((prev) => (prev > 0 ? prev - 1 : -1));
      }
    },
    [handleAddTag, filteredSuggestions, selectedSuggestionIndex]
  );

  const handleCloseSuggestions = useCallback(() => {
    setShowSuggestions(false);
  }, []);

  // Reset selection when suggestions change
  useEffect(() => {
    setSelectedSuggestionIndex(-1);
  }, [inputValue]);

  return (
    <div className="space-y-2">
      {/* Tags list */}
      <div className="flex flex-wrap gap-1.5">
        {tags.map((tag, index) => {
          const iconName = tagIcons.get(tag);
          const hasIcon = iconName ? iconNameResolves(iconName) : false;
          const isEditingIcon = editingTagIcon === tag;
          const canReorder = tags.length > 1 && !isEditingIcon && renamingTag !== tag;

          return (
            <span
              key={tag}
              draggable={canReorder}
              onDragStart={canReorder ? (e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData(TAG_DRAG_MIME, tag);
                setDraggingTag(tag);
              } : undefined}
              onDragEnter={(e) => {
                if (!draggingTag) return;
                e.preventDefault();
                setDragOverTag(tag);
              }}
              onDragOver={(e) => {
                if (!draggingTag) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
              }}
              onDrop={(e) => {
                if (!draggingTag) return;
                e.preventDefault();
                handleReorderDrop(tag);
              }}
              onDragEnd={() => {
                setDraggingTag(null);
                setDragOverTag(null);
              }}
              title={canReorder ? t('detail.tags.dragToReorder') : undefined}
              className={`inline-flex items-center gap-1 px-2 py-0.5 bg-bg-tertiary text-text-secondary text-xs rounded border group ${
                canReorder ? 'cursor-grab active:cursor-grabbing' : ''
              } ${draggingTag === tag ? 'opacity-50' : ''} ${
                dragOverTag === tag && draggingTag !== tag
                  ? 'border-accent'
                  : index === 0 && tags.length > 1
                    ? 'border-text-tertiary'
                    : 'border-transparent'
              }`}
            >
              <button
                type="button"
                onClick={(e) => { colorAnchorRef.current = e.currentTarget; setEditingTagColor(tag); }}
                className={`inline-flex items-center focus:outline-none ${tagColors.get(tag) ? '' : 'opacity-0 group-hover:opacity-100 transition-opacity'}`}
                title={t('detail.tags.changeColor')}
                aria-label={t('detail.tags.changeColor')}
                data-testid="tag-color-dot"
              >
                {tagColors.get(tag)
                  ? <TagDot color={tagColors.get(tag)} />
                  : <span aria-hidden="true" className="inline-block w-2 h-2 rounded-full border border-dashed border-text-tertiary" />}
              </button>
              {editingTagColor === tag && (
                <TagColorPicker tag={tag} anchorRef={colorAnchorRef} onClose={() => setEditingTagColor(null)} />
              )}
              {/* Icon edit area */}
              {isEditingIcon ? (
                <IconPickerCompact
                  value={iconName || null}
                  onChange={(newIcon) => handleTagIconChange(tag, newIcon)}
                />
              ) : hasIcon && iconName ? (
                <button
                  onClick={() => setEditingTagIcon(tag)}
                  className="hover:text-accent focus:outline-none"
                  title={t('detail.tags.editIcon')}
                >
                  <ResolvedIcon name={iconName} size={12} className="text-text-tertiary" />
                </button>
              ) : (
                <button
                  onClick={() => setEditingTagIcon(tag)}
                  className="opacity-0 group-hover:opacity-100 hover:text-accent focus:outline-none transition-opacity"
                  title={t('detail.tags.addIcon')}
                >
                  <Plus size={10} />
                </button>
              )}
              {renamingTag === tag ? (
                <input
                  ref={renameInputRef}
                  type="text"
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onKeyDown={handleRenameKeyDown}
                  onBlur={handleCommitRename}
                  className="px-1 py-0 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary min-w-[80px] max-w-[160px]"
                  style={{ width: `${Math.max(renameValue.length, 6)}ch` }}
                />
              ) : onRenameTag ? (
                <span
                  onDoubleClick={() => handleStartRename(tag)}
                  title={t('detail.tags.renameHint')}
                >
                  {tag}
                </span>
              ) : (
                tag
              )}
              {onRenameTag && renamingTag !== tag && (
                <button
                  onClick={() => handleStartRename(tag)}
                  className="opacity-0 group-hover:opacity-100 hover:text-accent focus:outline-none transition-opacity"
                  title={t('detail.tags.renameTag')}
                >
                  <Pencil size={10} />
                </button>
              )}
              <button
                onClick={() => handleRemoveTag(tag)}
                className="hover:text-error focus:outline-none"
                aria-label={t('detail.tags.deleteTag', { tag })}
              >
                <X size={12} />
              </button>
            </span>
          );
        })}

        {/* Add button or input */}
        {isAdding ? (
          <div className="flex items-center gap-1">
            <IconPickerCompact value={newTagIcon} onChange={setNewTagIcon} />
            <input
              ref={inputRef}
              type="text"
              value={inputValue}
              onChange={(e) => {
                setInputValue(e.target.value);
                setShowSuggestions(true);
              }}
              onFocus={() => setShowSuggestions(true)}
              onKeyDown={handleKeyDown}
              autoFocus
              placeholder={t('detail.tags.newTagPlaceholder')}
              className="px-2 py-0.5 text-xs bg-bg-secondary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary placeholder:text-text-tertiary min-w-[120px]"
            />
            {/* Validation button */}
            <button
              type="button"
              onClick={() => handleAddTag()}
              disabled={!inputValue.trim()}
              className="p-1 text-text-tertiary hover:text-accent disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              title={t('detail.tags.add')}
            >
              <Check size={14} />
            </button>

            {/* Suggestions dropdown */}
            <DropdownPortal
              anchorRef={inputRef}
              isOpen={shouldShowSuggestions}
              onClose={handleCloseSuggestions}
              className="max-h-48 overflow-y-auto min-w-[180px]"
            >
              {filteredSuggestions.length > 0 ? (
                filteredSuggestions.map((suggestion, index) => {
                  const isTagSet = tagSetNames.has(suggestion);
                  const suggestionIconName = tagIcons.get(suggestion);
                  const hasSuggestionIcon = suggestionIconName ? iconNameResolves(suggestionIconName) : false;
                  return (
                    <button
                      key={suggestion}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault(); // Prevent input blur
                        handleAddTag(suggestion);
                      }}
                      className={`w-full px-2 py-1.5 text-xs text-left hover:bg-bg-secondary flex items-center gap-2 ${
                        index === selectedSuggestionIndex ? 'bg-bg-secondary' : ''
                      }`}
                    >
                      {hasSuggestionIcon && suggestionIconName && (
                        <ResolvedIcon name={suggestionIconName} size={14} className="text-text-tertiary flex-shrink-0" />
                      )}
                      <span className="flex-1">{suggestion}</span>
                      {isTagSet && (
                        <Sparkles size={10} className="text-accent flex-shrink-0" />
                      )}
                    </button>
                  );
                })
              ) : inputValue.trim() ? (
                <div className="px-2 py-1.5 text-xs text-text-tertiary">
                  {t('detail.tags.pressEnterToCreate', { value: inputValue.trim() })}
                </div>
              ) : (
                <div className="px-2 py-1.5 text-xs text-text-tertiary">
                  {t('detail.tags.typeToFilter')}
                </div>
              )}
            </DropdownPortal>
          </div>
        ) : (
          <button
            onClick={() => setIsAdding(true)}
            title={t('detail.tags.add')}
            aria-label={t('detail.tags.add')}
            className="inline-flex items-center px-1.5 py-0.5 text-xs text-text-tertiary hover:text-text-secondary hover:bg-bg-tertiary rounded border border-dashed border-border-default"
          >
            <Plus size={12} />
          </button>
        )}
      </div>
    </div>
  );
}
