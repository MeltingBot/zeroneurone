/**
 * UI helpers lent to plugins: ZN components a plugin can open without
 * importing them. The plugin gets a promise; ZN renders the component
 * through PluginUiHost (mounted once in App).
 *
 * Network access stays ZN's: the geo picker loads its map tiles and runs its
 * address search itself, as it does from the element panel; the location
 * preview loads the same tiles. The PDF viewer is ZN's pdf.js one (canvases,
 * no browser plugin, no frame): it reads the file's bytes, never a URL.
 *
 * One component at a time: opening one closes the one still shown, which
 * resolves as if cancelled.
 */

import { useSyncExternalStore } from 'react';

export interface PickedLocation {
  lat: number;
  lng: number;
}

export interface GeoPickOptions {
  /** Text put in the picker's search field (e.g. an address read in a document). */
  query?: string;
}

export interface LocationOptions {
  /** Dialog heading; the coordinates when absent. */
  title?: string;
  /** Second line, before the coordinates (a date, a source…). */
  subtitle?: string;
}

interface GeoPickRequest {
  kind: 'pick';
  /** Changes with each request, so the host remounts the component. */
  id: number;
  initial?: PickedLocation;
  query?: string;
  resolve: (result: PickedLocation | null) => void;
}

interface LocationRequest {
  kind: 'location';
  id: number;
  point: PickedLocation;
  title?: string;
  subtitle?: string;
  resolve: () => void;
}

export interface PdfOptions {
  /** Dialog heading; « PDF » when absent. */
  title?: string;
  /** Second line (a source, a date…). */
  subtitle?: string;
}

interface PdfRequest {
  kind: 'pdf';
  id: number;
  file: Blob;
  title?: string;
  subtitle?: string;
  resolve: () => void;
}

/** importDossier's default askMove: the question of ImportModal, asked over the plugin's window. */
interface MoveAskRequest {
  kind: 'moveAsk';
  id: number;
  resolve: (yes: boolean) => void;
}

export type PluginUiRequest = GeoPickRequest | LocationRequest | MoveAskRequest | PdfRequest;

let current: PluginUiRequest | null = null;
let nextId = 1;
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((fn) => fn());
}

/** Takes the request shown off the screen state and resolves it as cancelled. */
function cancelCurrent(): void {
  const request = current;
  current = null;
  if (request?.kind === 'pick') request.resolve(null);
  else if (request?.kind === 'moveAsk') request.resolve(false);
  else request?.resolve();
}

/**
 * Opens ZN's map picker. Resolves with the chosen point, or null when the
 * user cancels. A request still open is cancelled by a new one.
 */
export function openGeoPicker(initial?: PickedLocation, options?: GeoPickOptions): Promise<PickedLocation | null> {
  cancelCurrent();
  return new Promise((resolve) => {
    current = { kind: 'pick', id: nextId++, initial, query: options?.query, resolve };
    notify();
  });
}

/**
 * Shows one point on ZN's map, read only. Resolves when the dialog closes.
 * Rejects coordinates outside the WGS 84 ranges.
 */
export function showLocation(point: PickedLocation, options?: LocationOptions): Promise<void> {
  const { lat, lng } = point ?? {};
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return Promise.reject(new RangeError(`showLocation: invalid coordinates (${lat}, ${lng})`));
  }
  cancelCurrent();
  return new Promise((resolve) => {
    current = {
      kind: 'location',
      id: nextId++,
      point: { lat, lng },
      title: options?.title,
      subtitle: options?.subtitle,
      resolve,
    };
    notify();
  });
}

/**
 * Shows a PDF in ZN's viewer (pages, zoom, text search). Resolves when the
 * dialog closes. Rejects what is not a Blob.
 */
export function showPdf(file: Blob, options?: PdfOptions): Promise<void> {
  if (!(file instanceof Blob)) return Promise.reject(new TypeError('showPdf: a Blob or File is expected'));
  cancelCurrent();
  return new Promise((resolve) => {
    current = { kind: 'pdf', id: nextId++, file, title: options?.title, subtitle: options?.subtitle, resolve };
    notify();
  });
}

/** Called by the host when the PDF viewer closes. */
export function closePdf(): void {
  if (current?.kind !== 'pdf') return;
  const request = current;
  current = null;
  notify();
  request.resolve();
}

/**
 * Asks whether to move a dossier of the former storage to NeuroneDB, so that
 * the DataLake of the archive a plugin imports can go in (importDossier,
 * without its own askMove). Resolves false when declined or closed.
 */
export function askImportMove(): Promise<boolean> {
  cancelCurrent();
  return new Promise((resolve) => {
    current = { kind: 'moveAsk', id: nextId++, resolve };
    notify();
  });
}

/** Called by the host with the answer to askImportMove. */
export function settleMoveAsk(yes: boolean): void {
  if (current?.kind !== 'moveAsk') return;
  const request = current;
  current = null;
  notify();
  request.resolve(yes);
}

/** Called by the host when the picker closes. */
export function settleGeoPick(result: PickedLocation | null): void {
  if (current?.kind !== 'pick') return;
  const request = current;
  current = null;
  notify();
  request.resolve(result);
}

/** Called by the host when the location preview closes. */
export function closeLocation(): void {
  if (current?.kind !== 'location') return;
  const request = current;
  current = null;
  notify();
  request.resolve();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Component currently shown, if any. */
export function getPluginUiRequest(): PluginUiRequest | null {
  return current;
}

/** Picker request currently shown, if any. */
export function getGeoPickRequest(): GeoPickRequest | null {
  return current?.kind === 'pick' ? current : null;
}

export function usePluginUiRequest(): PluginUiRequest | null {
  return useSyncExternalStore(subscribe, getPluginUiRequest);
}
