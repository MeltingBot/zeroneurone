import { useState, useCallback, useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Eye, EyeOff, Plus, Trash2, Check, LayoutGrid, Tag, Percent, Hash, Search, Settings2, Link2,
  Grid2X2, Type, Layers, Spline, Minus, Hand, Sparkles, CornerDownRight, Scaling, CalendarRange, Paperclip,
  ImageOff, List, MoveRight, WrapText, Users, Pencil, Globe, Building, Flame, MapPin, Map as MapIcon, Shapes,
} from 'lucide-react';
import { LabelWrapWidth } from './LabelWrapWidth';
import { openLegendEditor } from './legendEditor';
import { LABEL_WRAP_DEFAULT } from '../../utils/wrapLabel';
import type { DossierOptions } from '../../types';
import { useDossierStore, useViewStore, useHistoryStore, useUIStore, useTabStore } from '../../stores';
import { useDossierMass } from '../../hooks/useDossierMass';
import { lakeKey } from '../../utils/dataLakeTarget';
import { BASE_LAYERS, OFM_VARIANTS } from '../map/mapStyles';
import { useShallow } from 'zustand/react/shallow';
import type { View } from '../../types';

/** Icons drawn as Lucide draws (24 grid, 2 px stroke): none of these exist in Lucide. */
function DrawnIcon({ size, children }: { size: number; children: ReactNode }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** A line jumping over another one. */
function LineJumpIcon({ size }: { size: number }) {
  return (
    <DrawnIcon size={size}>
      <path d="M12 4v17" />
      <path d="M2 16h5a5 5 0 0 1 10 0h5" />
    </DrawnIcon>
  );
}

/** Two elements (the bars) joined by a line per link, by one line, or by one line each way. */
function MultiplicityIcon({ mode, size }: { mode: 'multiple' | 'single' | 'directed'; size: number }) {
  return (
    <DrawnIcon size={size}>
      <path d="M3 5v14" />
      <path d="M21 5v14" />
      {mode === 'multiple' && <path d="M7 8h10M7 12h10M7 16h10" />}
      {mode === 'single' && <path d="M7 12h10" />}
      {mode === 'directed' && <path d="M7 9h10l-3-3M17 15H7l3 3" />}
    </DrawnIcon>
  );
}

/** A setting turned on or off, its name beside the switch */
function SwitchRow({ icon, label, checked, onChange, shared, action }: {
  icon: ReactNode; label: string; checked: boolean; onChange: (checked: boolean) => void;
  /** Set for a dossier option: shared with the collaborators (tooltip of its marker) */
  shared?: string;
  /** A button before the switch (e.g. edit what it shows) */
  action?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-2 text-xs text-text-secondary">
        {icon}
        <span>{label}</span>
        {shared && <SharedMark hint={shared} />}
      </div>
      <div className="flex items-center gap-2">
      {action}
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative w-8 h-4 rounded-full transition-colors ${checked ? 'bg-accent' : 'bg-bg-tertiary'}`}
      >
        <span className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-white transition-transform ${checked ? 'translate-x-4' : ''}`} />
      </button>
      </div>
    </div>
  );
}

/** Marks a dossier option, shared with the collaborators, among the settings of this device */
function SharedMark({ hint }: { hint: string }) {
  return (
    <span title={hint} aria-label={hint} className="text-text-tertiary inline-flex">
      <Users size={10} />
    </span>
  );
}

/** A small titled group of option buttons. */
function OptionGroup({ label, children, shared }: { label: string; children: ReactNode; shared?: string }) {
  return (
    <div className="space-y-1.5">
      <span className="text-[10px] text-text-tertiary flex items-center gap-1">{label}{shared && <SharedMark hint={shared} />}</span>
      <div className="flex gap-1">{children}</div>
    </div>
  );
}

