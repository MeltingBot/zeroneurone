/**
 * The dossier's imported mass (call records, extractions: importedData.ts) on
 * the canvas, read only, drawn on a <canvas> under React Flow's nodes: never
 * in the stores nor the Y.Doc. Only the visible area is read from the base
 * (massView.ts): each element when there are few, their density beyond.
 *
 * Two loops, outside React: a redraw on each frame the viewport moves, from
 * the last result (positions are in canvas units, a pan needs no query); a
 * query once the viewport has settled, when the view leaves the area fetched
 * or its scale changed. A reply overtaken by a later query is dropped.
 *
 * A short note says the mass is there, read only, and that search, filters
 * and analyses do not see it yet.
 *
 * Shift + drag draws React Flow's selection rectangle (styled in index.css):
 * on release, the elements of the mass inside it are listed in the side
 * panel (a zone of kind 'box', importedZone.ts), on the grid's positions or
 * on the coordinates of the geographic layout.
 */

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useStoreApi } from '@xyflow/react';
import { withLakeBase } from '../../../db/storageSelect';
import { PLANES, planeOf, pointIn, type DataLakeLayout } from '../../../services/dataLakePlanes';
import { computeLinksLayout, linksLayoutState, type LinksLayoutProgress, type StoredLayout } from '../../../services/dataLakeLinksLayout';
import { canvasExtent, fetchRect, frameServes, geoFrame, linkLabelsAmong, pairKey, queryMass, queryMassGeoLayout, type MassFrame, type Rect } from '../../../services/massView';
import { DATALAKE_MIN_ZOOM, project } from '../../../services/massGeoLayout';
import { viewportFor } from '../../../services/massImport';

import { onDossierMassEdited, useDossierMassCounts } from '../../../hooks/useDossierMass';
import { clampPixelRatio, registerExportLayer } from '../overview/exportLayers';
import { useDossierStore, useTabStore, useUIStore, useViewStore } from '../../../stores';
import { boxZone, zonePage, type Ring, type ZoneCursor } from '../../../services/dataLakeZone';
import { ADD_LIMIT } from '../../../services/dataLakeRows';
import { useImportedZone } from '../../../services/importedZone';
import { useImportedFocus } from '../../../services/importedFocus';
import { tagColorOf } from '../../../services/dataLakeColors';
import { lakeTags } from '../../../services/dataLakeFields';
import { isMissingTagIndex, syncTagIndexes, tagSpaceOf, type TagIndex } from '../../../services/dataLakeTagDensity';

import { chosenIndexes, useDataLakeTagFilter, wantedTags } from '../../../services/dataLakeTagFilter';
import { DataLakeTagSelect } from '../../panels/DataLakeTagSelect';
import { useTagSetStore } from '../../../stores/tagSetStore';
import { importedIdOf } from '../../../services/importedPromotion';
import { referentialOfLake, targetOfLake } from '../../../utils/dataLakeTarget';
import { LakeBusy } from '../../datalake/LakeBusy';
import { IMPORTED_ELEMENTS } from '../../../db/importedData';
import { segmentDistance2, setMassLinkPicker, type MassLinkPick } from '../../../services/massLinkPick';
import { useDataLakePick } from '../../../services/dataLakePick';
import { overlaySetSource, useDataLakeOverlay, type DataLakeOverlay } from '../../../services/dataLakeOverlay';
import { formatTime } from '../../../utils/dayStamp';
import { withIdSet } from '../../../services/dataLakeIdSet';
import { X } from 'lucide-react';
import { ProgressRing } from '../../common/ProgressRing';
import { useTagColorsKey } from '../../../hooks/useTagColor';

/** Tag indexes made again after a read found one missing, at most per view of the DataLake. */
const TAG_RESYNC_MAX = 3;

/** A selection rectangle narrower or lower than this, in screen pixels, selects nothing (a Shift + click that moved). */
const MIN_BOX_PX = 3;
/** Wait after the last viewport change before querying, in ms. */
const SETTLE_MS = 120;
type Cells = Extract<MassFrame, { kind: 'density' }>;

/** A density frame's non-empty cells, shaded by steps on a log scale (2 and 3 elements look the same, 2 and 200 do not); their number. */
function fillCells(ctx: CanvasRenderingContext2D, f: Cells, colorOf: (k: number) => string): number {
  const x0 = f.colX ? f.colX[0] : f.rect.minX;
  const cw = ((f.colX ? f.colX[1] : f.rect.maxX) - x0) / f.cols;
  const ch = (f.rect.maxY - f.rect.minY) / f.rows;
  // A row's top and height: even cuts, or the projected edges of the geographic layout
  const rowTop = (j: number) => (f.rowY ? f.rowY[j + 1]! : f.rect.minY + j * ch);
  const rowHeight = (j: number) => (f.rowY ? f.rowY[j]! - f.rowY[j + 1]! : ch);
  const top = Math.max(1, Math.ceil(Math.log2(f.max + 1)));
  let drawn = 0;
  for (let j = 0; j < f.rows; j++) {
    for (let i = 0; i < f.cols; i++) {
      const n = f.counts[j * f.cols + i]!;
      if (n === 0) continue;
      ctx.fillStyle = colorOf(j * f.cols + i);
      ctx.globalAlpha = 0.08 + (0.42 * Math.ceil(Math.log2(n + 1))) / top;
      ctx.fillRect(x0 + i * cw, rowTop(j), cw, rowHeight(j));
      drawn++;
    }
  }
  ctx.globalAlpha = 1;
  return drawn;
}

/** What the DataLake puts forward in the view (a query's answer, the navigator's window): its cells, or its elements and links. */
interface Shown {
  on: boolean;
  cells: Cells | null;
  x: Float64Array;
  y: Float64Array;
  labels: string[];
  a: Int32Array;
  b: Int32Array;
}
const NOTHING_SHOWN = { cells: null, x: new Float64Array(0), y: new Float64Array(0), labels: [] as string[], a: new Int32Array(0), b: new Int32Array(0) };

/** A frame of what is put forward, its links those it brings (`pairs`, ends' ids) between elements of the frame. */
function shownOf(frame: MassFrame, pairs: readonly [string, string][]): Shown {
  if (frame.kind === 'density') return { on: true, ...NOTHING_SHOWN, cells: frame };
  const index = new Map(frame.ids.map((id, i) => [id, i]));
  const kept = pairs.flatMap(([f, t]) => {
    const i = index.get(f);
    const j = index.get(t);
    return i === undefined || j === undefined ? [] : [[i, j] as const];
  });
  return { on: true, cells: null, x: frame.x, y: frame.y, labels: frame.labels, a: Int32Array.from(kept, (p) => p[0]), b: Int32Array.from(kept, (p) => p[1]) };
}
/** Labels drawn up to this many elements, from this zoom. */
const LABEL_LIMIT = 1500;
const LABEL_ZOOM = 0.8;

type Placed = { id: string; p: { x: number; y: number }; label: string };

