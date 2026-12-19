import { describe, it, expect } from 'vitest';
import {
  askImportMove,
  closeLocation,
  closePdf,
  getGeoPickRequest,
  getPluginUiRequest,
  openGeoPicker,
  settleGeoPick,
  settleMoveAsk,
  showLocation,
  showPdf,
} from './pluginUi';

describe('openGeoPicker', () => {
  it('resolves with the point chosen in the picker', async () => {
    const pending = openGeoPicker({ lat: 48.85, lng: 2.35 });
    settleGeoPick({ lat: 45.76, lng: 4.83 });
    expect(await pending).toEqual({ lat: 45.76, lng: 4.83 });
  });

  it('resolves with null when cancelled', async () => {
    const pending = openGeoPicker();
    settleGeoPick(null);
    expect(await pending).toBeNull();
  });

  it('passes the search text to the picker', () => {
    const pending = openGeoPicker(undefined, { query: '23 impasse des Glycines' });
    expect(getGeoPickRequest()?.query).toBe('23 impasse des Glycines');
    settleGeoPick(null);
    return pending;
  });

  it('cancels a request still open when a new one starts', async () => {
    const first = openGeoPicker();
    const second = openGeoPicker();
    expect(await first).toBeNull();
    settleGeoPick({ lat: 1, lng: 2 });
    expect(await second).toEqual({ lat: 1, lng: 2 });
  });

  it('gives each request its own id', () => {
    const first = openGeoPicker();
    const firstId = getGeoPickRequest()?.id;
    const second = openGeoPicker();
    expect(getGeoPickRequest()?.id).not.toBe(firstId);
    settleGeoPick(null);
    return Promise.all([first, second]);
  });
});

describe('showLocation', () => {
  it('shows the point and its labels, and resolves when closed', async () => {
    const pending = showLocation({ lat: 46.53, lng: -0.59 }, { title: 'Point', subtitle: '2024-03-01' });
    expect(getPluginUiRequest()).toMatchObject({
      kind: 'location',
      point: { lat: 46.53, lng: -0.59 },
      title: 'Point',
      subtitle: '2024-03-01',
    });
    expect(getGeoPickRequest()).toBeNull();
    closeLocation();
    await pending;
    expect(getPluginUiRequest()).toBeNull();
  });

  it('accepts 0 as a coordinate', async () => {
    const pending = showLocation({ lat: 0, lng: 0 });
    expect(getPluginUiRequest()?.kind).toBe('location');
    closeLocation();
    await pending;
  });

  it('rejects coordinates out of range or not numbers', async () => {
    await expect(showLocation({ lat: 91, lng: 0 })).rejects.toThrow(RangeError);
    await expect(showLocation({ lat: 0, lng: -181 })).rejects.toThrow(RangeError);
    await expect(showLocation({ lat: Number.NaN, lng: 0 })).rejects.toThrow(RangeError);
    await expect(showLocation({ lat: '46' as unknown as number, lng: 0 })).rejects.toThrow(RangeError);
    expect(getPluginUiRequest()).toBeNull();
  });

  it('closes an open picker, which resolves with null', async () => {
    const pick = openGeoPicker();
    const shown = showLocation({ lat: 1, lng: 2 });
    expect(await pick).toBeNull();
    closeLocation();
    await shown;
  });

  it('is closed by a picker opened after it', async () => {
    const shown = showLocation({ lat: 1, lng: 2 });
    const pick = openGeoPicker();
    await shown;
    expect(getGeoPickRequest()).not.toBeNull();
    settleGeoPick(null);
    expect(await pick).toBeNull();
  });

  it('ignores a close meant for the other component', async () => {
    const shown = showLocation({ lat: 1, lng: 2 });
    settleGeoPick({ lat: 3, lng: 4 });
    expect(getPluginUiRequest()?.kind).toBe('location');
    closeLocation();
    await shown;
  });
});

describe('askImportMove', () => {
  it('resolves with the answer given', async () => {
    const yes = askImportMove();
    expect(getPluginUiRequest()?.kind).toBe('moveAsk');
    settleMoveAsk(true);
    expect(await yes).toBe(true);
    expect(getPluginUiRequest()).toBeNull();
    const no = askImportMove();
    settleMoveAsk(false);
    expect(await no).toBe(false);
  });

  it('is declined when another request replaces it', async () => {
    const pending = askImportMove();
    const picker = openGeoPicker();
    expect(await pending).toBe(false);
    settleGeoPick(null);
    await picker;
  });

  it('ignores an answer meant for no question', async () => {
    const picker = openGeoPicker();
    settleMoveAsk(true);
    expect(getPluginUiRequest()?.kind).toBe('pick');
    settleGeoPick(null);
    expect(await picker).toBeNull();
  });
});

describe('showPdf', () => {
  it('shows the file and its labels, and resolves when closed', async () => {
    const file = new Blob(['%PDF-1.4'], { type: 'application/pdf' });
    const pending = showPdf(file, { title: 'facture.pdf', subtitle: 'WhatsApp' });
    expect(getPluginUiRequest()).toMatchObject({ kind: 'pdf', file, title: 'facture.pdf', subtitle: 'WhatsApp' });
    closePdf();
    await pending;
    expect(getPluginUiRequest()).toBeNull();
  });

  it('rejects what is not a Blob', async () => {
    await expect(showPdf('blob:x' as unknown as Blob)).rejects.toThrow(TypeError);
    expect(getPluginUiRequest()).toBeNull();
  });

  it('a map picker opened meanwhile closes it', async () => {
    const pending = showPdf(new Blob(['x']));
    const pick = openGeoPicker();
    await pending;
    expect(getPluginUiRequest()).toMatchObject({ kind: 'pick' });
    settleGeoPick(null);
    await pick;
  });
});
