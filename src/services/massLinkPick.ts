/**
 * The link of the DataLake's canvas under a click: its two ends, from the
 * links the mass layer drew last (MassLayer registers how to find one; the
 * canvas asks on a click that hit no dot). Nothing is read.
 */
export type MassLinkPick = (x: number, y: number, r: number) => { a: { id: string; label: string }; b: { id: string; label: string } } | null;

let picker: MassLinkPick | null = null;

export function setMassLinkPicker(p: MassLinkPick | null): void {
  picker = p;
}

export function pickMassLink(x: number, y: number, r: number): ReturnType<MassLinkPick> {
  return picker ? picker(x, y, r) : null;
}

/** Squared distance from (x, y) to the segment (ax, ay)–(bx, by). */
export function segmentDistance2(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len));
  return (ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2;
}
