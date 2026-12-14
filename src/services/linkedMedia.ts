/**
 * Media downloaded from URLs and attached to elements: the photos and videos
 * a link property points to (an imported SocialLinks post, a JSON field), on
 * the analyst's request. The browser fetches them directly, so a server that
 * refuses cross-origin downloads (CORS) or a link that expired fails: what
 * succeeds is attached, the rest is counted.
 */

import type { Property } from '../types';
import { urlsOf } from '../utils/textColumnType';

/** Largest file attached from a URL */
export const MEDIA_MAX_BYTES = 50 * 1024 * 1024;

/** Downloads run at the same time */
const CONCURRENCY = 4;

/** Whether a content type is a medium worth attaching: an image, a video, a sound or a PDF. */
export function isMediaType(type: string): boolean {
  const t = type.split(';')[0].trim().toLowerCase();
  return /^(image|video|audio)\//.test(t) || t === 'application/pdf';
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a',
  'application/pdf': 'pdf',
};

/** File name of a downloaded URL: the last segment of its path, with an extension told by its type when it has none. */
export function mediaFileName(url: string, type: string): string {
  let name = '';
  try { name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? ''); } catch { /* not a URL */ }
  name = name || 'media';
  const ext = EXTENSIONS[type.split(';')[0].trim().toLowerCase()];
  return ext && !/\.[a-z0-9]{2,5}$/i.test(name) ? `${name}.${ext}` : name;
}

/** URLs of the link properties of an element, in order and once each (a property may hold several, one per line). */
export function linkPropertyUrls(properties: readonly Property[]): string[] {
  const urls: string[] = [];
  for (const p of properties) {
    if (p.type !== 'link' || typeof p.value !== 'string' || !p.value.trim()) continue;
    for (const u of urlsOf(p.value) ?? []) {
      const url = u.startsWith('www.') ? `https://${u}` : u;
      if (!urls.includes(url)) urls.push(url);
    }
  }
  return urls;
}

export type MediaFetch = { file: File } | { failed: true } | { skipped: true };

/**
 * One URL downloaded as a file. `mediaOnly`: a response that is no medium
 * (a web page) is skipped rather than attached.
 */
export async function fetchMediaFile(url: string, mediaOnly: boolean): Promise<MediaFetch> {
  try {
    const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!res.ok) return { failed: true };
    const type = res.headers.get('content-type') ?? '';
    if (mediaOnly && !isMediaType(type)) return { skipped: true };
    const blob = await res.blob();
    if (blob.size > MEDIA_MAX_BYTES) return { failed: true };
    return { file: new File([blob], mediaFileName(url, type), { type: blob.type || type || 'application/octet-stream' }) };
  } catch {
    return { failed: true };
  }
}

export interface MediaJob { elementId: string; urls: string[] }

export interface MediaResult { ok: number; failed: number; skipped: number }

/** Downloads every URL of the jobs and attaches each file to its element. */
export async function downloadMedia(
  jobs: readonly MediaJob[],
  attach: (elementId: string, file: File) => Promise<unknown>,
  mediaOnly: boolean,
): Promise<MediaResult> {
  const tasks = jobs.flatMap((job) => job.urls.map((url) => ({ elementId: job.elementId, url })));
  const result: MediaResult = { ok: 0, failed: 0, skipped: 0 };
  // Downloads run a few ahead; files are attached one at a time, in URL order:
  // the same file reached by two URLs is stored once, and a carousel keeps its order.
  const fetches: Promise<MediaFetch>[] = [];
  for (let i = 0; i < tasks.length; i++) {
    for (let k = i; k < Math.min(i + CONCURRENCY, tasks.length); k++) {
      fetches[k] ??= fetchMediaFile(tasks[k].url, mediaOnly);
    }
    const got = await fetches[i];
    if ('skipped' in got) { result.skipped++; continue; }
    if ('failed' in got) { result.failed++; continue; }
    try {
      await attach(tasks[i].elementId, got.file);
      result.ok++;
    } catch {
      result.failed++;
    }
  }
  return result;
}
