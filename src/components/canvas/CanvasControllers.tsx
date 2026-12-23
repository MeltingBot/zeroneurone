/** Small controllers mounted inside the React Flow canvas: capture, zoom, initial framing */

import { useCallback, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useReactFlow, useStore as useFlowStore } from '@xyflow/react';

import { ZoomIn, ZoomOut, Maximize2, RotateCcw } from 'lucide-react';

import { isExportedNode, withLayersAt } from './overview/exportLayers';

import { useDossierStore, useSelectionStore, useTabStore, useViewStore, useUIStore } from '../../stores';
import { withLakeBase } from '../../db/storageSelect';
import { lakeKey } from '../../utils/dataLakeTarget';
import { dataLakeViewport } from '../../services/massView';
import { DATALAKE_MIN_ZOOM } from '../../services/massGeoLayout';
import type { CaptureResult } from '../../stores/uiStore';
import { useShallow } from 'zustand/react/shallow';

// Capture handler for report screenshots - must be inside ReactFlowProvider
export function CanvasCaptureHandler() {
  const { fitView } = useReactFlow();
  const { registerCaptureHandler, unregisterCaptureHandler } = useUIStore(useShallow((s) => ({ registerCaptureHandler: s.registerCaptureHandler, unregisterCaptureHandler: s.unregisterCaptureHandler })));

  useEffect(() => {
    const captureHandler = async (): Promise<CaptureResult | null> => {

      // Fit view to show all elements
      // The overview layer hides every node: count them
      fitView({ padding: 0.15, duration: 0, includeHiddenNodes: useUIStore.getState().canvasOverviewLayer });

      // Wait for React Flow to fully render
      await new Promise(resolve => setTimeout(resolve, 500));

      const element = document.querySelector('[data-report-capture="canvas"]') as HTMLElement;
      if (!element) {
        return null;
      }

      try {
        // Loaded on demand: PNG capture is not on the main path.
        const { toPng } = await import('html-to-image');
        const data = await withLayersAt(3, () => toPng(element, {
          backgroundColor: '#faf8f5',
          // The report draws the legend under the image: the box would hide part of the graph
          filter: (node: HTMLElement) => isExportedNode(node) && !(node instanceof Element && node.matches('[data-legend-box]')),
          pixelRatio: 3,
          skipFonts: true,
        }));
        return { format: 'png', data };
      } catch (error) {
        console.error('Canvas capture failed:', error);
        return null;
      }
    };

    registerCaptureHandler('canvas', captureHandler);
    return () => unregisterCaptureHandler('canvas');
  }, [fitView, registerCaptureHandler, unregisterCaptureHandler]);

  return null;
}


// Zoom controls for the toolbar - must be inside ReactFlowProvider
export function CanvasZoomControls() {
  const { t } = useTranslation('pages');
  const { zoomIn, zoomOut, fitView, setViewport } = useReactFlow();

  const handleZoomIn = useCallback(() => {
    zoomIn({ duration: 200 });
  }, [zoomIn]);

  const handleZoomOut = useCallback(() => {
    zoomOut({ duration: 200 });
  }, [zoomOut]);

  const { width, height } = useFlowStore(useShallow((s) => ({ width: s.width, height: s.height })));
  /** In the DataLake: the view on the mass, in the layout shown (the working graph's nodes are not what is drawn) */
  const frameDataLake = useCallback(async (): Promise<boolean> => {
    const { dataLake, dataLakeLayout } = useTabStore.getState();
    const dossierId = useDossierStore.getState().currentDossier?.id;
    if (!dataLake || !dossierId) return false;
    const view = await withLakeBase(lakeKey(dossierId, dataLake), (base) => dataLakeViewport(base, dataLakeLayout, width, height, DATALAKE_MIN_ZOOM)).catch(() => null);
    if (view) setViewport(view, { duration: 300 });
    return true;
  }, [setViewport, width, height]);

  const handleFitView = useCallback(async () => {
    if (await frameDataLake()) return;
    fitView({ padding: 0.2, duration: 300, includeHiddenNodes: useUIStore.getState().canvasOverviewLayer });
  }, [fitView, frameDataLake]);

  // In the DataLake, the view the mass opens on (its origin is nowhere in particular)
  const handleReset = useCallback(async () => {
    if (await frameDataLake()) return;
    setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 300 });
  }, [setViewport, frameDataLake]);

  return (
    <>
      <button
        onClick={handleZoomOut}
        className="p-1.5 text-text-secondary hover:bg-bg-tertiary rounded"
        title={t('dossier.toolbar.zoomOut')}
      >
        <ZoomOut size={16} />
      </button>
      <button
        onClick={handleZoomIn}
        className="p-1.5 text-text-secondary hover:bg-bg-tertiary rounded"
        title={t('dossier.toolbar.zoomIn')}
      >
        <ZoomIn size={16} />
      </button>
      <div className="w-px h-4 bg-border-default mx-1" />
      <button
        onClick={() => void handleFitView()}
        data-testid="fit-view"
        className="p-1.5 text-text-secondary hover:bg-bg-tertiary rounded"
        title={t('dossier.toolbar.fitView')}
      >
        <Maximize2 size={16} />
      </button>
      <button
        onClick={() => void handleReset()}
        data-testid="reset-view"
        className="p-1.5 text-text-secondary hover:bg-bg-tertiary rounded"
        title={t('dossier.toolbar.resetView')}
      >
        <RotateCcw size={16} />
      </button>
    </>
  );
}