/** An icon option: its name in the tooltip, accent when chosen. */
function OptionButton({ active, title, onClick, children }: {
  active: boolean; title: string; onClick: () => void; children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      aria-pressed={active}
      className={`w-8 h-7 flex items-center justify-center rounded transition-colors ${
        active ? 'bg-accent text-white' : 'bg-bg-secondary hover:bg-bg-tertiary text-text-secondary'
      }`}
    >
      {children}
    </button>
  );
}

type TagDisplayMode = 'none' | 'icons' | 'labels' | 'both';
type TagDisplaySize = 'small' | 'medium' | 'large';

const TAG_MODE_OPTIONS: { value: TagDisplayMode; labelKey: string; icon: ReactNode }[] = [
  { value: 'none', labelKey: 'hidden', icon: <EyeOff size={14} /> },
  { value: 'icons', labelKey: 'icons', icon: <Grid2X2 size={14} /> },
  { value: 'labels', labelKey: 'labels', icon: <Type size={14} /> },
  { value: 'both', labelKey: 'both', icon: <Layers size={14} /> },
];

const TAG_SIZE_OPTIONS: { value: TagDisplaySize; label: string }[] = [
  { value: 'small', label: 'S' },
  { value: 'medium', label: 'M' },
  { value: 'large', label: 'L' },
];

/** Basemaps in one list: the OpenFreeMap variants, then the other providers */
const BASEMAP_CHOICES = [
  ...OFM_VARIANTS.map((v) => ({ layer: 'ofm', variant: v.id, labelKey: v.labelKey, fallback: v.fallback })),
  ...BASE_LAYERS.filter((l) => l.id !== 'ofm').map((l) => ({ layer: l.id, variant: undefined, labelKey: undefined, fallback: l.label })),
];

/**
 * How the map is drawn on this device: basemap, relief, density, names and
 * links. The legend row is the dossier's, shared with the canvas section.
 */
