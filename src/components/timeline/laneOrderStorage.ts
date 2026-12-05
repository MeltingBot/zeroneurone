/** Hand-made lane order of the timeline, kept per dossier and per grouping criterion (local to this browser) */

const storageKey = (dossierId: string) => `timelineLaneOrder_${dossierId}`;

function readAll(dossierId: string): Record<string, string[]> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey(dossierId)) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, string[]> : {};
  } catch {
    return {};
  }
}

export function loadLaneOrder(dossierId: string, criterion: string): string[] | null {
  const order = readAll(dossierId)[criterion];
  return Array.isArray(order) && order.every(key => typeof key === 'string') ? order : null;
}

export function saveLaneOrder(dossierId: string, criterion: string, order: string[]): void {
  try {
    localStorage.setItem(storageKey(dossierId), JSON.stringify({ ...readAll(dossierId), [criterion]: order }));
  } catch {
    // Storage full or unavailable: the order stays for this session only
  }
}

export function clearLaneOrder(dossierId: string, criterion: string): void {
  const all = readAll(dossierId);
  delete all[criterion];
  try {
    if (Object.keys(all).length === 0) localStorage.removeItem(storageKey(dossierId));
    else localStorage.setItem(storageKey(dossierId), JSON.stringify(all));
  } catch {
    // Storage unavailable: nothing saved to clear
  }
}
