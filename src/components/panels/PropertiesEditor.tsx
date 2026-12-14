import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useVirtualizer } from '@tanstack/react-virtual';
import { X, Plus, ChevronDown, Check, ExternalLink, ArrowUpRight, Settings2, Copy } from 'lucide-react';
import type { Property, PropertyType, PropertyDefinition } from '../../types';
import { DropdownPortal } from '../common';
import { getLocalizedCountries, getCountryName, getCountryByCode, type LocalizedCountry } from '../../data/countries';
import { parseFlexibleDate, formatDateForCopy } from '../../utils';
import { urlsOf } from '../../utils/textColumnType';
import { dateFromInputKeys, dateInputKeys, parsePropertyDate, toLocalDateKey, toLocalTimeKey } from '../../utils/dates';
import { TimeZoneButton } from '../common/TimeZoneButton';
import { propertyRowKeys, removePropertyAt, updatePropertyAt, withGrading, type GradingPatch } from '../../utils/propertyRows';
import { GradingBadge } from './GradingBadge';

interface PropertiesEditorProps {
  properties: Property[];
  onChange: (properties: Property[]) => void;
  /** Suggested property definitions from the dossier */
  suggestions?: PropertyDefinition[];
  /** Callback when a new property is created */
  onNewProperty?: (propertyDef: PropertyDefinition) => void;
  /** Callback to update the choices of a choice-type property (dossier-level) */
  onUpdateChoices?: (key: string, choices: string[]) => void;
  /** Properties to display on canvas (global setting) */
  displayedProperties?: string[];
  /** Callback to toggle a property display on canvas */
  onToggleDisplayProperty?: (propertyKey: string) => void;
  /** Callback to extract a property as a new element */
  onExtractToElement?: (property: Property) => void;
  /** Shows a grading badge on each row (element and link properties only) */
  gradable?: boolean;
  /** Properties whose value is shown, not edited, and not extracted (a copy's DataLake origin); their grading stays */
  readOnlyKeys?: ReadonlySet<string>;
  /** Properties that cannot be removed */
  keptKeys?: ReadonlySet<string>;
}

const PROPERTY_TYPE_VALUES: PropertyType[] = ['text', 'number', 'date', 'datetime', 'boolean', 'choice', 'country', 'link'];