function MapDisplaySection({ legendRow }: { legendRow: ReactNode }) {
  const { t } = useTranslation('panels');
  const { t: tp } = useTranslation('pages');
  const {
    mapBaseLayer, mapOfmVariant, map3D, map3DBuildings, mapHeatmap, mapHeatmapSource,
    mapMarkerLabels, mapLinks, mapLinkLabels, mapTagIcons,
  } = useUIStore(useShallow((s) => ({
    mapBaseLayer: s.mapBaseLayer,
    mapOfmVariant: s.mapOfmVariant,
    map3D: s.map3D,
    map3DBuildings: s.map3DBuildings,
    mapHeatmap: s.mapHeatmap,
    mapHeatmapSource: s.mapHeatmapSource,
    mapMarkerLabels: s.mapMarkerLabels,
    mapLinks: s.mapLinks,
    mapLinkLabels: s.mapLinkLabels,
    mapTagIcons: s.mapTagIcons,
  })));
  const basemap = mapBaseLayer === 'ofm' ? `ofm:${mapOfmVariant}` : mapBaseLayer;
  // On the DataLake's map, the density is a heatmap of its positions (MapView): no elements or events to choose
  const dataLake = useTabStore((s) => s.dataLake);
  const currentDossier = useDossierStore((s) => s.currentDossier);
  const mass = useDossierMass(currentDossier && dataLake ? lakeKey(currentDossier.id, dataLake) : undefined);
  const massOnMap = dataLake ? (mass?.geo ?? 0) : 0;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Settings2 size={16} className="text-text-secondary" />
        <h3 className="text-sm font-semibold text-text-primary">{t('views.mapDisplay')}</h3>
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-text-secondary">
          <MapIcon size={12} />
          <span>{t('views.mapBasemap')}</span>
        </div>
        <select
          value={basemap}
          onChange={(e) => {
            const [layer, variant] = e.target.value.split(':');
            useUIStore.setState(variant
              ? { mapBaseLayer: layer, mapOfmVariant: variant as typeof mapOfmVariant }
              : { mapBaseLayer: layer });
          }}
          aria-label={t('views.mapBasemap')}
          className="h-6 px-1 text-xs bg-bg-secondary border border-border-default rounded text-text-primary focus:outline-none focus:border-accent"
        >
          {BASEMAP_CHOICES.map((c) => {
            const value = c.variant ? `${c.layer}:${c.variant}` : c.layer;
            const name = c.labelKey ? `OpenFreeMap · ${tp(c.labelKey, c.fallback)}` : c.fallback;
            return <option key={value} value={value}>{name}</option>;
          })}
        </select>
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-3">
        <OptionGroup label={t('views.mapRelief')}>
          <OptionButton active={map3D} title={tp('map.toggle3D')} onClick={() => useUIStore.setState((s) => ({ map3D: !s.map3D }))}>
            <Globe size={14} />
          </OptionButton>
          <OptionButton active={map3DBuildings} title={tp('map.toggle3DBuildings')} onClick={() => useUIStore.setState((s) => ({ map3DBuildings: !s.map3DBuildings }))}>
            <Building size={14} />
          </OptionButton>
        </OptionGroup>
        {/* Density in place of the markers, fed by the elements shown or by their events */}
        <OptionGroup label={tp('map.density', 'Densité')}>
          <OptionButton active={mapHeatmap} title={massOnMap > 0 ? tp('map.densityDataLakeHint') : tp('map.densityHint')} onClick={() => useUIStore.setState((s) => ({ mapHeatmap: !s.mapHeatmap }))}>
            <Flame size={14} />
          </OptionButton>
          {mapHeatmap && massOnMap === 0 && (
            <>
              <OptionButton active={mapHeatmapSource === 'elements'} title={tp('map.densityElementsHint')} onClick={() => useUIStore.setState({ mapHeatmapSource: 'elements' })}>
                <MapPin size={14} />
              </OptionButton>
              <OptionButton active={mapHeatmapSource === 'events'} title={tp('map.densityEventsHint')} onClick={() => useUIStore.setState({ mapHeatmapSource: 'events' })}>
                <CalendarRange size={14} />
              </OptionButton>
            </>
          )}
        </OptionGroup>
      </div>

      <SwitchRow
        icon={<Type size={12} />}
        label={t('views.mapMarkerLabels')}
        checked={mapMarkerLabels}
        onChange={(v) => useUIStore.setState({ mapMarkerLabels: v })}
      />
      <SwitchRow
        icon={<Shapes size={12} />}
        label={t('views.tagIcons')}
        checked={mapTagIcons}
        onChange={(v) => useUIStore.setState({ mapTagIcons: v })}
      />
      <SwitchRow
        icon={<Link2 size={12} />}
        label={t('views.mapLinks')}
        checked={mapLinks}
        onChange={(v) => useUIStore.setState({ mapLinks: v })}
      />
      {mapLinks && (
        <div className="pl-4">
          <SwitchRow
            icon={<Type size={12} />}
            label={t('views.mapLinkLabels')}
            checked={mapLinkLabels}
            onChange={(v) => useUIStore.setState({ mapLinkLabels: v })}
          />
        </div>
      )}
      {legendRow}
    </div>
  );
}

