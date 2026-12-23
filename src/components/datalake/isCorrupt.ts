/** A read refused because the base is damaged (the page then offers its recovery). */
export const isCorrupt = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === 'CORRUPT';