/** Format Date for date input (YYYY-MM-DD) using LOCAL timezone */
function formatDateForInput(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Date and time parts shown in the inputs, in the source zone (local time when
 * none). Imported text values are read by `parsePropertyDate` (UTC midnight
 * stays a local day).
 */
function dateInputParts(value: unknown, timeZone?: string): { date: string; time: string } {
  if (value instanceof Date) return dateInputKeys(value, timeZone);
  if (!value) return { date: '', time: '' };
  const str = String(value);
  if (str.includes('T')) {
    const d = parsePropertyDate(str);
    if (d) return dateInputKeys(d, timeZone);
  }
  return { date: str.split('T')[0], time: str.slice(11, 16) };
}

export function PropertiesEditor({
  properties,
  onChange,
  suggestions = [],
  onNewProperty,
  onUpdateChoices,
  displayedProperties = [],
  onToggleDisplayProperty,
  onExtractToElement,
  gradable = false,
  readOnlyKeys,
  keptKeys,
}: PropertiesEditorProps) {
  const { t, i18n } = useTranslation('panels');
  const [isAdding, setIsAdding] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [newValue, setNewValue] = useState<string | number | boolean | Date | null>('');
  const [newType, setNewType] = useState<PropertyType>('text');
  const [newChoices, setNewChoices] = useState(''); // Comma-separated choices for 'choice' type
  const [newTimeZone, setNewTimeZone] = useState<string | undefined>(undefined); // 'datetime' source zone
  // Mirror newValue in a ref so handleAddProperty reads the latest value even when
  // the user picks a date and clicks "Add" in the same React batch (the click handler
  // would otherwise capture the stale newValue from the previous render's closure).
  const newValueRef = useRef<string | number | boolean | Date | null>('');
  const setNewValueSync = useCallback((v: string | number | boolean | Date | null) => {
    newValueRef.current = v;
    setNewValue(v);
  }, []);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [showTypeDropdown, setShowTypeDropdown] = useState(false);
  const [selectedSuggestionIndex, setSelectedSuggestionIndex] = useState(-1);
  const keyInputRef = useRef<HTMLInputElement>(null);
  const typeButtonRef = useRef<HTMLButtonElement>(null);
  const scrollParentRef = useRef<HTMLDivElement>(null);

  // Virtualize property rows: elements can carry thousands of properties (e.g. imported CSV rows).
  // A key may come back several times (a merge keeps every value): one row key each
  const rowKeys = useMemo(() => propertyRowKeys(properties), [properties]);

  const rowVirtualizer = useVirtualizer({
    count: properties.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 40,
    overscan: 6,
    getItemKey: (index) => rowKeys[index],
  });

  // Precompute choices lookup to avoid O(n*m) suggestion scans inside the virtualized map
  const suggestionByKey = useMemo(() => {
    const map = new Map<string, PropertyDefinition>();
    for (const s of suggestions) map.set(s.key, s);
    return map;
  }, [suggestions]);

  const getTypeLabel = useCallback((type: PropertyType): string => {
    return t(`detail.properties.types.${type}`);
  }, [t]);

  // Filter suggestions based on input value and exclude already used keys
  const existingKeys = properties.map((p) => p.key);
  const filteredSuggestions = suggestions.filter(
    (s) =>
      !existingKeys.includes(s.key) &&
      s.key.toLowerCase().includes(newKey.toLowerCase())
  );

  const shouldShowSuggestions = showSuggestions && suggestions.length > 0;

  const resetForm = useCallback(() => {
    setNewKey('');
    newValueRef.current = '';
    setNewValue('');
    setNewType('text');
    setNewChoices('');
    setNewTimeZone(undefined);
    setIsAdding(false);
    setShowSuggestions(false);
    setShowTypeDropdown(false);
    setSelectedSuggestionIndex(-1);
  }, []);

  const handleAddProperty = useCallback((keyToAdd?: string, typeToUse?: PropertyType, choicesToUse?: string[]) => {
    const trimmedKey = (keyToAdd || newKey).trim();
    const finalType = typeToUse || newType;
    // Read from the ref to avoid stale-closure when the user picks a date and clicks
    // "Add" in the same React batch (the state update from onChange may not have
    // committed yet by the time this handler runs).
    const currentValue = newValueRef.current;

    if (trimmedKey) {
      // Convert value to appropriate type
      let finalValue: Property['value'] = null;
      if (finalType === 'boolean') {
        finalValue = currentValue === true || currentValue === 'true';
      } else if (finalType === 'number') {
        const num = typeof currentValue === 'number' ? currentValue : parseFloat(String(currentValue));
        finalValue = isNaN(num) ? null : num;
      } else if (finalType === 'date' || finalType === 'datetime') {
        if (currentValue instanceof Date) {
          finalValue = isNaN(currentValue.getTime()) ? null : currentValue;
        } else if (typeof currentValue === 'string' && currentValue) {
          finalValue = parsePropertyDate(currentValue);
        } else {
          finalValue = null;
        }
      } else {
        finalValue = currentValue !== '' ? String(currentValue) : null;
      }

      const timeZone = finalType === 'datetime' ? newTimeZone : undefined;
      onChange([...properties, { key: trimmedKey, value: finalValue, type: finalType, ...(timeZone ? { timeZone } : {}) }]);

      // Always notify parent to update association (will update type if different)
      if (onNewProperty) {
        // Parse choices from comma-separated string or use provided choices
        const choices = choicesToUse || (finalType === 'choice' && newChoices.trim()
          ? newChoices.split(',').map(c => c.trim()).filter(c => c.length > 0)
          : undefined);
        onNewProperty({ key: trimmedKey, type: finalType, ...(choices && { choices }) });
      }
      resetForm();
    }
  }, [newKey, newValue, newType, newChoices, newTimeZone, properties, onChange, onNewProperty, suggestions, resetForm]);

  // Changing the zone of the new value keeps the typed wall clock, as on existing rows
  const handleNewTimeZoneChange = useCallback((timeZone: string | undefined) => {
    const date = parsePropertyDate(newValueRef.current);
    if (date) {
      const keys = dateInputKeys(date, newTimeZone);
      setNewValueSync(dateFromInputKeys(keys.date, keys.time, timeZone));
    }
    setNewTimeZone(timeZone);
  }, [newTimeZone, setNewValueSync]);

  // Rows are addressed by position: several may share a key (after a merge),
  // and only the one edited or removed must change
  const handleRemoveProperty = useCallback(
    (index: number) => {
      onChange(removePropertyAt(properties, index));
    },
    [properties, onChange]
  );

  const handleUpdateProperty = useCallback(
    (index: number, value: Property['value'], type?: PropertyType) => {
      onChange(updatePropertyAt(properties, index, (prop) => ({ ...prop, value, type: type || prop.type })));
    },
    [properties, onChange]
  );

  const handleUpdateGrading = useCallback(
    (index: number, patch: GradingPatch) => {
      onChange(updatePropertyAt(properties, index, (prop) => withGrading(prop, patch)));
    },
    [properties, onChange]
  );

  // Changing the zone keeps the typed wall clock: "03:12" now means 03:12 in the new zone
  const handleUpdateTimeZone = useCallback(
    (index: number, timeZone: string | undefined) => {
      onChange(
        properties.map((prop, i) => {
          if (i !== index) return prop;
          const { timeZone: previous, ...rest } = prop;
          const date = parsePropertyDate(prop.value);
          const keys = date ? dateInputKeys(date, previous) : null;
          return {
            ...rest,
            value: keys ? dateFromInputKeys(keys.date, keys.time, timeZone) : prop.value,
            ...(timeZone ? { timeZone } : {}),
          };
        })
      );
    },
    [properties, onChange]
  );

  const handleSelectSuggestion = useCallback((suggestion: PropertyDefinition) => {
    setNewKey(suggestion.key);
    setNewType(suggestion.type);
    // Also set choices if the suggestion has them
    if (suggestion.choices && suggestion.choices.length > 0) {
      setNewChoices(suggestion.choices.join(', '));
    } else {
      setNewChoices('');
    }
    setShowSuggestions(false);
    setSelectedSuggestionIndex(-1);
  }, []);

  // Key handler for the name field - Enter focuses type selector instead of adding
  const handleNameKeyPress = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (selectedSuggestionIndex >= 0 && filteredSuggestions[selectedSuggestionIndex]) {
          handleSelectSuggestion(filteredSuggestions[selectedSuggestionIndex]);
        } else if (newKey.trim()) {
          // Focus type button instead of adding immediately
          typeButtonRef.current?.focus();
          setShowTypeDropdown(true);
        }
      } else if (e.key === 'Escape') {
        resetForm();
      } else if (e.key === 'ArrowDown' && showSuggestions) {
        e.preventDefault();
        setSelectedSuggestionIndex((prev) =>
          prev < filteredSuggestions.length - 1 ? prev + 1 : prev
        );
      } else if (e.key === 'ArrowUp' && showSuggestions) {
        e.preventDefault();
        setSelectedSuggestionIndex((prev) => (prev > 0 ? prev - 1 : -1));
      }
    },
    [handleSelectSuggestion, filteredSuggestions, selectedSuggestionIndex, showSuggestions, newKey, resetForm]
  );

  // Key handler for the value field - Enter adds the property
  const handleValueKeyPress = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (newKey.trim()) {
          handleAddProperty();
        }
      } else if (e.key === 'Escape') {
        resetForm();
      }
    },
    [handleAddProperty, newKey, resetForm]
  );

  const handleCloseSuggestions = useCallback(() => {
    setShowSuggestions(false);
  }, []);

  const handleCloseTypeDropdown = useCallback(() => {
    setShowTypeDropdown(false);
  }, []);

  // Reset selection when suggestions change
  useEffect(() => {
    setSelectedSuggestionIndex(-1);
  }, [newKey]);

  return (
    <div className="space-y-2">
      {/* Add new property - always at top */}
      {isAdding ? (
        <div className="space-y-2 p-2 bg-bg-secondary rounded border border-border-default">
          {/* Property key input */}
          <div className="space-y-1">
            <label className="text-[10px] font-medium text-text-tertiary uppercase">{t('detail.labels.name')}</label>
            <input
              ref={keyInputRef}
              type="text"
              value={newKey}
              onChange={(e) => {
                setNewKey(e.target.value);
                setShowSuggestions(true);
              }}
              onFocus={() => setShowSuggestions(true)}
              onKeyDown={handleNameKeyPress}
              autoFocus
              placeholder={t('detail.properties.namePlaceholder')}
              className="w-full px-2 py-1.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary placeholder:text-text-tertiary"
            />

            {/* Suggestions dropdown */}
            <DropdownPortal
              anchorRef={keyInputRef}
              isOpen={shouldShowSuggestions}
              onClose={handleCloseSuggestions}
              className="max-h-48 overflow-y-auto"
            >
              {filteredSuggestions.length > 0 ? (
                filteredSuggestions.map((suggestion, index) => (
                  <button
                    key={suggestion.key}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSelectSuggestion(suggestion);
                    }}
                    className={`w-full px-2 py-1.5 text-xs text-left hover:bg-bg-secondary flex items-center justify-between ${
                      index === selectedSuggestionIndex ? 'bg-bg-secondary' : ''
                    }`}
                  >
                    <span>{suggestion.key}</span>
                    <span className="text-text-tertiary text-[10px]">
                      {getTypeLabel(suggestion.type)}
                    </span>
                  </button>
                ))
              ) : (
                <div className="px-2 py-1.5 text-xs text-text-tertiary">
                  {t('detail.properties.noMatch')}
                </div>
              )}
            </DropdownPortal>
          </div>

          {/* Type selector */}
          <div className="space-y-1">
            <label className="text-[10px] font-medium text-text-tertiary uppercase">{t('detail.properties.typePlaceholder')}</label>
            <button
              ref={typeButtonRef}
              type="button"
              onClick={() => setShowTypeDropdown(!showTypeDropdown)}
              className="w-full px-2 py-1.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary flex items-center justify-between hover:bg-bg-secondary transition-colors"
            >
              <span>{getTypeLabel(newType)}</span>
              <ChevronDown size={12} className={`text-text-tertiary transition-transform ${showTypeDropdown ? 'rotate-180' : ''}`} />
            </button>

            <DropdownPortal
              anchorRef={typeButtonRef}
              isOpen={showTypeDropdown}
              onClose={handleCloseTypeDropdown}
              className="min-w-[150px]"
            >
              {PROPERTY_TYPE_VALUES.map((typeValue) => (
                <button
                  key={typeValue}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setNewType(typeValue);
                    setShowTypeDropdown(false);
                  }}
                  className={`w-full px-2 py-1.5 text-xs text-left hover:bg-bg-secondary flex items-center justify-between ${
                    newType === typeValue ? 'bg-bg-secondary' : ''
                  }`}
                >
                  <span>{getTypeLabel(typeValue)}</span>
                  {newType === typeValue && <Check size={12} className="text-accent" />}
                </button>
              ))}
            </DropdownPortal>
          </div>

          {/* Options input for 'choice' type */}
          {newType === 'choice' && (
            <div className="space-y-1">
              <label className="text-[10px] font-medium text-text-tertiary uppercase">{t('detail.properties.optionsPlaceholder')}</label>
              <input
                type="text"
                value={newChoices}
                onChange={(e) => setNewChoices(e.target.value)}
                placeholder={t('detail.properties.optionsPlaceholder')}
                className="w-full px-2 py-1.5 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary placeholder:text-text-tertiary"
              />
            </div>
          )}

          {/* Value input based on type */}
          <div className="space-y-1">
            <label className="text-[10px] font-medium text-text-tertiary uppercase">{t('detail.properties.valuePlaceholder')}</label>
            <PropertyValueInput
              type={newType}
              value={newValue}
              onChange={setNewValueSync}
              onKeyDown={handleValueKeyPress}
              placeholder={t('detail.properties.valuePlaceholder')}
              timeZone={newTimeZone}
              onTimeZoneChange={handleNewTimeZoneChange}
              t={t}
              locale={i18n.language}
            />
          </div>

          {/* Action buttons */}
          <div className="flex gap-2">
            <button
              onClick={() => handleAddProperty()}
              disabled={!newKey.trim()}
              className="flex-1 px-2 py-1 text-xs font-medium bg-accent text-white rounded hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t('detail.properties.add')}
            </button>
            <button
              onClick={resetForm}
              className="flex-1 px-2 py-1 text-xs font-medium bg-bg-tertiary text-text-secondary rounded hover:bg-border-default"
            >
              {t('detail.properties.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <button
          onClick={() => setIsAdding(true)}
          data-tutorial="add-property"
          className="flex items-center gap-1 px-2 py-1 text-xs text-text-tertiary hover:text-text-secondary hover:bg-bg-tertiary rounded border border-dashed border-border-default w-full justify-center"
        >
          <Plus size={12} />
          {t('detail.properties.addProperty')}
        </button>
      )}

      {/* Properties list - virtualized when many */}
      {properties.length > 0 && (
        <div ref={scrollParentRef} className="max-h-[400px] overflow-y-auto">
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              position: 'relative',
              width: '100%',
            }}
          >
            {rowVirtualizer.getVirtualItems().map((virtualRow) => {
              const prop = properties[virtualRow.index];
              const choices = suggestionByKey.get(prop.key)?.choices;
              return (
                <div
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  ref={rowVirtualizer.measureElement}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${virtualRow.start}px)`,
                    paddingBottom: 8,
                  }}
                >
                  <PropertyRow
                    property={prop}
                    onUpdate={(value) => handleUpdateProperty(virtualRow.index, value, prop.type)}
                    onUpdateTimeZone={(timeZone) => handleUpdateTimeZone(virtualRow.index, timeZone)}
                    onRemove={keptKeys?.has(prop.key) ? undefined : () => handleRemoveProperty(virtualRow.index)}
                    onUpdateGrading={gradable ? (patch) => handleUpdateGrading(virtualRow.index, patch) : undefined}
                    onExtract={onExtractToElement && !readOnlyKeys?.has(prop.key) ? () => onExtractToElement(prop) : undefined}
                    readOnly={readOnlyKeys?.has(prop.key) ?? false}
                    isDisplayed={displayedProperties.includes(prop.key)}
                    onToggleDisplay={onToggleDisplayProperty ? () => onToggleDisplayProperty(prop.key) : undefined}
                    choices={choices}
                    onUpdateChoices={onUpdateChoices ? (c) => onUpdateChoices(prop.key, c) : undefined}
                    t={t}
                    locale={i18n.language}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}

      {properties.length === 0 && !isAdding && (
        <p className="text-xs text-text-tertiary">{t('detail.properties.noProperties')}</p>
      )}
    </div>
  );
}

interface PropertyRowProps {
  property: Property;
  onUpdate: (value: Property['value']) => void;
  onUpdateTimeZone?: (timeZone: string | undefined) => void;
  /** Absent: the property cannot be removed */
  onRemove?: () => void;
  onUpdateGrading?: (patch: GradingPatch) => void;
  onExtract?: () => void;
  /** Its value shown, not edited */
  readOnly?: boolean;
  isDisplayed?: boolean;
  onToggleDisplay?: () => void;
  choices?: string[];
  onUpdateChoices?: (choices: string[]) => void;
  t: (key: string, options?: Record<string, unknown>) => string;
  locale: string;
}

function PropertyRow({ property, onUpdate, onUpdateTimeZone, onRemove, onUpdateGrading, onExtract, readOnly = false, isDisplayed, onToggleDisplay, choices, onUpdateChoices, t, locale }: PropertyRowProps) {
  const type = property.type || 'text';
  const [editingChoices, setEditingChoices] = useState(false);
  const [choicesInput, setChoicesInput] = useState('');

  const handleOpenChoicesEditor = useCallback(() => {
    setChoicesInput((choices ?? []).join(', '));
    setEditingChoices(true);
  }, [choices]);

  const handleSaveChoices = useCallback(() => {
    const newChoices = choicesInput.split(',').map(c => c.trim()).filter(Boolean);
    onUpdateChoices?.(newChoices);
    setEditingChoices(false);
  }, [choicesInput, onUpdateChoices]);

  return (
    <div className="flex items-start gap-2">
      {/* Display toggle checkbox */}
      {onToggleDisplay && (
        <button
          onClick={onToggleDisplay}
          className={`mt-0.5 w-4 h-4 flex items-center justify-center border rounded transition-colors ${
            isDisplayed
              ? 'bg-accent border-accent text-white'
              : 'border-border-default hover:border-accent text-transparent'
          }`}
          title={isDisplayed ? t('detail.properties.hideOnCanvas') : t('detail.properties.showOnCanvas')}
        >
          {isDisplayed && <Check size={10} />}
        </button>
      )}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-medium text-text-secondary truncate">
            {property.key}
          </span>
          <span className="text-[10px] text-text-tertiary bg-bg-tertiary px-1 py-0.5 rounded">
            {t(`detail.properties.types.${type}`)}
          </span>
          {/* On the name line, so the value field keeps its width */}
          {onUpdateGrading && (
            <GradingBadge
              confidence={property.confidence}
              evaluation={property.evaluation}
              onChange={onUpdateGrading}
              label={property.key}
            />
          )}
        </div>
        {editingChoices ? (
          <div className="flex items-center gap-1 mt-1">
            <input
              type="text"
              value={choicesInput}
              onChange={e => setChoicesInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleSaveChoices(); if (e.key === 'Escape') setEditingChoices(false); }}
              className="flex-1 text-xs border border-accent rounded px-1.5 py-0.5 bg-bg-primary focus:outline-none"
              placeholder={t('detail.properties.optionsPlaceholder')}
              autoFocus
            />
            <button onClick={handleSaveChoices} className="p-0.5 text-accent hover:text-accent/80"><Check size={12} /></button>
            <button onClick={() => setEditingChoices(false)} className="p-0.5 text-text-tertiary hover:text-text-secondary"><X size={12} /></button>
          </div>
        ) : readOnly ? (
          <p className="w-full px-2 py-1 text-xs text-text-primary break-all" data-testid="property-read-only">
            {String(property.value ?? '')}
          </p>
        ) : (
          <PropertyValueInput
            type={type}
            value={property.value}
            onChange={onUpdate}
            timeZone={property.timeZone}
            onTimeZoneChange={onUpdateTimeZone}
            placeholder={t('detail.properties.valuePlaceholder')}
            choices={choices}
            compact
            t={t}
            locale={locale}
          />
        )}
      </div>
      {type === 'choice' && onUpdateChoices && !editingChoices && !readOnly && (
        <button
          onClick={handleOpenChoicesEditor}
          className="p-1 text-text-tertiary hover:text-text-secondary focus:outline-none"
          title={t('detail.properties.editChoices')}
        >
          <Settings2 size={14} />
        </button>
      )}
      {onExtract && (
        <button
          onClick={onExtract}
          className="p-1 text-text-tertiary hover:text-accent focus:outline-none"
          title={t('detail.properties.extractToElement')}
        >
          <ArrowUpRight size={14} />
        </button>
      )}
      {onRemove && (
        <button
          onClick={onRemove}
          className="p-1 text-text-tertiary hover:text-error focus:outline-none"
          aria-label={t('detail.properties.deleteProperty', { key: property.key })}
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}

// Property value input component based on type
// Uses local state for text inputs, syncs on blur for performance
interface PropertyValueInputProps {
  type: PropertyType;
  value: Property['value'];
  onChange: (value: Property['value']) => void;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  placeholder?: string;
  choices?: string[];
  compact?: boolean;
  /** `datetime`: zone the hour is typed in (system zone when unset) */
  timeZone?: string;
  /** `datetime`: shows the zone picker when set */
  onTimeZoneChange?: (timeZone: string | undefined) => void;
  t: (key: string, options?: Record<string, unknown>) => string;
  locale: string;
}

function PropertyValueInput({
  type,
  value,
  onChange,
  onKeyDown,
  placeholder,
  choices,
  compact = false,
  timeZone,
  onTimeZoneChange,
  t,
  locale,
}: PropertyValueInputProps) {
  // Local state for text-based inputs (syncs on blur)
  const [localText, setLocalText] = useState(String(value ?? ''));
  const [localNumber, setLocalNumber] = useState(value !== null && value !== undefined ? String(value) : '');
  const [localDate, setLocalDate] = useState(() => dateInputParts(value).date);
  const [localDateTimeDate, setLocalDateTimeDate] = useState(() => dateInputParts(value, timeZone).date);
  const [localDateTimeTime, setLocalDateTimeTime] = useState(() => dateInputParts(value, timeZone).time);

  // Sync local state when prop value changes externally (undo/redo, collab).
  // Keyed on the value, not its reference: a date or a list is a new object
  // each time the element is read back, which would reset the field being typed.
  const valueKey = value instanceof Date
    ? `date:${value.getTime()}`
    : value !== null && typeof value === 'object' ? JSON.stringify(value) : value;
  useEffect(() => {
    setLocalText(String(value ?? ''));
    setLocalNumber(value !== null && value !== undefined ? String(value) : '');
    setLocalDate(dateInputParts(value).date);
    const zoned = dateInputParts(value, timeZone);
    setLocalDateTimeDate(zoned.date);
    setLocalDateTimeTime(zoned.time);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- valueKey stands for value
  }, [valueKey, timeZone]);

  const baseInputClass = compact
    ? 'w-full px-2 py-1 text-xs bg-bg-secondary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary'
    : 'w-full px-2 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary placeholder:text-text-tertiary';

  switch (type) {
    case 'boolean':
      return (
        <div className="flex items-center gap-2 py-1">
          <button
            type="button"
            onClick={() => onChange(!value)}
            className={`relative w-8 h-4 rounded-full transition-colors ${
              value ? 'bg-accent' : 'bg-bg-tertiary'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-white transition-transform ${
                value ? 'translate-x-4' : ''
              }`}
            />
          </button>
          <span className="text-xs text-text-secondary">
            {value ? t('detail.properties.booleanYes') : t('detail.properties.booleanNo')}
          </span>
        </div>
      );

    case 'number':
      return (
        <input
          type="number"
          value={localNumber}
          onChange={(e) => setLocalNumber(e.target.value)}
          onBlur={() => {
            const num = parseFloat(localNumber);
            const newVal = isNaN(num) ? null : num;
            if (newVal !== value) {
              onChange(newVal);
            }
          }}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          className={baseInputClass}
        />
      );

    case 'date':
      return (
        <div className="flex items-center gap-1">
          <input
            type="date"
            value={localDate}
            onChange={(e) => {
              const next = e.target.value;
              setLocalDate(next);
              // Propagate immediately so the value isn't lost when the user clicks
              // a button (e.g. "Add") before onBlur has flushed.
              if (!next) {
                if (value !== null) onChange(null);
              } else if (/^\d{4}-\d{2}-\d{2}$/.test(next)) {
                const parsed = new Date(next + 'T12:00:00');
                if (!isNaN(parsed.getTime())) onChange(parsed);
              }
            }}
            onPaste={(e) => {
              const parsed = parseFlexibleDate(e.clipboardData.getData('text'));
              if (parsed) {
                e.preventDefault();
                setLocalDate(formatDateForInput(parsed));
                onChange(parsed);
              }
            }}
            onKeyDown={onKeyDown}
            className={baseInputClass}
          />
          {value instanceof Date && (
            <button
              type="button"
              onClick={() => navigator.clipboard.writeText(formatDateForCopy(value)).catch(() => {})}
              className="p-1 shrink-0 text-text-tertiary hover:text-text-secondary hover:bg-bg-tertiary rounded"
              title={t('detail.copyDate')}
            >
              <Copy size={12} />
            </button>
          )}
        </div>
      );

    case 'datetime':
      return (
        <div className="flex gap-1">
          <input
            type="date"
            value={localDateTimeDate}
            onChange={(e) => {
              setLocalDateTimeDate(e.target.value);
              if (!e.target.value) {
                if (value !== null) onChange(null);
              } else {
                const parsed = dateFromInputKeys(e.target.value, localDateTimeTime || '00:00', timeZone);
                if (!isNaN(parsed.getTime())) onChange(parsed);
              }
            }}
            onPaste={(e) => {
              // A pasted "12/03/2024 03:12" is a wall clock: read it in the source zone
              const pasted = parseFlexibleDate(e.clipboardData.getData('text'));
              if (pasted) {
                e.preventDefault();
                setLocalDateTimeDate(toLocalDateKey(pasted));
                setLocalDateTimeTime(toLocalTimeKey(pasted));
                onChange(dateFromInputKeys(toLocalDateKey(pasted), toLocalTimeKey(pasted), timeZone));
              }
            }}
            onKeyDown={onKeyDown}
            className={baseInputClass}
          />
          <input
            type="time"
            value={localDateTimeTime}
            onChange={(e) => {
              setLocalDateTimeTime(e.target.value);
              if (localDateTimeDate) {
                const parsed = dateFromInputKeys(localDateTimeDate, e.target.value || '00:00', timeZone);
                if (!isNaN(parsed.getTime())) onChange(parsed);
              }
            }}
            onKeyDown={onKeyDown}
            className={`w-20 ${baseInputClass}`}
          />
          {onTimeZoneChange && <TimeZoneButton value={timeZone} onChange={onTimeZoneChange} />}
          {value instanceof Date && (
            <button
              type="button"
              onClick={() => navigator.clipboard.writeText(formatDateForCopy(value, true)).catch(() => {})}
              className="p-1 shrink-0 text-text-tertiary hover:text-text-secondary hover:bg-bg-tertiary rounded"
              title={t('detail.copyDate')}
            >
              <Copy size={12} />
            </button>
          )}
        </div>
      );

    case 'choice':
      return (
        <ChoicePicker
          value={String(value ?? '')}
          choices={choices || []}
          onChange={onChange}
          compact={compact}
          t={t}
        />
      );

    case 'country':
      return (
        <CountryPicker
          value={String(value ?? '')}
          onChange={onChange}
          compact={compact}
          t={t}
          locale={locale}
        />
      );

    case 'link': {
      // Several URLs are stored one per line, one row each
      const stored = String(value ?? '').trim();
      return (
        <LinkListInput
          lines={stored ? stored.split('\n') : ['']}
          onChange={onChange}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          inputClass={baseInputClass}
          t={t}
        />
      );
    }

    default:
      return (
        <input
          type="text"
          value={localText}
          onChange={(e) => setLocalText(e.target.value)}
          onBlur={() => {
            const newVal = localText || null;
            if (newVal !== value) {
              onChange(newVal);
            }
          }}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          className={baseInputClass}
        />
      );
  }
}

/** URL opened from a link property: `www.` gets its scheme. */
function openableUrl(text: string): string | null {
  const s = text.trim();
  if (s.startsWith('http://') || s.startsWith('https://')) return s;
  return s.startsWith('www.') ? `https://${s}` : null;
}

interface LinkRowProps {
  text: string;
  onText: (text: string) => void;
  onBlur: () => void;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  onRemove?: () => void;
  onAdd?: () => void;
  inputRef?: (el: HTMLInputElement | null) => void;
  placeholder?: string;
  inputClass: string;
  t: (key: string, options?: Record<string, unknown>) => string;
}

const ROW_ICON = 'p-0.5 text-text-tertiary hover:text-accent transition-colors';
const ROW_ICON_HOVER = `${ROW_ICON} opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100`;

/** One URL: its field, the buttons removing it or adding a row, then the one opening it (always rightmost) */
function LinkRow({ text, onText, onBlur, onKeyDown, onRemove, onAdd, inputRef, placeholder, inputClass, t }: LinkRowProps) {
  const openUrl = openableUrl(text);
  const icons = (openUrl ? 1 : 0) + (onRemove ? 1 : 0) + (onAdd ? 1 : 0);
  const padding = ['', 'pr-7', 'pr-12', 'pr-16'][icons];
  return (
    <div className="group relative flex items-center gap-1">
      <input
        ref={inputRef}
        type="url"
        value={text}
        onChange={(e) => onText(e.target.value)}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        placeholder={placeholder || 'https://...'}
        className={`${inputClass} ${padding}`}
      />
      {icons > 0 && (
        <div className="absolute right-1.5 flex items-center gap-0.5">
          {onRemove && (
            <button type="button" onClick={onRemove} className={ROW_ICON_HOVER} title={t('detail.labels.removeUrl')} aria-label={t('detail.labels.removeUrl')}>
              <X size={12} />
            </button>
          )}
          {onAdd && (
            <button type="button" onClick={onAdd} className={ROW_ICON_HOVER} title={t('detail.labels.addUrl')} aria-label={t('detail.labels.addUrl')}>
              <Plus size={12} />
            </button>
          )}
          {openUrl && (
            <button
              type="button"
              onClick={() => window.open(openUrl, '_blank', 'noopener,noreferrer')}
              className={ROW_ICON}
              title={t('detail.labels.openInNewTab')}
            >
              <ExternalLink size={12} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface LinkListInputProps {
  lines: string[];
  onChange: (value: Property['value']) => void;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  placeholder?: string;
  inputClass: string;
  t: (key: string, options?: Record<string, unknown>) => string;
}

/**
 * Link property: one row per URL, rows added and removed by hand. Several
 * URLs typed in one row ("a, b") become rows; an emptied row is dropped; a
 * row that is no URL stays a row (nothing is merged or lost).
 */
function LinkListInput({ lines, onChange, onKeyDown, placeholder, inputClass, t }: LinkListInputProps) {
  const stored = lines.join('\n').trim();
  const [rows, setRows] = useState(lines);
  // Resynced when the value changes elsewhere (undo, collaboration); the
  // inputs stay mounted, so the focus survives a commit
  const [synced, setSynced] = useState(stored);
  if (synced !== stored) {
    setSynced(stored);
    setRows(lines);
  }
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  // A row just added takes the focus once rendered
  const focusRow = useRef<number | null>(null);
  useEffect(() => {
    if (focusRow.current === null) return;
    inputs.current[focusRow.current]?.focus();
    focusRow.current = null;
  });

  const commit = (next: string[]) => {
    const value = next.flatMap((r) => urlsOf(r) ?? (r.trim() ? [r.trim()] : [])).join('\n');
    if (value !== stored) onChange(value || null);
  };
  const remove = (i: number) => {
    const next = rows.filter((_, j) => j !== i);
    setRows(next.length > 0 ? next : ['']);
    commit(next);
  };
  const add = () => {
    focusRow.current = rows.length;
    setRows([...rows, '']);
  };
  return (
    <div className="flex flex-col gap-0.5">
      {rows.map((row, i) => (
        <LinkRow
          key={i}
          text={row}
          onText={(text) => setRows((r) => r.map((x, j) => (j === i ? text : x)))}
          onBlur={() => commit(rows)}
          onKeyDown={onKeyDown}
          onRemove={rows.length > 1 ? () => remove(i) : undefined}
          onAdd={i === rows.length - 1 && row.trim() ? add : undefined}
          inputRef={(el) => { inputs.current[i] = el; }}
          placeholder={i === 0 ? placeholder : undefined}
          inputClass={inputClass}
          t={t}
        />
      ))}
    </div>
  );
}

interface CountryPickerProps {
  value: string;
  onChange: (value: string | null) => void;
  compact?: boolean;
  t: (key: string, options?: Record<string, unknown>) => string;
  locale: string;
}

function CountryPicker({ value, onChange, compact = false, t, locale }: CountryPickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const buttonRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Get countries with localized names (already sorted alphabetically)
  const localizedCountries = getLocalizedCountries(locale);

  const selectedCountry = value ? getCountryByCode(value) : null;
  const selectedCountryName = value ? getCountryName(value, locale) : null;

  const filteredCountries = search
    ? localizedCountries.filter(
        (c) =>
          c.name.toLowerCase().includes(search.toLowerCase()) ||
          c.code.toLowerCase().includes(search.toLowerCase())
      )
    : localizedCountries;

  const handleSelect = useCallback(
    (country: LocalizedCountry) => {
      onChange(country.code);
      setIsOpen(false);
      setSearch('');
    },
    [onChange]
  );

  const handleClear = useCallback(() => {
    onChange(null);
    setIsOpen(false);
    setSearch('');
  }, [onChange]);

  const handleClose = useCallback(() => {
    setIsOpen(false);
    setSearch('');
  }, []);

  useEffect(() => {
    if (isOpen && inputRef.current) {
      inputRef.current.focus();
    }
  }, [isOpen]);

  const baseClass = compact
    ? 'w-full px-2 py-1 text-xs bg-bg-secondary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary'
    : 'w-full px-2 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary';

  return (
    <div>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className={`${baseClass} flex items-center justify-between text-left`}
      >
        {selectedCountry && selectedCountryName ? (
          <span className="flex items-center gap-1.5">
            <span>{selectedCountry.flag}</span>
            <span>{selectedCountryName}</span>
            <span className="text-text-tertiary">({selectedCountry.code})</span>
          </span>
        ) : (
          <span className="text-text-tertiary">{t('detail.properties.selectCountry')}</span>
        )}
        <ChevronDown size={12} className={`transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      <DropdownPortal
        anchorRef={buttonRef}
        isOpen={isOpen}
        onClose={handleClose}
        className="min-w-[200px] max-h-64"
      >
        <div className="p-1 border-b border-border-default">
          <input
            ref={inputRef}
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('detail.properties.search')}
            className="w-full px-2 py-1 text-xs bg-bg-secondary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary placeholder:text-text-tertiary"
          />
        </div>
        <div className="overflow-y-auto max-h-48">
          {value && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                handleClear();
              }}
              className="w-full px-2 py-1.5 text-xs text-left hover:bg-bg-secondary text-text-tertiary italic"
            >
              {t('detail.properties.clearSelection')}
            </button>
          )}
          {filteredCountries.map((country) => (
            <button
              key={country.code}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                handleSelect(country);
              }}
              className={`w-full px-2 py-1.5 text-xs text-left hover:bg-bg-secondary flex items-center gap-2 ${
                value === country.code ? 'bg-bg-secondary' : ''
              }`}
            >
              <span>{country.flag}</span>
              <span className="flex-1">{country.name}</span>
              <span className="text-text-tertiary">{country.code}</span>
              {value === country.code && <Check size={12} className="text-accent" />}
            </button>
          ))}
          {filteredCountries.length === 0 && (
            <div className="px-2 py-1.5 text-xs text-text-tertiary">
              {t('detail.properties.noCountryFound')}
            </div>
          )}
        </div>
      </DropdownPortal>
    </div>
  );
}

// Choice picker component for choice type properties (with free text input)
interface ChoicePickerProps {
  value: string;
  choices: string[];
  onChange: (value: string | null) => void;
  compact?: boolean;
  t: (key: string, options?: Record<string, unknown>) => string;
}

function ChoicePicker({ value, choices, onChange, compact = false, t }: ChoicePickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [inputValue, setInputValue] = useState(value || '');
  const inputRef = useRef<HTMLInputElement>(null);

  // Sync input value with prop value when it changes externally
  useEffect(() => {
    setInputValue(value || '');
  }, [value]);

  const handleSelect = useCallback(
    (choice: string) => {
      onChange(choice);
      setInputValue(choice);
      setIsOpen(false);
    },
    [onChange]
  );

  const handleClear = useCallback(() => {
    onChange(null);
    setInputValue('');
    setIsOpen(false);
  }, [onChange]);

  const handleClose = useCallback(() => {
    setIsOpen(false);
  }, []);

  const handleInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = e.target.value;
    setInputValue(newValue);
    setIsOpen(true);
  }, []);

  const handleInputBlur = useCallback(() => {
    // Save free text on blur
    const trimmed = inputValue.trim();
    if (trimmed !== value) {
      onChange(trimmed || null);
    }
  }, [inputValue, value, onChange]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const trimmed = inputValue.trim();
      if (trimmed) {
        onChange(trimmed);
        setIsOpen(false);
      }
    } else if (e.key === 'Escape') {
      setIsOpen(false);
    }
  }, [inputValue, onChange]);

  const baseClass = compact
    ? 'w-full px-2 py-1 text-xs bg-bg-secondary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary'
    : 'w-full px-2 py-1 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary';

  const filteredChoices = choices.filter(choice =>
    choice.toLowerCase().includes(inputValue.toLowerCase())
  );

  const isExactMatch = choices.some(c => c.toLowerCase() === inputValue.toLowerCase());
  const showAddOption = inputValue.trim() && !isExactMatch && filteredChoices.length === 0;

  return (
    <div>
      <input
        ref={inputRef}
        type="text"
        value={inputValue}
        onChange={handleInputChange}
        onFocus={() => setIsOpen(true)}
        onBlur={handleInputBlur}
        onKeyDown={handleKeyDown}
        placeholder={choices.length > 0 ? t('detail.properties.selectOption') : t('detail.properties.valuePlaceholder')}
        className={baseClass}
      />

      <DropdownPortal
        anchorRef={inputRef}
        isOpen={isOpen && (filteredChoices.length > 0 || showAddOption || Boolean(value && !inputValue))}
        onClose={handleClose}
        className="min-w-[150px] max-h-48"
      >
        <div className="overflow-y-auto max-h-44">
          {value && !inputValue && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                handleClear();
              }}
              className="w-full px-2 py-1.5 text-xs text-left hover:bg-bg-secondary text-text-tertiary italic"
            >
              {t('detail.properties.clearSelection')}
            </button>
          )}
          {filteredChoices.map((choice) => (
            <button
              key={choice}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                handleSelect(choice);
              }}
              className={`w-full px-2 py-1.5 text-xs text-left hover:bg-bg-secondary flex items-center justify-between ${
                value === choice ? 'bg-bg-secondary' : ''
              }`}
            >
              <span>{choice}</span>
              {value === choice && <Check size={12} className="text-accent" />}
            </button>
          ))}
          {showAddOption && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                handleSelect(inputValue.trim());
              }}
              className="w-full px-2 py-1.5 text-xs text-left hover:bg-bg-secondary text-accent"
            >
              {t('detail.tags.pressEnterToCreate', { value: inputValue.trim() })}
            </button>
          )}
        </div>
      </DropdownPortal>
    </div>
  );
}