/** Where elements of the mass sit in a layout: on the grid or the links layout, or projected from their coordinates. */
async function readPlaces(dossierId: string, ids: string[], layout: DataLakeLayout): Promise<Placed[] | null> {
  const plane = planeOf(layout);
  const read = await withLakeBase(dossierId, async (base) => {
    const docs: (Record<string, unknown> | null)[] = [];
    const places: (Record<string, unknown> | null)[] = [];
    // By batches: what a query found may be hundreds of thousands
    for (let i = 0; i < ids.length; i += 20_000) {
      const part = ids.slice(i, i + 20_000);
      const d = (await base.getMany(IMPORTED_ELEMENTS, part)) as (Record<string, unknown> | null)[];
      docs.push(...d);
      // The links layout: their places in its own collection
      places.push(...(layout !== 'geo' && !PLANES[plane].elements ? ((await base.getMany(PLANES[plane].collection, part)) as (Record<string, unknown> | null)[]) : d));
    }
    return { docs, places };
  });
  if (!read) return null;
  return read.docs.flatMap((d, i) => {
    if (!d) return [];
    const g = d.geo as { lat: number; lng: number } | undefined;
    const at = read.places[i] as Record<string, unknown> | null;
    const p = layout === 'geo' ? (g ? project(g.lng, g.lat) : null) : at ? pointIn(at, plane) : null;
    const id = String(d.id);
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? [{ id, p, label: typeof d.label === 'string' ? d.label : id }] : [];
  });
}

interface Colors {
  dot: string;
  link: string;
  density: string;
  label: string;
  /** Elements already carried to the working graph */
  carried: string;
  ring: string;
  /** Points picked by Ctrl + click */
  picked: string;
}

interface MassLayerProps {
  /** The key of the DataLake drawn (lakeKey): the dossier's id, or a referential's key */
  dossierId: string | undefined;
  themeMode: string;
  /** Where its settings go (layout, tag, the layout's progress): the canvas toolbar, as the other views' */
  toolbarSlot: HTMLElement | null;
  /** Drawn outside a dossier (a shared DataLake's page): no working graph to carry to, no points picked, a rectangle always listed */
  standalone?: boolean;
}

