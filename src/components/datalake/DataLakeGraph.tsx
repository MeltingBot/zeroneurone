import { useCallback, useEffect, useRef, useState } from 'react';
import { ReactFlow, ReactFlowProvider, SelectionMode, useReactFlow, useStore as useFlowStore } from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { IconButton } from '../common';
import { useUIStore, useTabStore, useViewStore } from '../../stores';
import { withLakeBase } from '../../db/storageSelect';
import { planeOf } from '../../services/dataLakePlanes';
import { dataLakeViewport, pickMassGeoOnCanvas, pickMassOnCanvas } from '../../services/massView';
import { pickMassLink } from '../../services/massLinkPick';
import { DATALAKE_MIN_ZOOM } from '../../services/massGeoLayout';
import { useDataLakeTagFilter } from '../../services/dataLakeTagFilter';
import { useImportedFocus } from '../../services/importedFocus';
import { useImportedZone } from '../../services/importedZone';
import { MassLayer } from '../canvas/mass/MassLayer';

/** Zoom out, zoom in, and the view back on the whole DataLake in the layout shown, as the canvas toolbar of a dossier. */
function ZoomControls({ lake }: { lake: string }) {
  const { t } = useTranslation('pages');
  const { zoomIn, zoomOut, setViewport } = useReactFlow();
  const { width, height } = useFlowStore(useShallow((s) => ({ width: s.width, height: s.height })));
  const reset = useCallback(() => {
    const layout = useTabStore.getState().dataLakeLayout;
    void withLakeBase(lake, (base) => dataLakeViewport(base, layout, width, height, DATALAKE_MIN_ZOOM))
      .then((view) => {
        if (view) setViewport(view, { duration: 300 });
      })
      .catch((err: unknown) => console.warn('[ZN] DataLake graph not framed', err));
  }, [lake, width, height, setViewport]);
  return (
    <div className="absolute top-2 right-2 z-10 flex flex-col rounded border border-border-default bg-bg-primary" data-testid="datalake-graph-zoom">
      <IconButton size="sm" onClick={() => zoomIn({ duration: 200 })} aria-label={t('dossier.toolbar.zoomIn')} title={t('dossier.toolbar.zoomIn')} data-testid="datalake-graph-zoom-in">
        <ZoomIn size={14} />
      </IconButton>
      <IconButton size="sm" onClick={() => zoomOut({ duration: 200 })} aria-label={t('dossier.toolbar.zoomOut')} title={t('dossier.toolbar.zoomOut')} data-testid="datalake-graph-zoom-out">
        <ZoomOut size={14} />
      </IconButton>
      <IconButton size="sm" onClick={reset} aria-label={t('dossier.toolbar.resetView')} title={t('dossier.toolbar.resetView')} data-testid="datalake-graph-reset">
        <RotateCcw size={14} />
      </IconButton>
    </div>
  );
}

/** Takes the view changes the layer asks for (viewStore.requestViewportChange), as the canvas does. */
function ViewportController() {
  const { setViewport } = useReactFlow();
  const pending = useViewStore((s) => s.pendingViewport);
  const clear = useViewStore((s) => s.clearPendingViewport);
  useEffect(() => {
    if (!pending) return;
    void setViewport(pending, { duration: 300 });
    clear();
  }, [pending, setViewport, clear]);
  return null;
}

/**
 * The layout and the view kept by the tab store belong to a dossier's canvas: the page starts on the grid, framed on the
 * rows, and gives them back. Rendered before the layer: sibling effects run in order, so this one runs first.
 */
function TabIsolation() {
  useEffect(() => {
    const before = useTabStore.getState();
    const kept = { dataLakeLayout: before.dataLakeLayout, dataLakeViewport: before.dataLakeViewport };
    useTabStore.setState({ dataLakeLayout: 'grid', dataLakeViewport: null });
    return () => {
      useTabStore.setState(kept);
      useViewStore.getState().clearPendingViewport();
    };
  }, []);
  return null;
}

