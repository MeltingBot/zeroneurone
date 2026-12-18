import { useState, useEffect, useRef, memo, useMemo, createContext, useContext } from 'react';
import { useResizeEnd } from './useResizeEnd';
import { useTranslation } from 'react-i18next';
import i18n from '../../i18n';
import { Handle, Position, NodeResizer, useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import { LOW_DETAIL_HANDLE_ID, requestHandleMeasure, takeEstimatedHandles } from './lowDetailHandles';
import { Loader2, Gauge, Lock } from 'lucide-react';
import { ResolvedIcon, iconNameResolves } from '../common';
import type { Element, EvaluationModel } from '../../types';
import { formatEvaluation, getEvaluationBadge } from '../../utils/evaluation';
import { FONT_SIZE_PX } from '../../types';
import { getThemeAwareColor, isLightColor } from '../../utils/themeColors';
import { useUIStore, useTagSetStore, useSyncStore, useCustomIconStore, useDossierStore } from '../../stores';
import { useHdImage } from '../../hooks/useHdImage';
import { computeElementDimensions, getBaseSize } from '../../utils/elementDimensions';
import { displayedIcon, elementIconColor } from '../../utils/elementIcon';
import { TemporalEventsBadge } from './TemporalEventsBadge';
import type { TemporalEventSummary } from '../../utils/temporalUtils';
import { dossierTagColor } from '../../utils/tagColor';

// Redacted text component for anonymous mode
function RedactedText({ text, className, style }: { text: string; className?: string; style?: React.CSSProperties }) {
  // Create black rectangles roughly matching text length
  const charCount = Math.max(3, Math.min(text.length, 15));
  return (
    <span className={className} style={style}>
      <span
        className="inline-block bg-text-primary rounded-sm"
        style={{ width: `${charCount * 0.5}em`, height: '1em', verticalAlign: 'middle' }}
      />
    </span>
  );
}

// Remote user presence info for an element
export interface RemoteUserPresence {
  name: string;
  color: string;
  /** True if the user is actively dragging this element */
  isDragging?: boolean;
}

export interface ElementNodeData extends Record<string, unknown> {
  element: Element;
  isSelected: boolean;
  isDimmed: boolean;
  /** Insights emphasis (path/cycle/cluster highlight) — renders a glow */
  isHighlighted?: boolean;
  /** Element picked in the cycle list — a stronger glow */
  isFocused?: boolean;
  isGhost?: boolean;
  thumbnail: string | null;
  onResize?: (width: number, height: number, position?: { x: number; y: number }) => void;
  isEditing?: boolean;
  onLabelChange?: (newLabel: string) => void;
  onStopEditing?: () => void;
  /** Remote users who have this element selected */
  remoteSelectors?: RemoteUserPresence[];
  /** Number of unresolved comments on this element */
  unresolvedCommentCount?: number;
  /** True if asset is expected but not yet loaded (for collaboration sync) */
  isLoadingAsset?: boolean;
  /** Property to display as badge (value and type for country flag) */
  badgeProperty?: { value: string; type: string } | null;
  /** Zoomed far enough out that labels are unreadable: render a plain box. */
  /** Temporal navigator: events of the element at the instant/period */
  activeEvents?: TemporalEventSummary;
  /** Whether any link touches this node — drives whether handles are needed. */
  hasLinks?: boolean;
  /** Show the confidence / grading badge */
  showConfidenceIndicator?: boolean;
  /** Evaluation model of the dossier, drives the badge content */
  evaluationModel?: EvaluationModel;
  /** Properties to display below the element */
  displayedPropertyValues?: { key: string; value: string }[];
  /** Tag display mode: none, icons, labels, or both */
  tagDisplayMode?: 'none' | 'icons' | 'labels' | 'both';
  /** Tag display size */
  tagDisplaySize?: 'small' | 'medium' | 'large';
  /** Theme mode for color adjustments */
  themeMode?: 'light' | 'dark';
  /** Elements drawn as their icon, when they have one (display option) */
  showTagIcon?: boolean;
}

// Minimum sizes for resizing
const MIN_WIDTH = 60;
const MIN_HEIGHT = 40;
// Height reserved below the node for the temporal event label (px)
const EVENT_LABEL_HEIGHT = 24;

// Convert country code to flag emoji (e.g., "FR" → "🇫🇷")
function countryCodeToFlag(countryCode: string): string {
  const code = countryCode.toUpperCase();
  if (code.length !== 2) return countryCode;
  if (!/^[A-Z]{2}$/.test(code)) return countryCode;
  const offset = 127397; // Regional indicator symbol letter A starts at U+1F1E6
  return String.fromCodePoint(code.charCodeAt(0) + offset, code.charCodeAt(1) + offset);
}

// Check if a value looks like a country code (2 uppercase letters)
function isLikelyCountryCode(value: string): boolean {
  return /^[A-Z]{2}$/i.test(value.trim());
}

function FullElementNode({ data }: NodeProps) {
  const { t } = useTranslation('common');
  const nodeData = data as ElementNodeData;
  const { element, isSelected, isDimmed, isHighlighted, isFocused, isGhost, thumbnail, onResize, isEditing, onLabelChange, onStopEditing, remoteSelectors, unresolvedCommentCount, isLoadingAsset, badgeProperty, showConfidenceIndicator, evaluationModel, displayedPropertyValues, tagDisplayMode, tagDisplaySize, activeEvents, showTagIcon } = nodeData;
  const confidenceBadge = showConfidenceIndicator
    ? getEvaluationBadge(element.confidence, element.evaluation, evaluationModel ?? 'zeroneurone')
    : null;

  const [isHovered, setIsHovered] = useState(false);
  const [editValue, setEditValue] = useState(element.label || '');
  // Hold Alt (⌥) while dragging a resize handle to keep the element's aspect ratio.
  // (Ctrl/⌘ and Shift are reserved by React Flow for multi-selection / selection box.)
  const [keepAspect, setKeepAspect] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // Get themeMode from data (passed from Canvas) for proper memo comparison
  const themeMode = data.themeMode ?? 'light';
  const hideMedia = useUIStore((state) => state.hideMedia);
  const anonymousMode = useUIStore((state) => state.anonymousMode);
  const showCommentBadges = useUIStore((state) => state.showCommentBadges);

  // Media sync progress for this element's asset (only while it's loading, so
  // non-loading nodes never re-render on sync progress updates).
  const mediaProgress = useSyncStore((s) => {
    if (!isLoadingAsset) return undefined;
    const id = element.assetIds?.[0];
    return id ? s.mediaAssets[id] : undefined;
  });

  // Font size from visual properties (default: 'sm' = 12px, same as text-xs)
  const labelFontSize = FONT_SIZE_PX[element.visual.fontSize || 'sm'];

  const tagSetsMap = useTagSetStore((state) => state.tagSets);
  // Subscribe to custom icons so tag icons appear once the store loads
  useCustomIconStore((state) => state.icons);
  const tagsToDisplay = useMemo(() => {
    if (tagDisplayMode === 'none' || !element.tags || element.tags.length === 0) return [];
    const tags: { name: string; iconName: string | null }[] = [];
    for (const tagName of element.tags) {
      let iconName: string | null = null;
      for (const ts of tagSetsMap.values()) {
        if (ts.name === tagName) {
          iconName = ts.defaultVisual.icon;
          break;
        }
      }
      tags.push({ name: tagName, iconName });
    }
    return tags;
  }, [tagDisplayMode, element.tags, tagSetsMap]);

  const tagSizeConfig = useMemo(() => {
    switch (tagDisplaySize) {
      case 'large': return { iconSize: 18, fontSize: 'text-sm', padding: 'px-2 py-1', boxSize: 'w-7 h-7' };
      case 'medium': return { iconSize: 16, fontSize: 'text-xs', padding: 'px-1.5 py-0.5', boxSize: 'w-6 h-6' };
      default: return { iconSize: 14, fontSize: 'text-[11px]', padding: 'px-1.5 py-0.5', boxSize: 'w-5 h-5' };
    }
  }, [tagDisplaySize]);

  // Focus input when entering edit mode
  useEffect(() => {
    if (isEditing && inputRef.current) {
      setEditValue(element.label || '');
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing, element.label]);

  // Track Alt (⌥) to lock aspect ratio on resize — only while this node is selected
  // (so only the visible resizer node(s) attach listeners).
  useEffect(() => {
    if (!isSelected) return;
    const sync = (e: KeyboardEvent) => setKeepAspect(e.altKey);
    window.addEventListener('keydown', sync);
    window.addEventListener('keyup', sync);
    return () => {
      window.removeEventListener('keydown', sync);
      window.removeEventListener('keyup', sync);
      setKeepAspect(false);
    };
  }, [isSelected]);

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      onLabelChange?.(editValue);
      onStopEditing?.();
    } else if (e.key === 'Escape') {
      setEditValue(element.label || '');
      onStopEditing?.();
    }
  };

  const handleInputBlur = () => {
    onLabelChange?.(editValue);
    onStopEditing?.();
  };

  // Use custom dimensions if set, otherwise calculate from base size
  const baseSize = getBaseSize(element.visual.size);

  // Calculate default dimensions
  // Note: the global hideMedia flag still shows the thumbnail (blurred); the per-element
  // visual.hideMedia flag hides media entirely, rendering the node as label-only.
  const hasThumbnail = Boolean(thumbnail) && element.visual.hideMedia !== true;
  // Drawn as its icon (display option): in place of the label and of the media,
  // on the element's colour, its name under it like an image's
  const shownIcon = displayedIcon(element, showTagIcon);
  const hasImage = hasThumbnail && !shownIcon;
  const hasMedia = hasThumbnail || shownIcon !== null;
  // An image hides the element's colour: its outline takes the main tag's
  // colour instead (its family's, else the element's own). Read for images only.
  const mainTag = hasImage ? element.tags[0] : undefined;
  const mainTagDossierColor = useDossierStore((st) => (mainTag ? dossierTagColor(st.currentDossier?.settings, mainTag) : null));
  const mainTagColor = useTagSetStore((st) => {
    if (!mainTag) return null;
    const key = mainTag.trim().toLowerCase();
    for (const ts of st.tagSets.values()) if (ts.name.trim().toLowerCase() === key) return ts.defaultVisual.color;
    return null;
  });
  const imageOutline = hasImage ? (mainTagDossierColor ?? mainTagColor ?? element.visual.color) : null;

  // Shared with the auto-layout engine (graphWorker / layoutService) so that
  // anti-collision spacing matches the actual rendered footprint.
  const getDefaultDimensions = () =>
    computeElementDimensions(
      element.visual,
      element.label || t('empty.unnamed'),
      hasMedia,
    );

  const defaultDimensions = getDefaultDimensions();

  // Local state for live resize preview
  const [dimensions, setDimensions] = useState(defaultDimensions);

  // Sync with element data when it changes (e.g., after save)
  useEffect(() => {
    setDimensions(getDefaultDimensions());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [element.visual.customWidth, element.visual.customHeight, element.visual.shape, element.label, baseSize, hasMedia]);


  // Handle visibility: show when hovered or selected
  const handleOpacity = isHovered || isSelected ? 'opacity-100' : 'opacity-0';

  // The diamond is the body rectangle rotated 45°: its four corners (the
  // visible tips) overhang the React Flow bounding box, while the box side
  // midpoints — where handles normally sit — fall inside the drawn shape.
  // Place each handle on the exact tip. For a w×h body rotated 45° the tips
  // sit at ±(w+h)/(2√2) along the axes, shifted off-axis by (w−h)/(2√2) when
  // the body is not square (which is what a resized diamond becomes).
  const isDiamond = element.visual.shape === 'diamond';
  const diamondHandleStyles = useMemo(():
    | Record<'top' | 'bottom' | 'left' | 'right', React.CSSProperties>
    | null => {
    if (!isDiamond) return null;
    const w = dimensions.width;
    const h = dimensions.height;
    const half = (w + h) / (2 * Math.SQRT2); // distance from centre to tip, along the axis
    const oy = half - h / 2; // vertical overhang past the top/bottom edge
    const ox = half - w / 2; // horizontal overhang past the left/right edge
    const dx = (h - w) / (2 * Math.SQRT2); // x offset of the top tip (bottom = −dx)
    const dy = (w - h) / (2 * Math.SQRT2); // y offset of the right tip (left = −dy)
    return {
      top: { top: -oy, left: `calc(50% + ${dx}px)` },
      bottom: { bottom: -oy, left: `calc(50% + ${-dx}px)` },
      right: { right: -ox, top: `calc(50% + ${dy}px)` },
      left: { left: -ox, top: `calc(50% + ${-dy}px)` },
    };
  }, [isDiamond, dimensions.width, dimensions.height]);
  const handleShift = (side: 'top' | 'bottom' | 'left' | 'right') =>
    diamondHandleStyles?.[side];

  // Live resize updates the visual preview; the end persists to database
  const resizer = useResizeEnd(
    (params) => onResize?.(params.width, params.height, { x: params.x, y: params.y }),
    (params) => setDimensions({ width: params.width, height: params.height }),
  );

  const { width, height } = dimensions;

  // Diamond label: the body is a square of side s rotated 45°, so an
  // axis-aligned box W×H centred in it fits only if W + H ≤ s√2. Using the
  // full body width lets the corners clip the text; constrain the label to a
  // wide inscribed box instead (minus the border).
  const diamondTextBox = isDiamond
    ? (() => {
        const s = Math.min(width, height) - 2 * (element.visual.borderWidth ?? 2) - 4;
        const boxWidth = Math.max(0, s * 0.85);
        const boxHeight = Math.max(0, s * Math.SQRT2 - boxWidth);
        return { width: boxWidth, height: boxHeight };
      })()
    : null;
  const labelLineHeight = labelFontSize * 1.25;
  const labelMaxLines = diamondTextBox
    ? Math.max(1, Math.floor(diamondTextBox.height / labelLineHeight))
    : Math.max(1, Math.floor(height / 16));

  // When the label is rendered OUTSIDE the node body (circle/hexagon/diamond with a
  // thumbnail), reserve vertical space for it so the displayed properties don't overlap
  // the name. Diamond's bottom corner overhangs the wrapper bbox, so it needs extra room.
  const hasExternalLabel =
    hasMedia &&
    (element.visual.shape === 'circle' || element.visual.shape === 'hexagon' || element.visual.shape === 'diamond');
  const showEventLabel = !!activeEvents && !anonymousMode;
  const externalLabelReserve = hasExternalLabel
    ? (element.visual.shape === 'diamond' ? (height * (Math.SQRT2 - 1)) / 2 + 4 : 2) + 18
    : 0;

  // HD image LOD: load full-resolution from OPFS when node is large enough on screen
  // Skip HD loading when media is hidden — thumbnail is enough for pixelated display
  const firstAssetId = (hasImage && !hideMedia) ? element.assetIds?.[0] : undefined;
  const hdImageUrl = useHdImage(firstAssetId, width, height);

  // Name under an image or an icon, in a bar at the foot of a square or a rectangle
  const mediaLabelBar = (
    <div className="w-full px-1 py-0.5 bg-bg-secondary border-t border-border-default flex-shrink-0">
      {isEditing ? (
        <input
          ref={inputRef}
          type="text"
          value={editValue}
          onChange={(e) => setEditValue(e.target.value)}
          onKeyDown={handleInputKeyDown}
          onBlur={handleInputBlur}
          className="w-full text-[10px] text-text-primary text-center bg-transparent border-none outline-none focus:ring-1 focus:ring-accent rounded nodrag nopan select-text"
        />
      ) : anonymousMode ? (
        <RedactedText
          text={element.label || t('empty.unnamed')}
          className={`text-[10px] block text-center`}
        />
      ) : (
        <span
          className={`text-[10px] text-text-primary block text-center`}
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: width > 120 ? 'normal' : 'nowrap',
            wordBreak: 'break-word',
          }}
        >
          {element.label || t('empty.unnamed')}
        </span>
      )}
    </div>
  );

  // Bounds estimated when the overview ended (node was off screen): measure
  // the real handles now that the node is mounted in full detail.
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    if (takeEstimatedHandles(element.id)) requestHandleMeasure(element.id, updateNodeInternals);
  }, [element.id, updateNodeInternals]);

  return (
    <div
      className={`relative ${isGhost ? 'opacity-65 cursor-default pointer-events-auto' : isDimmed ? 'opacity-30 cursor-pointer' : 'opacity-100 cursor-pointer'}`}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onPointerDown={(e) => {
        // Prevent canvas panning when element is position-locked
        if (element.isPositionLocked && e.button === 0) {
          e.stopPropagation();
        }
      }}
      style={{
        width,
        height,
        ...(isFocused && !isDimmed
          ? { filter: 'drop-shadow(0 0 calc(16px * var(--zn-inv-zoom, 1)) var(--color-accent)) drop-shadow(0 0 calc(8px * var(--zn-inv-zoom, 1)) var(--color-accent)) drop-shadow(0 0 3px var(--color-accent))' }
          : isHighlighted && !isDimmed
          ? { filter: 'drop-shadow(0 0 calc(6px * var(--zn-inv-zoom, 1)) var(--color-accent)) drop-shadow(0 0 2px var(--color-accent))' }
          : {}),
      }}
    >
      {/* Remote user selection/dragging indicators - circles with initials */}
      {remoteSelectors && remoteSelectors.length > 0 && (
        <div className="absolute -top-7 left-1/2 -translate-x-1/2 flex items-center gap-1 z-20">
          {remoteSelectors.slice(0, 3).map((user, idx) => {
            const initials = user.name.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2);
            return (
              <div
                key={idx}
                className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold text-white shadow-md ${user.isDragging ? 'animate-pulse' : ''}`}
                style={{ backgroundColor: user.color }}
                title={user.isDragging ? t('presence.moving', { name: user.name }) : user.name}
              >
                {initials}
              </div>
            );
          })}
          {remoteSelectors.length > 3 && (
            <div
              className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-medium text-text-secondary bg-bg-tertiary border border-border-default"
              title={remoteSelectors.slice(3).map(u => u.name).join(', ')}
            >
              +{remoteSelectors.length - 3}
            </div>
          )}
        </div>
      )}

      {/* Node Resizer - only visible when selected */}
      <NodeResizer
        minWidth={MIN_WIDTH}
        minHeight={MIN_HEIGHT}
        isVisible={isSelected}
        keepAspectRatio={keepAspect || isDiamond}
        lineClassName="!border-accent"
        handleClassName="!w-3 !h-3 !bg-accent !border-2 !border-white !rounded"
        onResizeStart={resizer.onResizeStart}
        onResize={resizer.onResize}
        onResizeEnd={resizer.onResizeEnd}
      />

      {/* Source handles on all 4 sides */}
      <Handle
        type="source"
        position={Position.Top}
        id="source-top"
        className={`!w-2 !h-2 !bg-accent !border !border-white handle-hitbox z-20 ${handleOpacity}`}
        style={handleShift('top')}
      />
      <Handle
        type="source"
        position={Position.Bottom}
        id="source-bottom"
        className={`!w-2 !h-2 !bg-accent !border !border-white handle-hitbox z-20 ${handleOpacity}`}
        style={handleShift('bottom')}
      />
      <Handle
        type="source"
        position={Position.Left}
        id="source-left"
        className={`!w-2 !h-2 !bg-accent !border !border-white handle-hitbox z-20 ${handleOpacity}`}
        style={handleShift('left')}
      />
      <Handle
        type="source"
        position={Position.Right}
        id="source-right"
        className={`!w-2 !h-2 !bg-accent !border !border-white handle-hitbox z-20 ${handleOpacity}`}
        style={handleShift('right')}
      />

      {/* Target handles on all 4 sides */}
      <Handle
        type="target"
        position={Position.Top}
        id="target-top"
        className={`!w-2 !h-2 !bg-accent !border !border-white handle-hitbox z-20 ${handleOpacity}`}
        style={handleShift('top')}
      />
      <Handle
        type="target"
        position={Position.Bottom}
        id="target-bottom"
        className={`!w-2 !h-2 !bg-accent !border !border-white handle-hitbox z-20 ${handleOpacity}`}
        style={handleShift('bottom')}
      />
      <Handle
        type="target"
        position={Position.Left}
        id="target-left"
        className={`!w-2 !h-2 !bg-accent !border !border-white handle-hitbox z-20 ${handleOpacity}`}
        style={handleShift('left')}
      />
      <Handle
        type="target"
        position={Position.Right}
        id="target-right"
        className={`!w-2 !h-2 !bg-accent !border !border-white handle-hitbox z-20 ${handleOpacity}`}
        style={handleShift('right')}
      />

      {/* Comment indicator - shows when element has unresolved comments */}
      {showCommentBadges && unresolvedCommentCount !== undefined && unresolvedCommentCount > 0 && (
        <div
          className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-warning text-white text-[9px] font-bold flex items-center justify-center shadow-sm z-10"
          title={t('pages:timeline.unresolvedComments', { count: unresolvedCommentCount })}
        >
          {unresolvedCommentCount > 9 ? '9+' : unresolvedCommentCount}
        </div>
      )}

      {/* Position lock: the element cannot be dragged */}
      {element.isPositionLocked && (
        <div
          className="absolute -bottom-1.5 -left-1.5 w-4 h-4 rounded-full bg-bg-primary border border-border-default text-text-tertiary flex items-center justify-center shadow-sm z-10"
          title={t('panels:detail.appearance.positionLock')}
          aria-label={t('panels:detail.appearance.positionLock')}
          data-testid="position-lock-badge"
        >
          <Lock size={9} />
        </div>
      )}

      {/* Confidence / grading indicator */}
      {confidenceBadge && (
        <div
          className="absolute -top-2 -left-2 px-1.5 py-0.5 bg-bg-secondary border border-border-default rounded text-xs flex items-center gap-1 shadow-sm z-10"
          title={`${evaluationModel && evaluationModel !== 'zeroneurone' ? t('evaluation.label') : t('labels.confidence')} : ${confidenceBadge.text}`}
        >
          <Gauge size={12} className="text-text-tertiary" />
          <span className={`font-medium ${confidenceBadge.muted ? 'text-text-tertiary' : 'text-text-secondary'}`}>{confidenceBadge.text}</span>
        </div>
      )}

      {/* Tags display */}
      {tagsToDisplay.length > 0 && (
        <div
          className="absolute -bottom-1 -right-1 flex items-center gap-0.5 z-10"
        >
          {tagsToDisplay.slice(0, 4).map(({ name, iconName }) => {
            const hasIcon = iconName ? iconNameResolves(iconName) : false;
            const showIcon = (tagDisplayMode === 'icons' || tagDisplayMode === 'both') && hasIcon;
            const showLabel = tagDisplayMode === 'labels' || tagDisplayMode === 'both';

            if (tagDisplayMode === 'icons') {
              if (!hasIcon || !iconName) return null;
              return (
                <div
                  key={name}
                  className={`${tagSizeConfig.boxSize} rounded bg-bg-secondary border border-border-default flex items-center justify-center shadow-sm`}
                  title={name}
                >
                  <ResolvedIcon name={iconName} size={tagSizeConfig.iconSize} className="text-text-secondary" />
                </div>
              );
            }

            // Label or both mode
            return (
              <div
                key={name}
                className={`${tagSizeConfig.padding} rounded bg-bg-secondary border border-border-default flex items-center gap-0.5 shadow-sm`}
                title={name}
              >
                {showIcon && iconName && <ResolvedIcon name={iconName} size={tagSizeConfig.iconSize} className="text-text-secondary" />}
                {showLabel && <span className={`${tagSizeConfig.fontSize} text-text-secondary whitespace-nowrap`}>{name}</span>}
              </div>
            );
          })}
          {tagsToDisplay.length > 4 && (
            <div
              className={`${tagSizeConfig.boxSize} rounded bg-bg-secondary border border-border-default flex items-center justify-center ${tagSizeConfig.fontSize} text-text-tertiary shadow-sm`}
              title={tagsToDisplay.slice(4).map(t => t.name).join(', ')}
            >
              +{tagsToDisplay.length - 4}
            </div>
          )}
        </div>
      )}

      {/* Property badge - shows filtered property value */}
      {badgeProperty && !anonymousMode && (
        <div
          className={`absolute -bottom-6 left-1/2 -translate-x-1/2 bg-bg-secondary border border-border-default rounded shadow-sm z-10 ${
            (badgeProperty.type === 'country' || isLikelyCountryCode(badgeProperty.value))
              ? 'px-1.5 py-0.5 text-lg'
              : 'px-2 py-0.5 text-xs text-text-secondary whitespace-nowrap'
          }`}
        >
          {(badgeProperty.type === 'country' || isLikelyCountryCode(badgeProperty.value))
            ? countryCodeToFlag(badgeProperty.value)
            : badgeProperty.value}
        </div>
      )}

      {/* Temporal navigator: events of this element at the instant/period, below the node */}
      {showEventLabel && activeEvents && (
        <TemporalEventsBadge
          elementId={element.id}
          summary={activeEvents}
          style={{ top: `calc(100% + ${(badgeProperty ? 28 : 6) + externalLabelReserve}px)` }}
        />
      )}

      {/* Displayed properties - shows selected properties below the element */}
      {displayedPropertyValues && displayedPropertyValues.length > 0 && !anonymousMode && (
        <div
          className="absolute left-1/2 -translate-x-1/2 flex flex-col items-center gap-1 z-10"
          style={{ top: `calc(100% + ${(badgeProperty ? 28 : 6) + externalLabelReserve + (showEventLabel ? EVENT_LABEL_HEIGHT : 0)}px)` }}
        >
          {displayedPropertyValues.slice(0, 3).map(({ key, value }) => {
            const isCountry = isLikelyCountryCode(value);
            const displayValue = value.length > 20 ? value.slice(0, 20) + '...' : value;
            return (
              <div
                key={key}
                className="px-1.5 py-0.5 bg-bg-tertiary border border-border-default rounded shadow-sm whitespace-nowrap"
                title={`${key}: ${value}`}
              >
                <span className="text-[10px] text-text-tertiary">{key}:</span>{' '}
                {isCountry ? (
                  <span className="text-base">{countryCodeToFlag(value)}</span>
                ) : (
                  <span className="text-[11px] text-text-secondary">{displayValue}</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Node body */}
      <div
        className={`
          relative w-full h-full
          flex flex-col items-center justify-center overflow-hidden
          ${SHAPE_CLASSES[element.visual.shape]}
          ${isSelected ? 'selection-ring' : 'node-shadow'}
        `}
        style={{
          backgroundColor: hasImage
            ? 'var(--color-bg-primary)'
            : getThemeAwareColor(element.visual.color, themeMode === 'dark'),
          // Border properties — ghosts always have dashed border
          borderWidth: element.visual.borderWidth ?? 2,
          borderStyle: isGhost ? 'dashed' : (element.visual.borderStyle ?? 'solid'),
          borderColor: imageOutline
            ? getThemeAwareColor(imageOutline, themeMode === 'dark')
            : themeMode === 'dark'
              ? getThemeAwareColor(element.visual.borderColor, true)
              : element.visual.borderColor,
          // Remote user selection/dragging ring - more prominent when dragging
          boxShadow: (() => {
            if (!remoteSelectors || remoteSelectors.length === 0) return undefined;
            const draggingUser = remoteSelectors.find(u => u.isDragging);
            if (draggingUser) {
              // Dragging: thicker ring with animation effect
              return `0 0 0 3px ${draggingUser.color}, 0 0 12px ${draggingUser.color}80`;
            }
            // Selection: subtle ring
            return `0 0 0 2px ${remoteSelectors[0].color}60, 0 0 0 4px ${remoteSelectors[0].color}`;
          })(),
        }}
      >
        {/* Ghost hatch overlay — diagonal stripes clipped by parent shape */}
        {isGhost && (
          <div
            className="absolute inset-0 z-10 pointer-events-none"
            style={{
              backgroundImage: `repeating-linear-gradient(-45deg, transparent, transparent 4px, ${themeMode === 'dark' ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.13)'} 4px, ${themeMode === 'dark' ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.13)'} 6px)`,
            }}
          />
        )}
        {shownIcon ? (
          /* Drawn as its icon: its name under it, outside (round shapes) or in a bar */
          (element.visual.shape === 'circle' || element.visual.shape === 'hexagon' || element.visual.shape === 'diamond') ? (
            <div
              className={`w-full h-full flex items-center justify-center ${isDiamond ? '-rotate-45' : ''}`}
              data-testid="element-icon"
            >
              <ResolvedIcon
                name={shownIcon}
                size={Math.round(Math.min(width, height) * (isDiamond ? 0.45 : 0.55))}
                style={{ color: elementIconColor(element, themeMode === 'dark') }}
              />
            </div>
          ) : (
            <div className="flex flex-col w-full h-full">
              <div className="flex-1 w-full flex items-center justify-center min-h-0" data-testid="element-icon">
                <ResolvedIcon
                  name={shownIcon}
                  size={Math.round(Math.max(12, Math.min(width, height - 18) * 0.6))}
                  style={{ color: elementIconColor(element, themeMode === 'dark') }}
                />
              </div>
              {mediaLabelBar}
            </div>
          )
        ) : isLoadingAsset ? (
          /* Loading state - asset expected but not yet loaded */
          <>
            <div className="flex-1 w-full flex flex-col items-center justify-center gap-1 bg-bg-secondary">
              {mediaProgress?.status === 'failed' ? (
                <span className="text-[11px] font-medium text-error">{t('status.error')}</span>
              ) : (
                <>
                  <Loader2 size={24} className="animate-spin text-text-tertiary" />
                  {mediaProgress && mediaProgress.totalSize > 0 && (
                    <span className="text-[10px] tabular-nums text-text-secondary font-medium">
                      {Math.min(100, Math.floor((mediaProgress.receivedSize / mediaProgress.totalSize) * 100))}%
                    </span>
                  )}
                </>
              )}
            </div>
            <div className="w-full px-1 py-0.5 bg-bg-secondary border-t border-border-default flex-shrink-0">
              <span
                className={`text-[10px] text-text-tertiary block text-center`}
              >
                {element.label || t('status.loading')}
              </span>
            </div>
          </>
        ) : hasThumbnail ? (
          /* Diamond: counter-rotate + scale √2 so content fills the rotated square */
          /* Circle/Hexagon: image fills the entire shape, label is rendered outside (below) */
          (element.visual.shape === 'circle' || element.visual.shape === 'hexagon' || element.visual.shape === 'diamond') ? (
            <div
              data-export-media
              className={`w-full h-full bg-cover bg-center ${element.visual.shape === 'diamond' ? '-rotate-45 scale-[1.414]' : ''}`}
              style={{
                backgroundImage: `url(${hideMedia ? thumbnail : (hdImageUrl || thumbnail)})`,
                backgroundColor: 'var(--color-bg-secondary)',
                filter: hideMedia ? 'blur(16px) grayscale(1)' : undefined,
                imageRendering: hideMedia ? 'pixelated' : undefined,
              }}
            />
          ) : (
          <div className="flex flex-col w-full h-full">
            {/* Thumbnail preview - using contain to show full image, pixelate+grayscale if hideMedia */}
            <div
              data-export-media
              className="flex-1 w-full bg-contain bg-center bg-no-repeat"
              style={{
                backgroundImage: `url(${hideMedia ? thumbnail : (hdImageUrl || thumbnail)})`,
                backgroundColor: 'var(--color-bg-secondary)',
                filter: hideMedia ? 'blur(16px) grayscale(1)' : undefined,
                imageRendering: hideMedia ? 'pixelated' : undefined,
              }}
            />
            {mediaLabelBar}
          </div>
          )
        ) : (
          /* Diamond shape content needs to be counter-rotated */
          <div
            className={`
              text-center overflow-hidden
              ${diamondTextBox ? '-rotate-45 flex-shrink-0' : 'px-2 w-full'}
            `}
            style={diamondTextBox ? { width: diamondTextBox.width, maxHeight: diamondTextBox.height } : undefined}
          >
            {isEditing ? (
              <input
                ref={inputRef}
                type="text"
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                onKeyDown={handleInputKeyDown}
                onBlur={handleInputBlur}
                className="w-full font-medium text-center bg-transparent border-none outline-none focus:ring-1 focus:ring-accent rounded nodrag nopan select-text"
                style={{
                  fontSize: labelFontSize,
                  color: isLightColor(getThemeAwareColor(element.visual.color, themeMode === 'dark'))
                    ? '#111827'
                    : '#ffffff',
                }}
              />
            ) : anonymousMode ? (
              <RedactedText
                text={element.label || t('empty.unnamed')}
                className={`font-medium leading-tight block`}
                style={{ fontSize: labelFontSize }}
              />
            ) : (
              <span
                className={`font-medium leading-tight block`}
                style={{
                  fontSize: labelFontSize,
                  color: isLightColor(getThemeAwareColor(element.visual.color, themeMode === 'dark'))
                    ? '#111827'
                    : '#ffffff',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  display: '-webkit-box',
                  WebkitLineClamp: labelMaxLines,
                  WebkitBoxOrient: 'vertical',
                  wordBreak: 'break-word',
                }}
              >
                {element.label || t('empty.unnamed')}
              </span>
            )}
          </div>
        )}
      </div>

      {/* External label for circle/hexagon/diamond with thumbnail — rendered outside the clipped node body.
          Diamond is `rotate-45`, so its bottom corner extends height*(√2-1)/2 below the wrapper bbox;
          shift the label past that overhang so the text never overlaps the diamond tip. */}
      {hasExternalLabel && (
        <div
          className="absolute left-1/2 -translate-x-1/2 max-w-[150%] text-center"
          style={{
            top: element.visual.shape === 'diamond'
              ? `calc(100% + ${(height * (Math.SQRT2 - 1)) / 2 + 4}px)`
              : 'calc(100% + 2px)',
          }}
        >
          {isEditing ? (
            <input
              ref={inputRef}
              type="text"
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onKeyDown={handleInputKeyDown}
              onBlur={handleInputBlur}
              className="w-full text-[10px] text-text-primary text-center bg-transparent border-none outline-none focus:ring-1 focus:ring-accent rounded nodrag nopan select-text"
            />
          ) : anonymousMode ? (
            <RedactedText
              text={element.label || t('empty.unnamed')}
              className={`text-[10px] block text-center`}
            />
          ) : (
            <span
              className={`text-[10px] text-text-primary block text-center`}
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                wordBreak: 'break-word',
              }}
            >
              {element.label || t('empty.unnamed')}
            </span>
          )}
        </div>
      )}
    </div>
  );
}


// Custom comparison for React.memo - only re-render when data actually changes
function arePropsEqual(prevProps: NodeProps, nextProps: NodeProps): boolean {
  const prevData = prevProps.data as ElementNodeData;
  const nextData = nextProps.data as ElementNodeData;

  // Compare essential props that affect rendering
  if (prevData.isSelected !== nextData.isSelected) return false;
  if (prevData.isDimmed !== nextData.isDimmed) return false;
  if (prevData.isHighlighted !== nextData.isHighlighted) return false;
  if (prevData.isFocused !== nextData.isFocused) return false;
  if (prevData.isGhost !== nextData.isGhost) return false;
  if (prevData.isEditing !== nextData.isEditing) return false;
  if (prevData.activeEvents !== nextData.activeEvents) return false;
  if (prevData.hasLinks !== nextData.hasLinks) return false;
  if (prevData.thumbnail !== nextData.thumbnail) return false;
  if (prevData.unresolvedCommentCount !== nextData.unresolvedCommentCount) return false;
  if (prevData.isLoadingAsset !== nextData.isLoadingAsset) return false;
  if (prevData.badgeProperty?.value !== nextData.badgeProperty?.value) return false;
  if (prevData.badgeProperty?.type !== nextData.badgeProperty?.type) return false;

  const prevRemote = prevData.remoteSelectors ?? [];
  const nextRemote = nextData.remoteSelectors ?? [];
  if (prevRemote.length !== nextRemote.length) return false;
  for (let i = 0; i < prevRemote.length; i++) {
    if (prevRemote[i].name !== nextRemote[i].name) return false;
    if (prevRemote[i].color !== nextRemote[i].color) return false;
    if (prevRemote[i].isDragging !== nextRemote[i].isDragging) return false;
  }

  // Compare display settings that affect rendering
  if (prevData.showConfidenceIndicator !== nextData.showConfidenceIndicator) return false;
  if (prevData.evaluationModel !== nextData.evaluationModel) return false;
  if (prevData.tagDisplayMode !== nextData.tagDisplayMode) return false;
  if (prevData.tagDisplaySize !== nextData.tagDisplaySize) return false;
  if (prevData.themeMode !== nextData.themeMode) return false;
  if (prevData.showTagIcon !== nextData.showTagIcon) return false;

  // Compare displayed properties (shallow array comparison)
  const prevProps2 = prevData.displayedPropertyValues ?? [];
  const nextProps2 = nextData.displayedPropertyValues ?? [];
  if (prevProps2.length !== nextProps2.length) return false;
  for (let i = 0; i < prevProps2.length; i++) {
    if (prevProps2[i].key !== nextProps2[i].key || prevProps2[i].value !== nextProps2[i].value) return false;
  }

  // Compare element properties that affect rendering
  const prevEl = prevData.element;
  const nextEl = nextData.element;
  if (prevEl.id !== nextEl.id) return false;
  if (prevEl.label !== nextEl.label) return false;
  if (prevEl.confidence !== nextEl.confidence) return false;
  if (prevEl.isPositionLocked !== nextEl.isPositionLocked) return false;
  if (formatEvaluation(prevEl.evaluation) !== formatEvaluation(nextEl.evaluation)
    || prevEl.evaluation?.scale !== nextEl.evaluation?.scale) return false;
  if (prevEl.visual.color !== nextEl.visual.color) return false;
  if (prevEl.visual.borderColor !== nextEl.visual.borderColor) return false;
  if (prevEl.visual.borderWidth !== nextEl.visual.borderWidth) return false;
  if (prevEl.visual.borderStyle !== nextEl.visual.borderStyle) return false;
  if (prevEl.visual.shape !== nextEl.visual.shape) return false;
  if (prevEl.visual.size !== nextEl.visual.size) return false;
  if (prevEl.visual.icon !== nextEl.visual.icon) return false;
  if (prevEl.visual.iconColor !== nextEl.visual.iconColor) return false;
  if (prevEl.visual.image !== nextEl.visual.image) return false;
  if (prevEl.visual.hideMedia !== nextEl.visual.hideMedia) return false;
  if (prevEl.visual.customWidth !== nextEl.visual.customWidth) return false;
  if (prevEl.visual.customHeight !== nextEl.visual.customHeight) return false;
  if (prevEl.visual.fontSize !== nextEl.visual.fontSize) return false;
  if (prevEl.assetIds?.length !== nextEl.assetIds?.length) return false;

  if (prevEl.tags?.length !== nextEl.tags?.length) return false;
  if (prevEl.tags && nextEl.tags) {
    for (let i = 0; i < prevEl.tags.length; i++) {
      if (prevEl.tags[i] !== nextEl.tags[i]) return false;
    }
  }

  return true;
}

/** Sketchy outline of each shape */
const SHAPE_CLASSES: Record<string, string> = {
  circle: 'sketchy-circle',
  square: 'sketchy-border',
  diamond: 'sketchy-border rotate-45',
  rectangle: 'sketchy-border',
  hexagon: 'sketchy-hexagon',
};

/**
 * Zoomed far out, a node is a few pixels tall: its label, tags, badges,
 * thumbnail and resizer are invisible but still cost DOM — the dominant
 * expense when the whole graph is on screen. Render the shape alone, with no
 * hook and no store subscription: at 10 000 nodes, the full component's
 * twenty hooks (six store subscriptions each) are what mounting costs.
 * Same footprint as the full render, so React Flow measures nothing new.
 */
function LowDetailElementNode({ data }: { data: ElementNodeData }) {
  const { element, isSelected, isDimmed, isHighlighted, isFocused, isGhost, thumbnail, hasLinks } = data;
  const dark = data.themeMode === 'dark';
  const hasMedia = (Boolean(thumbnail) && element.visual.hideMedia !== true) || displayedIcon(element, data.showTagIcon) !== null;
  const { width, height } = computeElementDimensions(
    element.visual,
    element.label || i18n.t('common:empty.unnamed'),
    hasMedia,
  );
  return (
    <div className={`relative ${isDimmed ? 'opacity-15' : 'opacity-100'} cursor-pointer`} style={{ width, height }}>
      {/* Kept by a filter or a query: a glow of constant on-screen reach
          (--zn-inv-zoom, set by the canvas) so the results stand out from
          afar (see .result-glow) */}
      {(isHighlighted || isFocused) && !isDimmed && (
        <div
          className="result-glow absolute rounded-full pointer-events-none"
          style={{
            left: '50%',
            top: '50%',
            // The element picked in the cycle list: twice the reach, in accent
            width: `calc(${Math.max(width, height)}px + ${isFocused ? 44 : 22}px * var(--zn-inv-zoom, 1))`,
            height: `calc(${Math.max(width, height)}px + ${isFocused ? 44 : 22}px * var(--zn-inv-zoom, 1))`,
            transform: 'translate(-50%, -50%)',
            // Each result glows in its own colour
            ['--glow-color' as string]: isFocused ? 'var(--color-accent)' : getThemeAwareColor(element.visual.color, dark),
          }}
        />
      )}
      {/* Selected: the shape grown by a ring of constant on-screen width,
          behind it (a box-shadow would be a fraction of a pixel this far out,
          and cut by the hexagon's clip-path). Same ring as the overview layer,
          so the selection stays in sight across the switch. */}
      {isSelected && (
        <div
          className={`absolute pointer-events-none ${SHAPE_CLASSES[element.visual.shape]}`}
          style={{ inset: 'calc(-3px * var(--zn-inv-zoom, 1))', backgroundColor: 'var(--color-accent)' }}
          data-testid="low-detail-selection"
        />
      )}
      <div
        className={`relative w-full h-full ${SHAPE_CLASSES[element.visual.shape]}`}
        style={{
          backgroundColor: getThemeAwareColor(element.visual.color, dark),
          borderWidth: element.visual.borderWidth ?? 2,
          borderStyle: isGhost ? 'dashed' : (element.visual.borderStyle ?? 'solid'),
          borderColor: dark ? getThemeAwareColor(element.visual.borderColor, true) : element.visual.borderColor,
        }}
      />
      {/* Handles exist only to anchor edges. Zoomed this far out, edges come
          without handle ids and attach to a node's first handle, so one
          centred handle replaces eight (see lowDetailHandles.ts). An unlinked
          node needs none. Link creation by dragging is impossible at this
          zoom anyway. */}
      {hasLinks && (
        <Handle
          type="source"
          position={Position.Top}
          id={LOW_DETAIL_HANDLE_ID}
          isConnectable={false}
          className="!opacity-0 !w-px !h-px !min-w-0 !min-h-0 !border-0"
          style={{ top: '50%', left: '50%' }}
        />
      )}
    </div>
  );
}

/**
 * Zoomed far out on a large board (set by the canvas). A context rather than
 * node data: switching only re-renders the mounted nodes, instead of
 * rebuilding every node object, which React Flow then re-adopts one by one.
 */
export const LowDetailContext = createContext(false);

/** Picks the rendering by level of detail. Only the context hook here: the two branches differ. */
function ElementNodeComponent(props: NodeProps) {
  const data = props.data as ElementNodeData;
  const isLowDetail = useContext(LowDetailContext);
  return isLowDetail && !data.isEditing
    ? <LowDetailElementNode data={data} />
    : <FullElementNode {...props} />;
}

// Memoize to prevent re-renders during drag of other nodes
export const ElementNode = memo(ElementNodeComponent, arePropsEqual);