function MassLayerComponent({ dossierId, themeMode, toolbarSlot, standalone = false }: MassLayerProps) {
  const { t } = useTranslation('pages');
  const store = useStoreApi();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // The elements and links, without waiting for the count of those on the map (the layouts' list needs only whether some are)
  const size = useDossierMassCounts(dossierId);
  const geoPlaced = size?.geo ?? false;
  const geoPlacedRef = useRef(geoPlaced);
  useEffect(() => {
    geoPlacedRef.current = geoPlaced;
  });
  // The import grid, or where the coordinates place each element (massGeoLayout.ts)
  const layout = useTabStore((s) => s.dataLakeLayout);
  const setLayout = useTabStore((s) => s.setDataLakeLayout);
  /** Where the view stood in each layout, to come back to it */
  const viewsRef = useRef<Partial<Record<DataLakeLayout, { x: number; y: number; zoom: number }>>>({});
  const colorsRef = useRef<Colors>({ dot: '#6b6b6b', link: '#b5b5b5', density: '#6b6b6b', label: '#8a8a8a', carried: '#c2410c', ring: '#ffffff', picked: '#111827' });
  /** Where the elements carried to the working graph sit in the mass (read from the base) */
  const pickedRef = useRef<{ x: Float64Array; y: Float64Array; labels: string[] }>({ x: new Float64Array(0), y: new Float64Array(0), labels: [] });
  /** The link shown (a plugin locating a message): its ends' places, drawn between them */
  const linkShownRef = useRef<{ id: string; a: { x: number; y: number }; b: { x: number; y: number }; text: string } | null>(null);
  /** The DataLake's navigator on (the rest faded), and the elements active over its window with the links dated in it */
  const temporalRef = useRef<Shown>({ on: false, ...NOTHING_SHOWN });
  /** What is put forward (dataLakeOverlay.ts), and its read for the view shown (set by the layer's effect) */
  const overlayRef = useRef<DataLakeOverlay>({ on: false, ids: null, pairs: [], key: '', query: null });
  const refetchOverlayRef = useRef<() => void>(() => {});
  const carriedRef = useRef<{ ids: Set<string>; x: Float64Array; y: Float64Array; labels: string[] }>({ ids: new Set(), x: new Float64Array(0), y: new Float64Array(0), labels: [] });
  // Ids of the mass already carried to the working graph (their copies keep the id of their origin)
  const elements = useDossierStore((s) => s.elements);
  const carriedKey = useMemo(() => {
    const ids: string[] = [];
    if (standalone) return '';
    // The copies of this DataLake only: a referential's rows and the dossier's may share ids
    const from = targetOfLake(dossierId ?? '');
    for (const el of elements) {
      const id = importedIdOf(el, from);
      if (id !== null) ids.push(id);
    }
    return ids.sort().join('\u0000');
  }, [elements, dossierId, standalone]);
  /** Redraw of the running layer, for the theme effect. */
  const redrawRef = useRef<() => void>(() => {});

  // The links layout: computed on demand only (the analyst's choice), then out of date when the DataLake
  // changes, said with a button to compute it again (never by itself)
  // The same for the islands (dataLakeIslands.ts): each stored layout its state
  const [linksState, setLinksState] = useState<{ size: unknown; state: Record<StoredLayout, 'none' | 'stale' | 'ready'> } | null>(null);
  const [computing, setComputing] = useState<LinksLayoutProgress | null>(null);
  const [linksFailed, setLinksFailed] = useState<string | null>(null);
  /** Bumped once a layout was written: the layer reads its places again */
  const [laidOut, setLaidOut] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const hasLinks = !!size && size.links > 0;
  useEffect(() => {
    if (!size || !dossierId || size.links === 0) return;
    let cancelled = false;
    void withLakeBase(dossierId, async (base) => ({ links: await linksLayoutState(base, 'links'), islands: await linksLayoutState(base, 'islands') }))
      .then((state) => {
        if (!cancelled) setLinksState({ size, state: state ?? { links: 'none', islands: 'none' } });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [size, dossierId, laidOut]);
  const statesNow = linksState && linksState.size === size ? linksState.state : null;
  /** The stored layout shown (links, islands), null for the grid and the map's */
  const stored: StoredLayout | null = layout === 'links' || layout === 'islands' ? layout : null;
  const linksStateNow = stored && statesNow ? statesNow[stored] : null;
  // No links any more (a DataLake emptied, or replaced): back on the grid
  useEffect(() => {
    if ((layout === 'links' || layout === 'islands') && size && size.links === 0) setLayout('grid');
  }, [layout, size, setLayout]);
  useEffect(() => () => abortRef.current?.abort(), []);

  // The coloured tags of the DataLake, each with an index of its own positions in the layout shown, for
  // the colour of the density cells (built the first time, once per tag: a read of the whole DataLake)
  const tagColorsKey = useTagColorsKey();
  const [syncedIndexes, setTagIndexes] = useState<TagIndex[]>([]);
  const filterTags = useDataLakeTagFilter((s) => s.tags);
  // A tag index found missing on a read: the indexes made again (and the list given anew, read again)
  const [tagResync, setTagResync] = useState(0);
  const resyncedRef = useRef(0);
  // The layout just changed: the list of the one before is not read in this one (until its own is made)
  const tagIndexes = useMemo(() => syncedIndexes.filter((x) => x.space === tagSpaceOf(layout)), [syncedIndexes, layout]);
  useEffect(() => {
    if (!size || !dossierId) return;
    let cancelled = false;
    const space = tagSpaceOf(layout);
    void lakeTags(dossierId).then((tags) => withLakeBase(dossierId, (base) => {
      // The tag chosen and the last ones first, then the coloured ones (TAG_INDEX_MAX in all)
      const wanted = wantedTags(tags, tagColorOf);
      return syncTagIndexes(base, space, wanted);
    }))
      .then((found) => {
        if (cancelled || !found) return;
        // After a resync, a new list even when the same: the read that failed is asked again
        const forced = resyncedRef.current !== tagResync;
        resyncedRef.current = tagResync;
        setTagIndexes((prev) => (!forced && JSON.stringify(prev) === JSON.stringify(found) ? prev : found));
      })
      .catch((err) => console.warn('[ZN] DataLake tag colours not indexed', err));
    return () => {
      cancelled = true;
    };
  }, [size, dossierId, layout, tagColorsKey, filterTags, laidOut, tagResync]);

  /** The view framed on a layout's elements (the first time it is shown) */
  const frameOn = (next: DataLakeLayout): Promise<void> => {
    if (!dossierId) return Promise.resolve();
    const { width, height } = store.getState();
    // Geographic: every element when they fit, else where they are densest (sites overseas would leave the view empty)
    return withLakeBase(dossierId, (base) => (next === 'geo' ? geoFrame(base, width, height, DATALAKE_MIN_ZOOM) : canvasExtent(base, planeOf(next)))).then((rect) => {
      if (!rect) return;
      useViewStore.getState().requestViewportChange(viewportFor(rect, width, height, DATALAKE_MIN_ZOOM));
    }).catch(() => {});
  };

  // Opened without a view of its own (the first time in this dossier): framed on the mass, as « fit » does;
  // not when an element is asked at once (it is flown to). Declared before the layer's effect, which reads
  // framingRef: while the first framing runs, the layer reads nothing of the view not framed yet.
  const framedRef = useRef<string | null>(null);
  const framingRef = useRef<Promise<void> | null>(null);
  useEffect(() => {
    if (!dossierId || !size || framedRef.current === dossierId) return;
    framedRef.current = dossierId;
    if (useTabStore.getState().dataLakeViewport !== null || useImportedFocus.getState().flyTo !== null) return;
    // On a page of its own, a row already shown in the panel: flown to, not framed over
    if (standalone && useImportedFocus.getState().current !== null) return;
    const framing: Promise<void> = frameOn(layout).finally(() => {
      if (framingRef.current === framing) framingRef.current = null;
    });
    framingRef.current = framing;
    // Once per dossier, when its mass is known
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dossierId, size]);

  /** The read of the view in flight, shared by the runs of the layer's effect (it is run again when its inputs change, often with the same view) */
  const readingRef = useRef<{ key: string; promise: Promise<MassFrame | null> } | null>(null);

  // The layer itself, while the dossier has a mass: queries and redraws, outside React
  useEffect(() => {
    if (!size || !dossierId) return;
    let held: { frame: MassFrame; zoom: number } | null = null;
    let seq = 0;
    let raf = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let exportRatio: number | null = null;
    let closed = false;
    // Labels of the links between the elements of the frame held (read once its links are labelled on screen)
    let linkLabels: { frame: MassFrame; map: Map<string, string> | null } | null = null;
    // What the DataLake puts forward, read for the view as the mass is, through a set of its ids kept in the base
    let overlayHeld: { frame: MassFrame; zoom: number; key: string } | null = null;
    let overlaySeq = 0;

    const view = (): { rect: Rect; zoom: number } => {
      const { transform, width, height } = store.getState();
      const [x, y, zoom] = transform;
      return { rect: { minX: -x / zoom, minY: -y / zoom, maxX: (width - x) / zoom, maxY: (height - y) / zoom }, zoom };
    };

    const draw = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const t0 = performance.now();
      const { transform, width, height } = store.getState();
      const ratio = exportRatio ?? (window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (!held) return;
      const [tx, ty, zoom] = transform;
      // Screen pixel = canvas unit × zoom + translation, at the device ratio
      ctx.setTransform(ratio * zoom, 0, 0, ratio * zoom, ratio * tx, ratio * ty);
      const c = colorsRef.current;
      const f = held.frame;
      // Redaction (anonymous mode): names masked, as on the graph
      const anonymous = useUIStore.getState().anonymousMode;
      const redact = (label: string) => (anonymous ? '█'.repeat(Math.min(12, Math.max(3, label.length))) : label);
      let drawn = 0;
      if (f.kind === 'density') {
        // The colour of the tag holding most of the cell, grey otherwise
        drawn = fillCells(ctx, f, (k) => f.colors?.[k] ?? c.density);
        canvas.dataset.massColoredCells = String(f.colors ? f.colors.filter((x) => x !== null).length : 0);
      } else {
        if (f.links) {
          ctx.strokeStyle = c.link;
          ctx.lineWidth = 1 / zoom;
          ctx.beginPath();
          for (let k = 0; k < f.links.a.length; k++) {
            const a = f.links.a[k]!;
            const b = f.links.b[k]!;
            ctx.moveTo(f.x[a]!, f.y[a]!);
            ctx.lineTo(f.x[b]!, f.y[b]!);
          }
          ctx.stroke();
        }
        const r = Math.max(2, Math.min(7, 8 * zoom)) / zoom;
        // One path per colour: the tag's (its TagSet), grey without
        const byColor = new Map<string, number[]>();
        for (let i = 0; i < f.ids.length; i++) {
          const color = tagColorOf(f.tags[i]) ?? c.dot;
          const list = byColor.get(color);
          if (list) list.push(i);
          else byColor.set(color, [i]);
        }
        canvas.dataset.massColors = [...byColor.keys()].join(' ');
        for (const [color, list] of byColor) {
          ctx.fillStyle = color;
          ctx.beginPath();
          for (const i of list) {
            ctx.moveTo(f.x[i]! + r, f.y[i]!);
            ctx.arc(f.x[i]!, f.y[i]!, r, 0, 2 * Math.PI);
          }
          ctx.fill();
        }
        drawn = f.ids.length;
        if (zoom >= LABEL_ZOOM) {
          // Labels of the points on screen only: the frame held may cover far more (read wider, or
          // before a zoom in), and their number is what LABEL_LIMIT bounds
          const minX = -tx / zoom;
          const minY = -ty / zoom;
          const maxX = minX + width / zoom;
          const maxY = minY + height / zoom;
          const shown: number[] = [];
          for (let i = 0; i < f.ids.length && shown.length <= LABEL_LIMIT; i++) {
            const x = f.x[i]!;
            const y = f.y[i]!;
            if (x >= minX && x <= maxX && y >= minY && y <= maxY) shown.push(i);
          }
          if (shown.length <= LABEL_LIMIT) {
            ctx.fillStyle = c.label;
            ctx.font = `${11 / zoom}px system-ui, sans-serif`;
            ctx.textBaseline = 'middle';
            // Points at one place (antennas of a support): one label, « (+n) » for the others
            const atPlace = new Map<string, { i: number; n: number }>();
            for (const i of shown) {
              const key = `${f.x[i]}|${f.y[i]}`;
              const seen = atPlace.get(key);
              if (seen) seen.n++;
              else atPlace.set(key, { i, n: 1 });
            }
            // A label over one already written is left out (screen boxes, in a grid of cells)
            const CELL = 32;
            const taken = new Map<string, { x0: number; y0: number; x1: number; y1: number }[]>();
            const cellsOf = (b: { x0: number; y0: number; x1: number; y1: number }) => {
              const out: string[] = [];
              for (let cx = Math.floor(b.x0 / CELL); cx <= Math.floor(b.x1 / CELL); cx++) for (let cy = Math.floor(b.y0 / CELL); cy <= Math.floor(b.y1 / CELL); cy++) out.push(`${cx}|${cy}`);
              return out;
            };
            // The elements carried to the working graph get their label with their ring, on top (once)
            const carriedIds = carriedRef.current.ids;
            for (const { i, n } of atPlace.values()) {
              if (carriedIds.has(f.ids[i]!)) continue;
              const name = redact(f.labels[i]!);
              const text = n > 1 ? `${name} (+${n - 1})` : name;
              const lx = f.x[i]! + 2 * r;
              const sx = lx * zoom + tx;
              const sy = f.y[i]! * zoom + ty;
              const b = { x0: sx, y0: sy - 7, x1: sx + ctx.measureText(text).width * zoom, y1: sy + 7 };
              const cells = cellsOf(b);
              if (cells.some((k) => taken.get(k)?.some((o) => o.x0 < b.x1 && b.x0 < o.x1 && o.y0 < b.y1 && b.y0 < o.y1))) continue;
              for (const k of cells) (taken.get(k) ?? taken.set(k, []).get(k)!).push(b);
              ctx.fillText(text, lx, f.y[i]!);
            }
            // The links on screen: their label in their middle, read once for the frame held
            if (f.links && f.links.a.length > 0) {
              const onScreen: number[] = [];
              for (let k = 0; k < f.links.a.length && onScreen.length <= LABEL_LIMIT; k++) {
                const mx = (f.x[f.links.a[k]!]! + f.x[f.links.b[k]!]!) / 2;
                const my = (f.y[f.links.a[k]!]! + f.y[f.links.b[k]!]!) / 2;
                if (mx >= minX && mx <= maxX && my >= minY && my <= maxY) onScreen.push(k);
              }
              if (onScreen.length > 0 && onScreen.length <= LABEL_LIMIT) {
                if (linkLabels?.frame !== f) {
                  const frame = f;
                  linkLabels = { frame, map: null };
                  const ids = [...new Set(onScreen.flatMap((k) => [frame.ids[frame.links!.a[k]!]!, frame.ids[frame.links!.b[k]!]!]))];
                  void withLakeBase(dossierId, (base) => linkLabelsAmong(base, ids))
                    .then((map) => {
                      if (closed || linkLabels?.frame !== frame) return;
                      linkLabels = { frame, map: map ?? new Map() };
                      scheduleDraw();
                    })
                    .catch(() => {});
                }
                const map = linkLabels.map;
                if (map) {
                  ctx.textAlign = 'center';
                  let written = 0;
                  for (const k of onScreen) {
                    const text = map.get(pairKey(f.ids[f.links.a[k]!]!, f.ids[f.links.b[k]!]!));
                    if (!text) continue;
                    const mx = (f.x[f.links.a[k]!]! + f.x[f.links.b[k]!]!) / 2;
                    const my = (f.y[f.links.a[k]!]! + f.y[f.links.b[k]!]!) / 2;
                    const w = ctx.measureText(text).width * zoom;
                    const sx = mx * zoom + tx;
                    const sy = my * zoom + ty;
                    const b = { x0: sx - w / 2, y0: sy - 7, x1: sx + w / 2, y1: sy + 7 };
                    const cells = cellsOf(b);
                    if (cells.some((key) => taken.get(key)?.some((o) => o.x0 < b.x1 && b.x0 < o.x1 && o.y0 < b.y1 && b.y0 < o.y1))) continue;
                    for (const key of cells) (taken.get(key) ?? taken.set(key, []).get(key)!).push(b);
                    ctx.fillText(text, mx, my);
                    written++;
                  }
                  ctx.textAlign = 'start';
                  canvas.dataset.massLinkLabels = String(written);
                }
              }
            }
          }
          canvas.dataset.massLabels = String(shown.length <= LABEL_LIMIT ? shown.length : 0);
        } else {
          canvas.dataset.massLabels = '0';
        }
      }
      // The DataLake's navigator: the rest faded, the elements active over its window drawn on top,
      // with the links dated in it
      const temporal = temporalRef.current;
      if (temporal.on) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 0.8;
        ctx.fillStyle = c.ring;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.restore();
        ctx.globalAlpha = 1;
        if (temporal.cells) fillCells(ctx, temporal.cells, () => c.dot);
        if (temporal.a.length > 0) {
          ctx.lineWidth = 1 / zoom;
          ctx.strokeStyle = c.link;
          ctx.beginPath();
          for (let k = 0; k < temporal.a.length; k++) {
            const i = temporal.a[k]!;
            const j = temporal.b[k]!;
            ctx.moveTo(temporal.x[i]!, temporal.y[i]!);
            ctx.lineTo(temporal.x[j]!, temporal.y[j]!);
          }
          ctx.stroke();
        }
        const rt = Math.max(2, Math.min(7, 8 * zoom)) / zoom;
        ctx.fillStyle = c.dot;
        ctx.beginPath();
        for (let i = 0; i < temporal.x.length; i++) {
          if (!Number.isFinite(temporal.x[i]!) || !Number.isFinite(temporal.y[i]!)) continue;
          ctx.moveTo(temporal.x[i]! + rt, temporal.y[i]!);
          ctx.arc(temporal.x[i]!, temporal.y[i]!, rt, 0, 2 * Math.PI);
        }
        ctx.fill();
        if (zoom >= LABEL_ZOOM && temporal.x.length <= LABEL_LIMIT) {
          ctx.fillStyle = c.label;
          ctx.font = `${11 / zoom}px system-ui, sans-serif`;
          ctx.textBaseline = 'middle';
          for (let i = 0; i < temporal.x.length; i++) ctx.fillText(redact(temporal.labels[i]!), temporal.x[i]! + 2 * rt, temporal.y[i]!);
        }
        canvas.dataset.massActive = String(temporal.cells ? temporal.cells.total : temporal.x.length);
        canvas.dataset.massActiveMode = temporal.cells ? 'density' : 'detail';
      } else delete canvas.dataset.massActive;
      // The link shown: a thick accent line between its ends, over the others
      const shownLink = linkShownRef.current;
      if (shownLink) {
        ctx.globalAlpha = 1;
        ctx.lineWidth = 3 / zoom;
        ctx.strokeStyle = c.carried;
        ctx.beginPath();
        ctx.moveTo(shownLink.a.x, shownLink.a.y);
        ctx.lineTo(shownLink.b.x, shownLink.b.y);
        ctx.stroke();
        // Its label and hour in its middle
        if (shownLink.text) {
          ctx.font = `600 ${12 / zoom}px system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.lineWidth = 3 / zoom;
          ctx.strokeStyle = c.ring;
          ctx.fillStyle = c.picked;
          const mx = (shownLink.a.x + shownLink.b.x) / 2;
          const my = (shownLink.a.y + shownLink.b.y) / 2 - 6 / zoom;
          const text = redact(shownLink.text);
          ctx.strokeText(text, mx, my);
          ctx.fillText(text, mx, my);
          ctx.textAlign = 'start';
        }
        canvas.dataset.massCurrentLink = shownLink.id;
      } else delete canvas.dataset.massCurrentLink;
      // The element the side panel shows: ringed in the accent colour
      const current = useImportedFocus.getState().current;
      if (current !== null && f.kind !== 'density') {
        const i = f.ids.indexOf(current);
        if (i >= 0) {
          const rs = Math.max(5, Math.min(11, 12 * zoom)) / zoom;
          ctx.globalAlpha = 1;
          ctx.lineWidth = 2.5 / zoom;
          ctx.strokeStyle = c.carried;
          ctx.beginPath();
          ctx.arc(f.x[i]!, f.y[i]!, rs, 0, 2 * Math.PI);
          ctx.stroke();
          canvas.dataset.massCurrent = current;
        } else delete canvas.dataset.massCurrent;
      } else delete canvas.dataset.massCurrent;
      // The elements carried to the working graph, on top, whatever the scale
      const carried = carriedRef.current;
      if (carried.x.length > 0) {
        const rc = Math.max(3, Math.min(8, 9 * zoom)) / zoom;
        ctx.lineWidth = 2 / zoom;
        ctx.strokeStyle = c.ring;
        ctx.fillStyle = c.carried;
        ctx.beginPath();
        for (let i = 0; i < carried.x.length; i++) {
          ctx.moveTo(carried.x[i]! + rc, carried.y[i]!);
          ctx.arc(carried.x[i]!, carried.y[i]!, rc, 0, 2 * Math.PI);
        }
        ctx.fill();
        ctx.stroke();
        if (zoom >= LABEL_ZOOM) {
          ctx.fillStyle = c.label;
          ctx.font = `${11 / zoom}px system-ui, sans-serif`;
          ctx.textBaseline = 'middle';
          for (let i = 0; i < carried.x.length; i++) ctx.fillText(redact(carried.labels[i]!), carried.x[i]! + 2 * rc, carried.y[i]!);
        }
      }
      canvas.dataset.massCarried = String(carried.x.length);
      // The points picked by Ctrl + click, on top of everything, whatever the scale: an accent ring
      // (the carried ones are filled) haloed in the background's colour, the same size on screen,
      // and their name in the text's colour (readable in both themes)
      const picked = pickedRef.current;
      if (picked.x.length > 0) {
        const rp = 9 / zoom;
        ctx.globalAlpha = 1;
        for (const [color, width] of [[c.ring, 5], [c.carried, 2.5]] as const) {
          ctx.lineWidth = width / zoom;
          ctx.strokeStyle = color;
          ctx.beginPath();
          for (let i = 0; i < picked.x.length; i++) {
            ctx.moveTo(picked.x[i]! + rp, picked.y[i]!);
            ctx.arc(picked.x[i]!, picked.y[i]!, rp, 0, 2 * Math.PI);
          }
          ctx.stroke();
        }
        ctx.font = `600 ${11 / zoom}px system-ui, sans-serif`;
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 3 / zoom;
        ctx.strokeStyle = c.ring;
        ctx.fillStyle = c.picked;
        for (let i = 0; i < picked.x.length; i++) {
          const text = redact(picked.labels[i]!);
          ctx.strokeText(text, picked.x[i]! + rp + 4 / zoom, picked.y[i]!);
          ctx.fillText(text, picked.x[i]! + rp + 4 / zoom, picked.y[i]!);
        }
      }
      canvas.dataset.massPicked = String(picked.x.length);
      // The rectangle drawn, listed in the panel (too many to be picked): kept on the view while listed
      const zone = useImportedZone.getState().zone;
      const zoneSpace = layout === 'geo' ? 'geo' : layout === 'grid' ? 'canvas' : layout;
      if (zone && zone.kind === 'box' && zone.dossierId === dossierId && zone.space === zoneSpace) {
        const pts = zone.ring.map(([a, b]) => (zone.space === 'geo' ? project(a, b) : { x: a, y: b }));
        ctx.globalAlpha = 1;
        ctx.setLineDash([6 / zoom, 4 / zoom]);
        ctx.lineWidth = 1.5 / zoom;
        ctx.strokeStyle = c.carried;
        ctx.beginPath();
        pts.forEach((pt, k) => (k === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
        ctx.closePath();
        ctx.stroke();
        ctx.setLineDash([]);
        canvas.dataset.massZone = String(zone.id);
      } else delete canvas.dataset.massZone;
      canvas.dataset.massRedacted = anonymous ? '1' : '0';
      // Read by the e2e bench
      canvas.dataset.massMode = f.kind;
      canvas.dataset.massLayout = layout;
      canvas.dataset.massDrawn = String(drawn);
      canvas.dataset.massDrawMs = (performance.now() - t0).toFixed(1);
    };

    const scheduleDraw = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        draw();
      });
    };

    // Kept to some tags: their own indexes, once all built (nothing drawn before)
    const only = chosenIndexes(filterTags, tagIndexes);
    const fetchOverlay = async () => {
      const o = overlayRef.current;
      const ids = o.ids;
      if (!o.on || !ids || ids.length === 0) return;
      const { rect, zoom } = view();
      if (overlayHeld && overlayHeld.key === o.key && frameServes(overlayHeld.frame, rect, zoom, overlayHeld.zoom)) return;
      const mine = ++overlaySeq;
      try {
        const frame = await withLakeBase(dossierId, (base) =>
          withIdSet(base, o.key, overlaySetSource(base, o), (set) => (layout === 'geo' ? queryMassGeoLayout(base, fetchRect(rect), zoom, [], undefined, set) : queryMass(base, fetchRect(rect), zoom, [], undefined, planeOf(layout), set))),
        );
        if (closed || mine !== overlaySeq || frame === null || overlayRef.current.key !== o.key) return;
        overlayHeld = { frame, zoom, key: o.key };
        temporalRef.current = shownOf(frame, o.pairs);
        scheduleDraw();
      } catch (err) {
        console.warn('[ZN] DataLake answer not read', err);
      }
    };

    const fetchNow = async () => {
      void fetchOverlay();
      if (only === null) return;
      const { rect, zoom } = view();
      if (held && frameServes(held.frame, rect, zoom, held.zoom)) return;
      const mine = ++seq;
      const t0 = performance.now();
      try {
        const wanted = fetchRect(rect);
        // The same read already in flight (an earlier run of this effect): waited for, not asked again
        const key = [dossierId, layout, laidOut, wanted.minX, wanted.minY, wanted.maxX, wanted.maxY, zoom, tagIndexes.map((x) => x.name).join(','), only?.map((x) => x.name).join(',') ?? ''].join('\u0000');
        let reading = readingRef.current;
        if (reading?.key !== key) {
          const promise = withLakeBase(dossierId, (base) => (layout === 'geo' ? queryMassGeoLayout(base, wanted, zoom, tagIndexes, only) : queryMass(base, wanted, zoom, tagIndexes, only, planeOf(layout))));
          reading = { key, promise };
          readingRef.current = reading;
          const settled = () => {
            if (readingRef.current === reading) readingRef.current = null;
          };
          promise.then(settled, settled);
        }
        const frame = await reading.promise;
        if (closed || mine !== seq || frame === null) return;
        held = { frame, zoom };
        const canvas = canvasRef.current;
        if (canvas) {
          canvas.dataset.massSeq = String(mine);
          canvas.dataset.massFetchMs = (performance.now() - t0).toFixed(1);
          canvas.dataset.massTotal = String(frame.kind === 'density' ? frame.total : frame.ids.length);
        }
        scheduleDraw();
      } catch (err) {
        // A tag index dropped since its list was made (another tab, a DataLake rewritten): made again, then read
        // (a few times: two tabs wanting other tags would otherwise drop each other's in turn)
        if (isMissingTagIndex(err) && tagResync < TAG_RESYNC_MAX) setTagResync((n) => n + 1);
        else console.warn('[ZN] Imported data not read', err);
      }
    };

    const scheduleFetch = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void fetchNow();
      }, SETTLE_MS);
    };

    // A point under the pointer (of the frame held, nothing read): the pointer cursor, as over a node
    const pane = canvasRef.current?.parentElement?.querySelector<HTMLElement>('.react-flow__pane') ?? null;
    let hoverRaf = 0;
    let lastMove: { x: number; y: number } | null = null;
    const hover = () => {
      hoverRaf = 0;
      const f = held?.frame;
      const box = canvasRef.current?.getBoundingClientRect();
      if (!pane || !lastMove || !box) return;
      let over = false;
      if (f && f.kind !== 'density') {
        const [tx, ty, zoom] = store.getState().transform;
        const x = (lastMove.x - box.left - tx) / zoom;
        const y = (lastMove.y - box.top - ty) / zoom;
        // The dot's radius as drawn, a few pixels more to aim
        const r = (Math.max(2, Math.min(7, 8 * zoom)) + 3) / zoom;
        for (let i = 0; i < f.ids.length && !over; i++) over = (f.x[i]! - x) ** 2 + (f.y[i]! - y) ** 2 <= r * r;
        // Or a link (clicked, it shows its fields)
        if (!over) over = linkAt(x, y, Math.max(4, 6 / zoom)) !== null;
      }
      pane.style.cursor = over ? 'pointer' : '';
    };
    const onMove = (e: PointerEvent) => {
      lastMove = { x: e.clientX, y: e.clientY };
      if (!hoverRaf) hoverRaf = requestAnimationFrame(hover);
    };
    pane?.addEventListener('pointermove', onMove);
    // A click that hits no dot: the link drawn nearest, within `r` (canvas units)
    const linkAt: MassLinkPick = (x, y, r) => {
      const f = held?.frame;
      if (!f || f.kind === 'density' || !f.links) return null;
      let best = -1;
      let bestD = r * r;
      for (let k = 0; k < f.links.a.length; k++) {
        const a = f.links.a[k]!;
        const b = f.links.b[k]!;
        const d = segmentDistance2(x, y, f.x[a]!, f.y[a]!, f.x[b]!, f.y[b]!);
        if (d <= bestD) {
          bestD = d;
          best = k;
        }
      }
      if (best < 0) return null;
      const a = f.links.a[best]!;
      const b = f.links.b[best]!;
      return { a: { id: f.ids[a]!, label: f.labels[a]! }, b: { id: f.ids[b]!, label: f.labels[b]! } };
    };
    setMassLinkPicker(linkAt);

    redrawRef.current = scheduleDraw;
    refetchOverlayRef.current = () => {
      overlayHeld = null;
      void fetchOverlay();
    };
    // Rows corrected by hand (label, tag, place): the view read again
    const stopEdited = onDossierMassEdited(dossierId, () => {
      // A read started before the correction must not be served again
      readingRef.current = null;
      held = null;
      overlayHeld = null;
      void fetchNow();
    });
    // The element shown in the panel changed: drawn again
    const stopFocus = useImportedFocus.subscribe((st, prev) => {
      if (st.current !== prev.current) scheduleDraw();
    });
    // A rectangle listed or closed: drawn again
    const stopZone = useImportedZone.subscribe((st, prev) => {
      if (st.zone !== prev.zone) scheduleDraw();
    });
    // A tag's colour changed: drawn again
    const stopTags = useTagSetStore.subscribe(() => scheduleDraw());
    const stopRedaction = useUIStore.subscribe((st, prev) => {
      if (st.anonymousMode !== prev.anonymousMode) scheduleDraw();
    });
    // An element opened in the panel (search, query, list): the view centred on it, close enough to read it
    const flyTo = (id: string, whileCurrent: boolean) => {
      // Its place: its coordinates or grid position (the element), or its place of the links layout
      const from = layout === 'geo' ? IMPORTED_ELEMENTS : PLANES[planeOf(layout)].collection;
      void withLakeBase(dossierId, (base) => base.getMany(from, [id])).then((docs) => {
        const d = docs?.[0] as ({ geo?: { lat: number; lng: number } } & Record<string, unknown>) | null | undefined;
        // The panel moved on to another element meanwhile: not that one
        if (closed || !d || (whileCurrent && useImportedFocus.getState().current !== id)) return;
        const p = layout === 'geo' ? (d.geo ? project(d.geo.lng, d.geo.lat) : null) : pointIn(d, planeOf(layout));
        if (!p) return;
        const { width, height, transform } = store.getState();
        const zoom = Math.max(transform[2], layout === 'geo' ? 2 : 1);
        useViewStore.getState().requestViewportChange({ x: width / 2 - p.x * zoom, y: height / 2 - p.y * zoom, zoom });
      }).catch(() => {});
    };
    const stopFly = useImportedFocus.subscribe((st, prev) => {
      const id = st.current;
      if (!id || id === prev.current) return;
      flyTo(id, true);
      if (st.flyTo === id) useImportedFocus.getState().flown();
    });
    // A view asked from elsewhere (the graph's menu): taken now if the layer mounts after the request
    const asked = useImportedFocus.getState().flyTo;
    if (asked) {
      useImportedFocus.getState().flown();
      flyTo(asked, false);
    }
    // A place asked (a plugin locating a position): on the geographic layout, taken there (switched to it when on another)
    const flyToPlace = (p: { lat: number; lng: number }) => {
      if (layout !== 'geo') {
        if (geoPlacedRef.current) setLayout('geo');
        return;
      }
      useImportedFocus.getState().pointFlown();
      const at = project(p.lng, p.lat);
      const { width, height, transform } = store.getState();
      const zoom = Math.max(transform[2], 2);
      useViewStore.getState().requestViewportChange({ x: width / 2 - at.x * zoom, y: height / 2 - at.y * zoom, zoom });
    };
    const stopPlace = useImportedFocus.subscribe((st, prev) => {
      if (st.flyToPoint && st.flyToPoint !== prev.flyToPoint) flyToPlace(st.flyToPoint);
    });
    const placeAsked = useImportedFocus.getState().flyToPoint;
    if (placeAsked) flyToPlace(placeAsked);
    // The first framing running: the view is read once it is applied (its move settles into a read), or failed
    const framing = framingRef.current;
    if (framing) void framing.then(() => { if (!closed) scheduleFetch(); });
    else void fetchNow();
    // Follow React Flow's viewport: redraw now, query once it settles
    const stop = store.subscribe((s, prev) => {
      if (s.transform === prev.transform && s.width === prev.width && s.height === prev.height) return;
      scheduleDraw();
      scheduleFetch();
    });
    // PNG export: drawn at the output ratio during the capture
    const unregister = registerExportLayer({
      redrawAt: (ratio) => {
        const { width, height } = store.getState();
        exportRatio = clampPixelRatio(ratio, width, height);
        draw();
      },
      restore: () => {
        exportRatio = null;
        draw();
      },
    });
    return () => {
      closed = true;
      // The shared read is tied to the data this run saw: a later run (an import, a dossier switch) reads again
      readingRef.current = null;
      pane?.removeEventListener('pointermove', onMove);
      setMassLinkPicker(null);
      stopFocus();
      stopZone();
      stopTags();
      stopRedaction();
      stopFly();
      stopPlace();
      if (hoverRaf) cancelAnimationFrame(hoverRaf);
      if (pane) pane.style.cursor = '';
      stop();
      unregister();
      if (raf) cancelAnimationFrame(raf);
      if (timer) clearTimeout(timer);
      redrawRef.current = () => {};
      refetchOverlayRef.current = () => {};
      stopEdited();
    };
  }, [store, size, dossierId, layout, tagIndexes, filterTags, laidOut, setLayout, tagResync]);

  // Shift + drag: React Flow's selection rectangle, kept while drawn (it is cleared before its end):
  // once released, the elements of the mass inside it join the points picked (ringed, added at once
  // from the panel); more than can be added at once: listed page by page in the panel instead
  useEffect(() => {
    if (!size || !dossierId) return;
    let box: { x: number; y: number; width: number; height: number } | null = null;
    return store.subscribe((s, prev) => {
      if (s.userSelectionActive && s.userSelectionRect) box = s.userSelectionRect;
      if (!prev.userSelectionActive || s.userSelectionActive) return;
      const r = box;
      box = null;
      if (!r || r.width < MIN_BOX_PX || r.height < MIN_BOX_PX) return;
      // The rectangle in canvas units, at the view of its release (auto-pan may have moved it)
      const [tx, ty, zoom] = s.transform;
      const { ring, space } = boxZone({ minX: (r.x - tx) / zoom, minY: (r.y - ty) / zoom, maxX: (r.x + r.width - tx) / zoom, maxY: (r.y + r.height - ty) / zoom }, layout);
      void withLakeBase(dossierId, async (base) => {
        const found: { id: string; [k: string]: unknown }[] = [];
        let cursor: ZoneCursor | null = null;
        do {
          const page: { docs: { id: string; [k: string]: unknown }[]; next: ZoneCursor | null } = await zonePage(base, ring as Ring, cursor, ADD_LIMIT + 1 - found.length, space);
          found.push(...page.docs);
          cursor = page.next;
        } while (cursor !== null && found.length <= ADD_LIMIT);
        return { found, more: cursor !== null || found.length > ADD_LIMIT };
      })
        .then((read) => {
          if (!read) return;
          if (read.more || standalone) useImportedZone.getState().open(dossierId, ring, { kind: 'box', space });
          else useDataLakePick.getState().addMany(dossierId, read.found.map((d) => ({ id: d.id, label: typeof d.label === 'string' ? d.label : d.id })));
          if (!standalone) useUIStore.getState().setSidePanelTab('imported');
        })
        .catch((err) => console.warn('[ZN] Rectangle of the DataLake not read', err));
    });
  }, [store, size, dossierId, layout, standalone]);

  // Positions in the mass of the elements carried to the working graph
  useEffect(() => {
    if (!size || !dossierId) return;
    const ids = carriedKey === '' ? [] : carriedKey.split('\u0000');
    let cancelled = false;
    void readPlaces(dossierId, ids, layout)
      .then((placed) => {
        if (cancelled || !placed) return;
        carriedRef.current = {
          ids: new Set(placed.map((e) => e.id)),
          x: Float64Array.from(placed, (e) => e.p.x),
          y: Float64Array.from(placed, (e) => e.p.y),
          labels: placed.map((e) => e.label),
        };
        redrawRef.current();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [carriedKey, size, dossierId, layout, laidOut]);

  // What is put forward (a query's answer, the navigator's window, or both): the rest faded, it read for each
  // view by the layer (its cells, or its elements one by one), however many they are
  const overlay = useDataLakeOverlay(dossierId);
  useEffect(() => {
    overlayRef.current = overlay;
    temporalRef.current = { on: overlay.on, ...NOTHING_SHOWN };
    redrawRef.current();
    refetchOverlayRef.current();
  }, [overlay]);

  // The link shown: its ends' places in the layout shown
  const currentLink = useImportedFocus((st) => st.currentLink);
  useEffect(() => {
    linkShownRef.current = null;
    redrawRef.current();
    if (!currentLink || !dossierId || !size) return;
    let cancelled = false;
    void readPlaces(dossierId, [currentLink.fromId, currentLink.toId], layout)
      .then((placed) => {
        if (cancelled || !placed) return;
        const a = placed.find((e) => e.id === currentLink.fromId);
        const b = placed.find((e) => e.id === currentLink.toId);
        if (!a || !b) return;
        const when = currentLink.at !== null ? formatTime(currentLink.at, currentLink.atDay) : '';
        linkShownRef.current = { id: currentLink.id, a: a.p, b: b.p, text: [currentLink.label, when].filter(Boolean).join(' · ') };
        redrawRef.current();
        // The view framed on both ends (the message between them), with a margin
        const { width, height } = store.getState();
        const dx = Math.abs(a.p.x - b.p.x) + 160;
        const dy = Math.abs(a.p.y - b.p.y) + 160;
        const zoom = Math.max(DATALAKE_MIN_ZOOM, Math.min(1.5, width / dx, height / dy));
        const mx = (a.p.x + b.p.x) / 2;
        const my = (a.p.y + b.p.y) / 2;
        useViewStore.getState().requestViewportChange({ x: width / 2 - mx * zoom, y: height / 2 - my * zoom, zoom });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentLink, dossierId, size, layout, laidOut, store]);

  // Positions of the points picked by Ctrl + click: drawn whatever the scale, as the carried ones
  const pickedPoints = useDataLakePick((st) => (!standalone && st.dossierId === dossierId ? st.points : null));
  const pickedKey = pickedPoints?.map((pt) => pt.id).join('\u0000') ?? '';
  useEffect(() => {
    if (!size || !dossierId) return;
    let cancelled = false;
    void readPlaces(dossierId, pickedKey === '' ? [] : pickedKey.split('\u0000'), layout)
      .then((placed) => {
        if (cancelled || !placed) return;
        pickedRef.current = { x: Float64Array.from(placed, (e) => e.p.x), y: Float64Array.from(placed, (e) => e.p.y), labels: placed.map((e) => e.label) };
        redrawRef.current();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pickedKey, size, dossierId, layout, laidOut]);


  /** Another layout: the view kept for this one, back where it stood in the other, or framed on the mass */
  const showLayout = (next: DataLakeLayout) => {
    const [x, y, zoom] = store.getState().transform;
    viewsRef.current[layout] = { x, y, zoom };
    setLayout(next);
    const saved = viewsRef.current[next];
    if (saved) {
      useViewStore.getState().requestViewportChange(saved);
      return;
    }
    if (next !== 'grid') frameOn(next);
  };

  /** The links layout computed (and written), then shown; cancelled by the button beside its progress */
  const computeLinks = async (which: StoredLayout) => {
    if (!dossierId || computing) return;
    const ctl = new AbortController();
    abortRef.current = ctl;
    setLinksFailed(null);
    setComputing({ phase: 'elements', done: 0, total: 0 });
    try {
      await withLakeBase(dossierId, (base) => computeLinksLayout(base, { signal: ctl.signal, onProgress: setComputing, which }));
      setLaidOut((v) => v + 1);
      delete viewsRef.current[which];
      if (layout === which) frameOn(which);
      else showLayout(which);
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') setLinksFailed(err instanceof Error ? err.message : String(err));
      setLaidOut((v) => v + 1);
    } finally {
      abortRef.current = null;
      setComputing(null);
    }
  };

  const switchLayout = (next: DataLakeLayout) => {
    if (next === layout || !dossierId) return;
    // Never computed: computed now (the analyst asked for it), shown once written
    if ((next === 'links' || next === 'islands') && statesNow?.[next] !== 'ready' && statesNow?.[next] !== 'stale') {
      void computeLinks(next);
      return;
    }
    showLayout(next);
  };

  /** Progress of the links layout, in percent, over its phases (reading, neighbours, layout, writing, index) */
  const percent = (p: LinksLayoutProgress): number => {
    const share = { elements: [0, 20], links: [20, 50], layout: [50, 55], write: [55, 95], index: [95, 100], done: [100, 100] }[p.phase];
    return Math.round(share[0]! + (p.total > 0 ? (share[1]! - share[0]!) * Math.min(1, p.done / p.total) : 0));
  };
  const layouts: DataLakeLayout[] = ['grid', ...(geoPlaced ? ['geo' as const] : []), ...(hasLinks ? ['links' as const, 'islands' as const] : [])];

  // Colours from the theme, read after paint
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const css = getComputedStyle(canvas);
    const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
    colorsRef.current = {
      dot: v('--color-text-secondary', '#6b6b6b'),
      link: v('--color-border-strong', '#b5b5b5'),
      density: v('--color-text-secondary', '#6b6b6b'),
      label: v('--color-text-tertiary', '#8a8a8a'),
      carried: v('--color-accent', '#c2410c'),
      ring: v('--color-bg-primary', '#ffffff'),
      picked: v('--color-text-primary', '#111827'),
    };
    redrawRef.current();
  }, [themeMode, size]);

  if (!size) return null;
  return (
    <>
      <canvas
        ref={canvasRef}
        data-testid="canvas-mass-layer"
        className="absolute inset-0 pointer-events-none"
        // Above the dotted background (z -1), under React Flow's pane (z 1), like the links layer
        style={{ zIndex: 0, width: '100%', height: '100%' }}
      />
      {/* Its settings in the canvas toolbar, as the other views' */}
      {toolbarSlot ? createPortal(
        <div className="flex items-center gap-2" data-testid="mass-toolbar">
      {/* In a dossier, the base at work (the DataLake page shows its own) */}
      {!standalone && dossierId ? <LakeBusy id={referentialOfLake(dossierId) ?? dossierId} /> : null}
      {layouts.length > 1 ? (
        <div className="flex items-center rounded border border-border-default bg-bg-primary text-xs overflow-hidden" role="radiogroup" aria-label={t('dossier.dataLakeLayout')}>
          {layouts.map((l) => (
            <button
              key={l}
              role="radio"
              aria-checked={layout === l}
              data-testid={`mass-layout-${l}`}
              onClick={() => switchLayout(l)}
              disabled={computing !== null}
              className={`px-2 py-1 disabled:opacity-60 ${layout === l ? 'bg-bg-secondary text-text-primary font-medium' : 'text-text-secondary hover:bg-bg-secondary'}`}
            >
              {t(`dossier.dataLakeLayout_${l}`)}
            </button>
          ))}
        </div>
      ) : null}
      {computing ? (
        <div className="flex items-center gap-1 text-text-secondary" data-testid="mass-links-progress" data-phase={computing.phase} data-progress={percent(computing)}>
          <span role="status" className="inline-flex" title={t('dossier.linksLayoutComputing', { percent: percent(computing) })} aria-label={t('dossier.linksLayoutComputing', { percent: percent(computing) })}>
            <ProgressRing fraction={percent(computing) / 100} />
          </span>
          <button
            onClick={() => abortRef.current?.abort()}
            className="p-0.5 rounded text-text-tertiary hover:text-text-primary hover:bg-bg-secondary"
            title={t('dossier.linksLayoutCancel')}
            aria-label={t('dossier.linksLayoutCancel')}
            data-testid="mass-links-cancel"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ) : stored && linksStateNow === 'stale' ? (
        <div className="flex items-center gap-2 text-xs text-text-secondary" data-testid="mass-links-stale">
          {t('dossier.linksLayoutStale')}
          <button onClick={() => void computeLinks(stored)} className="font-medium text-accent hover:underline" data-testid="mass-links-recompute">
            {t('dossier.linksLayoutRecompute')}
          </button>
        </div>
      ) : null}
      {linksFailed ? (
        <div className="text-xs text-error" data-testid="mass-links-failed">
          {t('dossier.linksLayoutFailed', { message: linksFailed })}
        </div>
      ) : null}
      <DataLakeTagSelect dossierId={dossierId} size={size.elements} single={standalone} />
        </div>,
        toolbarSlot,
      ) : null}
    </>
  );
}

export const MassLayer = memo(MassLayerComponent);