function Inner({ lake, tag, onTag }: { lake: string; tag: string | null; onTag: (tag: string | null) => void }) {
  const wrapper = useRef<HTMLDivElement>(null);
  const { screenToFlowPosition, getViewport } = useReactFlow();
  const themeMode = useUIStore((s) => s.themeMode);
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);

  // The tag chosen on the page keeps the layer to its rows; one chosen in the layer's toolbar goes back to the page
  const tagRef = useRef(tag);
  const onTagRef = useRef(onTag);
  useEffect(() => {
    tagRef.current = tag;
    onTagRef.current = onTag;
  });
  useEffect(() => {
    useDataLakeTagFilter.getState().setTag(tag);
  }, [tag]);
  useEffect(() => {
    const stop = useDataLakeTagFilter.subscribe((st) => {
      // One tag on the page (its selector offers one): the store's first, none for every tag
      const next = st.tags[0] ?? null;
      if (next !== tagRef.current) onTagRef.current(next);
    });
    return () => {
      stop();
      useDataLakeTagFilter.getState().setTag(null);
    };
  }, []);

  // A point clicked asks the page for its row (importedFocus.ts); points on top of each other, for their list
  const onPaneClick = useCallback(async (event: React.MouseEvent) => {
    const { zoom } = getViewport();
    const at = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const layout = useTabStore.getState().dataLakeLayout;
    const filter = useDataLakeTagFilter.getState().tags;
    const hit: { id: string; label: string; place?: [number, number][] } | null = await withLakeBase(lake, (base) => (layout === 'geo'
      ? pickMassGeoOnCanvas(base, at.x, at.y, Math.max(6, 10 / zoom), filter)
      : pickMassOnCanvas(base, at.x, at.y, Math.max(6, 10 / zoom), filter, planeOf(layout)))).catch(() => null);
    if (hit?.place) {
      const place = hit.place;
      if (layout === 'geo') {
        const lng = place.reduce((a, p) => a + p[0], 0) / place.length;
        const lat = place.reduce((a, p) => a + p[1], 0) / place.length;
        useImportedZone.getState().openPlace(lake, { lat, lng });
      } else useImportedZone.getState().open(lake, place, { kind: 'place' });
    } else if (hit) {
      useImportedFocus.getState().open({ id: hit.id, label: hit.label, kind: null });
    } else {
      const link = pickMassLink(at.x, at.y, Math.max(4, 6 / zoom));
      if (link) useImportedFocus.getState().open({ ...link.a, kind: null }, link.b.id);
    }
  }, [lake, getViewport, screenToFlowPosition]);

  return (
    <div ref={wrapper} className="relative w-full h-full bg-bg-secondary" data-testid="datalake-graph" data-datalake="">
      <ReactFlow
        nodes={[]}
        edges={[]}
        onPaneClick={onPaneClick}
        onPaneContextMenu={(e) => e.preventDefault()}
        defaultViewport={{ x: 0, y: 0, zoom: 1 }}
        minZoom={DATALAKE_MIN_ZOOM}
        maxZoom={4}
        selectionMode={SelectionMode.Partial}
        selectionOnDrag
        panOnDrag
        selectionKeyCode="Shift"
        deleteKeyCode={null}
        disableKeyboardA11y
        nodesDraggable={false}
        nodesConnectable={false}
        panOnScroll
        zoomOnScroll
        zoomOnDoubleClick={false}
        fitView={false}
        proOptions={{ hideAttribution: true }}
      >
        <MassLayer dossierId={lake} themeMode={themeMode} toolbarSlot={toolbar} standalone />
        <ViewportController />
        <ZoomControls lake={lake} />
      </ReactFlow>
      {/* Hidden while the layer puts nothing in it (a single layout, no tag): no empty frame */}
      <div ref={setToolbar} className="absolute top-2 left-2 z-10 empty:hidden has-[>:empty]:hidden flex items-center gap-2 px-1.5 py-1 rounded border border-border-default bg-bg-primary text-xs" data-testid="datalake-graph-toolbar" />
    </div>
  );
}

/**
 * The graph of a shared DataLake's page: the DataLake's layer of a dossier's canvas (MassLayer: the rows one by one when
 * they are few, their density beyond, the links; grid, map, links and islands layouts; the tag), read only, on a React Flow
 * without nodes, with none of the dossier's panels. `lake`: its key (lakeKey); `tag`: kept to this tag (null: all); a
 * query's answer on the DataLake puts its rows forward (dataLakeOverlay.ts). A point or a place clicked, or a rectangle
 * drawn (Shift + drag), is asked of the page through the focus and zone stores, as on the map.
 */
export function DataLakeGraph({ lake, tag, onTag }: { lake: string; tag: string | null; onTag: (tag: string | null) => void }) {
  return (
    <>
      <TabIsolation />
      <ReactFlowProvider key={lake}>
        <Inner lake={lake} tag={tag} onTag={onTag} />
      </ReactFlowProvider>
    </>
  );
}
