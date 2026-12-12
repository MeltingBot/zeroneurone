import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Property } from '../types';
import { downloadMedia, isMediaType, linkPropertyUrls, mediaFileName } from './linkedMedia';

afterEach(() => vi.unstubAllGlobals());

describe('linked media', () => {
  it('tells media from web pages', () => {
    expect(isMediaType('image/jpeg')).toBe(true);
    expect(isMediaType('video/mp4; codecs=avc1')).toBe(true);
    expect(isMediaType('application/pdf')).toBe(true);
    expect(isMediaType('text/html; charset=utf-8')).toBe(false);
    expect(isMediaType('')).toBe(false);
  });

  it('names a file after its URL, with an extension told by its type', () => {
    expect(mediaFileName('https://cdn.example/v/658989696_n.jpg?stp=x&oh=y', 'image/jpeg')).toBe('658989696_n.jpg');
    expect(mediaFileName('https://cdn.example/o1/v/AQOD', 'video/mp4')).toBe('AQOD.mp4');
    expect(mediaFileName('https://cdn.example/', '')).toBe('media');
  });

  it('lists the URLs of the link properties only, each once', () => {
    const props: Property[] = [
      { key: 'media', value: 'https://cdn.example/1.jpg\nhttps://cdn.example/2.jpg', type: 'link' },
      { key: 'image', value: 'https://cdn.example/1.jpg', type: 'link' },
      { key: 'site', value: 'www.example.org', type: 'link' },
      { key: 'note', value: 'https://cdn.example/3.jpg', type: 'text' },
    ];
    expect(linkPropertyUrls(props)).toEqual(['https://cdn.example/1.jpg', 'https://cdn.example/2.jpg', 'https://www.example.org']);
  });

  it('attaches the media, skips web pages, counts failures, sends no referrer nor cookie', async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.endsWith('.jpg')) return new Response(new Blob(['img'], { type: 'image/jpeg' }), { headers: { 'content-type': 'image/jpeg' } });
      if (url.endsWith('/p/abc')) return new Response('<html>', { headers: { 'content-type': 'text/html' } });
      if (url.endsWith('gone.mp4')) return new Response('', { status: 403 });
      throw new TypeError('Failed to fetch'); // CORS refused
    });
    vi.stubGlobal('fetch', fetchMock);
    const attached: string[] = [];
    const result = await downloadMedia([
      { elementId: 'a', urls: ['https://cdn.example/1.jpg', 'https://cdn.example/2.jpg', 'https://www.instagram.com/p/abc'] },
      { elementId: 'b', urls: ['https://cdn.example/gone.mp4', 'https://blocked.example/x'] },
    ], async (id, file) => { attached.push(`${id}:${file.name}`); }, true);
    expect(result).toEqual({ ok: 2, failed: 2, skipped: 1 });
    expect(attached.sort()).toEqual(['a:1.jpg', 'a:2.jpg']);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
  });

  it('downloads ahead but attaches one file at a time, in URL order', async () => {
    const delays: Record<string, number> = { '1': 30, '2': 0, '3': 10 };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      await new Promise((r) => setTimeout(r, delays[url.slice(-5, -4)] ?? 0));
      return new Response(new Blob(['x'], { type: 'image/png' }), { headers: { 'content-type': 'image/png' } });
    }));
    const order: string[] = [];
    let busy = false;
    let overlap = false;
    const attach = async (id: string, file: File) => {
      if (busy) overlap = true;
      busy = true;
      await new Promise((r) => setTimeout(r, 5));
      order.push(`${id}:${file.name}`);
      busy = false;
    };
    await downloadMedia([
      { elementId: 'a', urls: ['https://cdn.example/1.png', 'https://cdn.example/2.png'] },
      { elementId: 'b', urls: ['https://cdn.example/3.png'] },
    ], attach, true);
    expect(order).toEqual(['a:1.png', 'a:2.png', 'b:3.png']);
    expect(overlap).toBe(false);
  });

  it('attaches whatever comes back when not limited to media', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('doc', { headers: { 'content-type': 'text/plain' } })));
    const result = await downloadMedia([{ elementId: 'a', urls: ['https://x.example/a.txt'] }], async () => {}, false);
    expect(result).toEqual({ ok: 1, failed: 0, skipped: 0 });
  });
});