export function ViewsPanel() {
  const { t } = useTranslation('panels');
  const {
    currentDossier,
    elements,
    links,
    updateElementPositions,
    toggleConfidenceIndicator,
    togglePropertyDisplay,
    clearDisplayedProperties,
    setTagDisplayMode,
    setTagDisplaySize,
    setLinkAnchorMode,
    setLinkCurveMode,
    setLinkMultiplicity,
    setLinkJumps,
    setShowLinkDates,
    setShowLinkFiles,
    setSizeByDegree,
    setShowTagIcons,
  } = useDossierStore(
    useShallow((s) => ({
      currentDossier: s.currentDossier,
      elements: s.elements,
      links: s.links,
      updateElementPositions: s.updateElementPositions,
      toggleConfidenceIndicator: s.toggleConfidenceIndicator,
      togglePropertyDisplay: s.togglePropertyDisplay,
      clearDisplayedProperties: s.clearDisplayedProperties,
      setTagDisplayMode: s.setTagDisplayMode,
      setTagDisplaySize: s.setTagDisplaySize,
      setLinkAnchorMode: s.setLinkAnchorMode,
      setLinkCurveMode: s.setLinkCurveMode,
      setLinkMultiplicity: s.setLinkMultiplicity,
      setLinkJumps: s.setLinkJumps,
      setShowLinkDates: s.setShowLinkDates,
      setShowLinkFiles: s.setShowLinkFiles,
      setSizeByDegree: s.setSizeByDegree,
      setShowTagIcons: s.setShowTagIcons,
    })),
  );
  const updateDossier = useDossierStore((s) => s.updateDossier);
  const displayMode = useViewStore((s) => s.displayMode);
  const dataLake = useTabStore((s) => s.dataLake);
  const { savedViews, saveView, loadView, deleteView } = useViewStore(useShallow((s) => ({ savedViews: s.savedViews, saveView: s.saveView, loadView: s.loadView, deleteView: s.deleteView })));
  const [isCreating, setIsCreating] = useState(false);
  const [newViewName, setNewViewName] = useState('');
  const [includePositions, setIncludePositions] = useState(false);
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [propertySearch, setPropertySearch] = useState('');

  const settings = currentDossier?.settings;
  const tagDisplayMode = settings?.tagDisplayMode ?? 'icons';
  const tagDisplaySize = settings?.tagDisplaySize ?? 'small';
  const showConfidence = settings?.showConfidenceIndicator ?? false;
  const displayedProperties = settings?.displayedProperties ?? [];
  const linkAnchorMode = settings?.linkAnchorMode ?? 'auto';
  const linkCurveMode = settings?.linkCurveMode ?? 'curved';
  const linkMultiplicity = settings?.linkMultiplicity ?? 'multiple';
  const linkJumps = settings?.linkJumps === true;
  const showLinkDates = settings?.showLinkDates === true;
  const showLinkFiles = settings?.showLinkFiles !== false;
  const sizeByDegree = currentDossier?.settings?.sizeByDegree === true;
  const showTagIcons = settings?.showTagIcons === true;
  // Dossier options: shared with every collaborator, unlike the settings above
  const options = currentDossier?.options ?? {};
  const setOptions = (next: DossierOptions) => {
    // A refused write (dossier read-only) is already notified
    if (currentDossier) updateDossier(currentDossier.id, { options: next }).catch(() => {});
  };

  // Get all unique property keys from elements and links
  const allPropertyKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const el of elements) {
      for (const prop of el.properties) {
        if (prop.key) keys.add(prop.key);
      }
    }
    for (const link of links) {
      if (link.properties) {
        for (const prop of link.properties) {
          if (prop.key) keys.add(prop.key);
        }
      }
    }
    return Array.from(keys).sort((a, b) => a.localeCompare(b, 'fr'));
  }, [elements, links]);

  const filteredPropertyKeys = useMemo(() => {
    if (!propertySearch.trim()) return allPropertyKeys;
    const search = propertySearch.toLowerCase();
    return allPropertyKeys.filter(key => key.toLowerCase().includes(search));
  }, [allPropertyKeys, propertySearch]);

  const handleSaveView = useCallback(async () => {
    if (!currentDossier || !newViewName.trim()) return;

    await saveView(currentDossier.id, newViewName.trim(), {
      // Canvas positions mean nothing on the map, whose view keeps its framing
      includePositions: includePositions && displayMode !== 'map',
      elements: includePositions && displayMode !== 'map' ? elements : undefined,
    });
    setNewViewName('');
    setIncludePositions(false);
    setIsCreating(false);
  }, [currentDossier, newViewName, saveView, includePositions, elements, displayMode]);

  const handleLoadView = useCallback(
    (view: View) => {
      loadView(view, view.elementPositions ? updateElementPositions : undefined);
      setActiveViewId(view.id);
    },
    [loadView, updateElementPositions]
  );

  const pushAction = useHistoryStore((s) => s.pushAction);

  const handleDeleteView = useCallback(
    async (viewId: string, e: React.MouseEvent) => {
      e.stopPropagation();
      const view = savedViews.find((v) => v.id === viewId);
      if (view) {
        pushAction({
          type: 'delete-view',
          undo: { snapshot: { ...view } },
          redo: { snapshot: viewId },
        });
      }
      await deleteView(viewId);
      if (activeViewId === viewId) {
        setActiveViewId(null);
      }
    },
    [deleteView, activeViewId, savedViews, pushAction]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        handleSaveView();
      } else if (e.key === 'Escape') {
        setIsCreating(false);
        setNewViewName('');
      }
    },
    [handleSaveView]
  );

  const handleModeChange = useCallback((mode: TagDisplayMode) => {
    setTagDisplayMode(mode);
  }, [setTagDisplayMode]);

  const handleSizeChange = useCallback((size: TagDisplaySize) => {
    setTagDisplaySize(size);
  }, [setTagDisplaySize]);

  // The dossier legend shows on the canvas and on the map: in both sections
  const legendRow = (
    <SwitchRow
      shared={t('views.dossierSharedHint')}
      icon={<List size={12} />}
      label={t('dossier.labels.showLegend')}
      action={(
        <button
          type="button"
          onClick={openLegendEditor}
          title={t('dossier.labels.editLegend')}
          aria-label={t('dossier.labels.editLegend')}
          className="p-0.5 rounded text-text-tertiary hover:text-text-secondary"
        >
          <Pencil size={12} />
        </button>
      )}
      checked={options.showLegend === true}
      onChange={(showLegend) => setOptions({ ...options, showLegend })}
    />
  );

  // In the DataLake, the map's display settings alone: no saved views, nor the dossier's legend
  if (dataLake) {
    return (
      <div className="p-4 space-y-6">
        <MapDisplaySection legendRow={null} />
      </div>
    );
  }

  return (
    <div className="p-4 space-y-6">
      {/* Display settings: those of the view shown */}
      {displayMode === 'map' ? <MapDisplaySection legendRow={legendRow} /> : (
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Settings2 size={16} className="text-text-secondary" />
          <h3 className="text-sm font-semibold text-text-primary">{t('views.canvasDisplay')}</h3>
        </div>

        {/* Tags display */}
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs text-text-secondary">
            <Tag size={12} />
            <span>{t('views.tags')}</span>
          </div>

          {/* Mode selector */}
          <div className="flex gap-1">
            {TAG_MODE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                onClick={() => handleModeChange(opt.value)}
                title={t(`views.tagModes.${opt.labelKey}`)}
                className={`flex-1 flex items-center justify-center py-1.5 rounded transition-colors ${
                  tagDisplayMode === opt.value
                    ? 'bg-accent text-white'
                    : 'bg-bg-secondary hover:bg-bg-tertiary text-text-secondary'
                }`}
              >
                {opt.icon}
              </button>
            ))}
          </div>

          {/* Size selector (only if mode is not 'none') */}
          {tagDisplayMode !== 'none' && (
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-text-tertiary">{t('views.tagSize')}</span>
              <div className="flex gap-1">
                {TAG_SIZE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    onClick={() => handleSizeChange(opt.value)}
                    className={`w-7 h-6 text-[10px] rounded transition-colors ${
                      tagDisplaySize === opt.value
                        ? 'bg-accent text-white'
                        : 'bg-bg-secondary hover:bg-bg-tertiary text-text-secondary'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Confidence indicator */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs text-text-secondary">
            <Percent size={12} />
            <span>{t('views.confidenceIndicator')}</span>
          </div>
          <button
            type="button"
            onClick={() => toggleConfidenceIndicator()}
            className={`relative w-8 h-4 rounded-full transition-colors ${
              showConfidence ? 'bg-accent' : 'bg-bg-tertiary'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-white transition-transform ${
                showConfidence ? 'translate-x-4' : ''
              }`}
            />
          </button>
        </div>

        {/* Element size by number of links (this device only, like the settings above) */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs text-text-secondary">
            <Scaling size={12} />
            <span>{t('views.sizeByDegree')}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={sizeByDegree}
            aria-label={t('views.sizeByDegree')}
            onClick={() => setSizeByDegree(!sizeByDegree)}
            className={`relative w-8 h-4 rounded-full transition-colors ${
              sizeByDegree ? 'bg-accent' : 'bg-bg-tertiary'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-white transition-transform ${
                sizeByDegree ? 'translate-x-4' : ''
              }`}
            />
          </button>
        </div>

        {/* Elements drawn as their tag icon (this device only) */}
        <SwitchRow
          icon={<Shapes size={12} />}
          label={t('views.tagIcons')}
          checked={showTagIcons}
          onChange={(on) => { setShowTagIcons(on); }}
        />

        <SwitchRow
          shared={t('views.dossierSharedHint')}
          icon={<ImageOff size={12} />}
          label={t('dossier.labels.blurMediaOnOpen')}
          checked={options.blurMediaOnOpen === true}
          onChange={(blurMediaOnOpen) => setOptions({ ...options, blurMediaOnOpen })}
        />
        {legendRow}

        {/* Links section */}
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-xs text-text-secondary">
            <Link2 size={12} />
            <span>{t('views.links')}</span>
          </div>

          {/* Shape, anchors, several links between two elements, crossings: icon groups with tooltips */}
          <div className="flex flex-wrap gap-x-4 gap-y-3 pl-4">
            <OptionGroup label={t('views.linkShape')}>
              <OptionButton active={linkCurveMode === 'curved'} title={t('views.linkCurves')} onClick={() => setLinkCurveMode('curved')}>
                <Spline size={14} />
              </OptionButton>
              <OptionButton active={linkCurveMode === 'straight'} title={t('views.linkStraight')} onClick={() => setLinkCurveMode('straight')}>
                <Minus size={14} />
              </OptionButton>
              <OptionButton active={linkCurveMode === 'orthogonal'} title={t('views.linkOrthogonal')} onClick={() => setLinkCurveMode('orthogonal')}>
                <CornerDownRight size={14} />
              </OptionButton>
            </OptionGroup>

            <OptionGroup label={t('views.linkAnchor')}>
              <OptionButton active={linkAnchorMode === 'manual'} title={t('views.linkAnchorManual')} onClick={() => setLinkAnchorMode('manual')}>
                <Hand size={14} />
              </OptionButton>
              <OptionButton active={linkAnchorMode === 'auto'} title={t('views.linkAnchorAuto')} onClick={() => setLinkAnchorMode('auto')}>
                <Sparkles size={14} />
              </OptionButton>
            </OptionGroup>

            <OptionGroup label={t('views.linkMultiplicity')}>
              {(['multiple', 'single', 'directed'] as const).map((mode) => (
                <OptionButton
                  key={mode}
                  active={linkMultiplicity === mode}
                  title={`${t(`views.multiplicity.${mode}`)} — ${t(`views.multiplicity.${mode}Hint`)}`}
                  onClick={() => setLinkMultiplicity(mode)}
                >
                  <MultiplicityIcon mode={mode} size={14} />
                </OptionButton>
              ))}
            </OptionGroup>

            {/* What the lines carry: dates, arcs where right-angle links cross, attached files */}
            <OptionGroup label={t('views.linkShow')}>
              <OptionButton active={showLinkDates} title={t('views.linkDatesHint')} onClick={() => setShowLinkDates(!showLinkDates)}>
                <CalendarRange size={14} />
              </OptionButton>
              {linkCurveMode === 'orthogonal' && (
                <OptionButton active={linkJumps} title={t('views.linkJumps')} onClick={() => setLinkJumps(!linkJumps)}>
                  <LineJumpIcon size={14} />
                </OptionButton>
              )}
              <OptionButton active={showLinkFiles} title={t('views.linkFilesHint')} onClick={() => setShowLinkFiles(!showLinkFiles)}>
                <Paperclip size={14} />
              </OptionButton>
            </OptionGroup>
            {/* Shared with the dossier: arrow on new links, label wrapping */}
            <OptionGroup label={t('views.linkWriting')} shared={t('views.dossierSharedHint')}>
              <OptionButton
                active={options.linkArrowByDefault === true}
                title={t('dossier.labels.linkArrowByDefault')}
                onClick={() => setOptions({ ...options, linkArrowByDefault: !options.linkArrowByDefault })}
              >
                <MoveRight size={14} />
              </OptionButton>
              <OptionButton
                active={options.linkLabelWrap !== undefined}
                title={t('dossier.labels.linkLabelWrap')}
                onClick={() => {
                  const { linkLabelWrap, ...rest } = options;
                  setOptions(linkLabelWrap === undefined ? { ...rest, linkLabelWrap: LABEL_WRAP_DEFAULT } : rest);
                }}
              >
                <WrapText size={14} />
              </OptionButton>
              {options.linkLabelWrap !== undefined && (
                <LabelWrapWidth
                  value={options.linkLabelWrap}
                  onChange={(linkLabelWrap) => setOptions({ ...options, linkLabelWrap })}
                />
              )}
            </OptionGroup>
          </div>
        </div>

        {/* Properties display */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs text-text-secondary">
              <Hash size={12} />
              <span>{t('views.propertiesDisplay')}</span>
            </div>
            {allPropertyKeys.length > 0 && (
              <span className="text-[10px] text-text-tertiary">
                {t('views.propertiesAvailable', { count: allPropertyKeys.length })}
              </span>
            )}
          </div>

          {allPropertyKeys.length > 0 ? (
            <>
              {/* Search input - always visible */}
              <div className="relative">
                <Search size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-tertiary" />
                <input
                  type="text"
                  value={propertySearch}
                  onChange={(e) => setPropertySearch(e.target.value)}
                  placeholder={t('views.searchProperty')}
                  className="w-full pl-8 pr-8 py-1.5 text-xs bg-bg-secondary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary placeholder:text-text-tertiary"
                />
                {propertySearch && (
                  <button
                    onClick={() => setPropertySearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-secondary"
                  >
                    <span className="text-xs">×</span>
                  </button>
                )}
              </div>

              {/* Property checkboxes */}
              <div className="max-h-48 overflow-y-auto space-y-0.5 border border-border-default rounded p-1">
                {filteredPropertyKeys.length > 0 ? (
                  filteredPropertyKeys.map((key) => {
                    const isDisplayed = displayedProperties.includes(key);
                    const isAtLimit = displayedProperties.length >= 3 && !isDisplayed;
                    return (
                      <label
                        key={key}
                        className={`flex items-center gap-2 py-1.5 px-2 rounded transition-colors ${
                          isDisplayed ? 'bg-accent/10 hover:bg-accent/15 cursor-pointer' :
                          isAtLimit ? 'opacity-50 cursor-not-allowed' : 'hover:bg-bg-tertiary cursor-pointer'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isDisplayed}
                          disabled={isAtLimit}
                          onChange={() => togglePropertyDisplay(key)}
                          className="w-4 h-4 rounded border-border-default text-accent focus:ring-accent disabled:opacity-50"
                        />
                        <span className={`text-xs truncate ${isDisplayed ? 'text-text-primary font-medium' : 'text-text-secondary'}`}>
                          {key}
                        </span>
                      </label>
                    );
                  })
                ) : (
                  <p className="text-xs text-text-tertiary py-3 text-center">
                    {t('views.noResultsFor', { search: propertySearch })}
                  </p>
                )}
              </div>

              {/* Quick actions */}
              <div className="flex items-center justify-between pt-1">
                <span className="text-[10px] text-text-tertiary">
                  {displayedProperties.length > 0
                    ? t('views.propertiesSelected', { count: displayedProperties.length })
                    : t('views.maxProperties')
                  }
                </span>
                {displayedProperties.length > 0 && (
                  <button
                    onClick={() => clearDisplayedProperties()}
                    className="text-[10px] text-text-tertiary hover:text-error"
                  >
                    {t('views.deselectAll')}
                  </button>
                )}
              </div>
            </>
          ) : (
            <p className="text-xs text-text-tertiary py-3 text-center bg-bg-secondary rounded">
              {t('views.noPropertiesDefined')}
            </p>
          )}
        </div>
      </div>
      )}

      <div className="border-t border-border-default" />

      {/* Saved Views Section */}
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Eye size={16} className="text-text-secondary" />
          <h3 className="text-sm font-semibold text-text-primary">{t('views.savedViews')}</h3>
        </div>

        {/* Save current view */}
        {isCreating ? (
          <div className="space-y-2">
            <input
              type="text"
              value={newViewName}
              onChange={(e) => setNewViewName(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={t('views.namePlaceholder')}
              autoFocus
              className="w-full px-3 py-2 text-sm bg-bg-secondary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary placeholder:text-text-tertiary"
            />
            {displayMode !== 'map' && (
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includePositions}
                onChange={(e) => setIncludePositions(e.target.checked)}
                className="w-4 h-4 rounded border-border-default text-accent focus:ring-accent"
              />
              <span className="text-xs text-text-secondary">
                {t('views.includePositions', { count: elements.length })}
              </span>
            </label>
            )}
            <div className="flex gap-2">
              <button
                onClick={handleSaveView}
                disabled={!newViewName.trim()}
                className="flex-1 px-3 py-1.5 text-xs font-medium bg-accent text-white rounded hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {t('views.saveButton')}
              </button>
              <button
                onClick={() => {
                  setIsCreating(false);
                  setNewViewName('');
                  setIncludePositions(false);
                }}
                className="flex-1 px-3 py-1.5 text-xs font-medium bg-bg-tertiary text-text-secondary rounded hover:bg-border-default"
              >
                {t('views.cancelButton')}
              </button>
            </div>
          </div>
        ) : (
          <button
            onClick={() => setIsCreating(true)}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium border border-dashed border-border-default rounded hover:border-accent hover:text-accent text-text-secondary"
          >
            <Plus size={14} />
            {t('views.saveCurrentView')}
          </button>
        )}

        {/* Saved views list */}
        {savedViews.length > 0 ? (
          <div className="space-y-1">
            {savedViews.map((view) => (
              <div
                key={view.id}
                onClick={() => handleLoadView(view)}
                className={`flex items-center justify-between p-2 rounded cursor-pointer group transition-colors ${
                  activeViewId === view.id
                    ? 'bg-accent/10 border border-accent'
                    : 'hover:bg-bg-secondary border border-transparent'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {activeViewId === view.id && (
                    <Check size={14} className="text-accent flex-shrink-0" />
                  )}
                  <span className="text-sm text-text-primary truncate">
                    {view.name}
                  </span>
                  {view.elementPositions && view.elementPositions.length > 0 && (
                    <span title={t('views.savedPositions')}>
                      <LayoutGrid size={12} className="text-text-tertiary flex-shrink-0" />
                    </span>
                  )}
                </div>
                <button
                  onClick={(e) => handleDeleteView(view.id, e)}
                  className="p-1 text-text-tertiary hover:text-error opacity-0 group-hover:opacity-100 transition-opacity"
                  title={t('views.deleteView')}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-text-tertiary text-center py-4">
            {t('views.noViews')}
          </p>
        )}

        {/* View info */}
        {activeViewId && (
          <div className="p-2 bg-bg-secondary rounded text-xs text-text-tertiary">
            {(() => {
              const activeView = savedViews.find(v => v.id === activeViewId);
              const hasPositions = activeView?.elementPositions && activeView.elementPositions.length > 0;
              return (
                <p>
                  {t('views.activeView')}
                  {hasPositions && ` ${t('views.positionsRestored', { count: activeView?.elementPositions?.length ?? 0 })}`}
                </p>
              );
            })()}
          </div>
        )}
      </div>
    </div>
  );
}