// Selection held when the canvas was last left (the store replaces the Set on
// every change, so identity tells whether it changed in another view)
let selectionWhenCanvasLeft: ReadonlySet<string> | null = null;

// Arriving on the canvas with a selection made elsewhere (map, timeline):
// centre it, at most at zoom 1 like the search. A selection unchanged since
// the canvas was left keeps the restored viewport. Once per mount, when the
// pane has its size.
export function RevealSelectionOnOpen() {
  const { getInternalNode, setCenter } = useReactFlow();
  const width = useFlowStore((s) => s.width);
  const height = useFlowStore((s) => s.height);
  const doneRef = useRef(false);
  // Decided on the first mount only: refs survive StrictMode's remount,
  // whose cleanup would otherwise record the selection as already seen
  const changedRef = useRef<boolean | null>(null);

  useEffect(() => {
    changedRef.current ??= useSelectionStore.getState().selectedElementIds !== selectionWhenCanvasLeft;
    return () => { selectionWhenCanvasLeft = useSelectionStore.getState().selectedElementIds; };
  }, []);

  useEffect(() => {
    if (doneRef.current || width === 0 || height === 0) return;
    doneRef.current = true;
    const ids = useSelectionStore.getState().selectedElementIds;
    if (ids.size === 0 || !changedRef.current) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const id of ids) {
      const node = getInternalNode(id);
      if (!node) continue; // not on this tab, or hidden
      const { x, y } = node.internals.positionAbsolute;
      const w = node.measured?.width ?? node.width ?? 56;
      const h = node.measured?.height ?? node.height ?? 56;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
    }
    if (minX === Infinity) return;
    const pad = 1.3;
    const zoom = Math.min(1, width / ((maxX - minX) * pad), height / ((maxY - minY) * pad));
    setCenter((minX + maxX) / 2, (minY + maxY) / 2, { zoom, duration: 300 });
  }, [width, height, getInternalNode, setCenter]);

  return null;
}

// FitView controller - watches for pending fitView requests and applies them
export function FitViewController() {
  const { fitView, getNodes } = useReactFlow();
  const pendingFitView = useViewStore((s) => s.pendingFitView);
  const pendingFitViewIds = useViewStore((s) => s.pendingFitViewIds);
  const clearPendingFitView = useViewStore((s) => s.clearPendingFitView);

  useEffect(() => {
    if (!pendingFitView) return;

    // Wait for nodes to be rendered and measured before fitting.
    // After import/load, nodes may not exist yet when this effect first fires.
    let attempts = 0;
    const maxAttempts = 20; // 20 × 100ms = 2s max
    // A dossier still opening, or its elements not drawn yet: waited for longer
    const maxWait = 300;
    const interval = setInterval(() => {
      attempts++;
      const nodes = getNodes();
      // Framing given elements (a tab just opened): wait for them, not for
      // the nodes still shown from before
      const wanted = pendingFitViewIds ? new Set(pendingFitViewIds) : null;
      // A node hidden by the overview layer may never have been measured: its
      // estimated size (initialWidth) is enough to frame it
      const hasMeasuredNodes = nodes.length > 0 && nodes.some(n => (n.measured?.width || n.initialWidth) && (!wanted || wanted.has(n.id)));
      const dossier = useDossierStore.getState();
      // An empty dossier, opened: nothing to frame. Dropped at once, else the
      // first elements added would be framed, zoomed on them
      if (!dossier.isLoading && dossier.elements.length === 0 && nodes.length === 0) {
        clearInterval(interval);
        clearPendingFitView();
        return;
      }
      const waiting = dossier.isLoading || (nodes.length === 0 && dossier.elements.length > 0);
      if (!hasMeasuredNodes && waiting && attempts < maxWait) return;
      if (hasMeasuredNodes || attempts >= maxAttempts) {
        clearInterval(interval);
        clearPendingFitView();
        // Nothing to frame (an empty dossier): React Flow would keep the fit
        // and run it on the first elements added, zoomed on them
        if (nodes.length === 0) return;
        fitView({
          padding: 0.2,
          duration: 300,
          includeHiddenNodes: useUIStore.getState().canvasOverviewLayer,
          ...(pendingFitViewIds ? { nodes: pendingFitViewIds.map((id) => ({ id })) } : {}),
        });
      }
    }, 100);
    return () => clearInterval(interval);
  }, [pendingFitView, pendingFitViewIds, fitView, clearPendingFitView, getNodes]);

  return null;
}
