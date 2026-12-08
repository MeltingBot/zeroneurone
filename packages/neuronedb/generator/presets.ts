import type { SizeName } from './types';

export interface SizePreset {
  /** Nombre total d'identifiants (personnes, relais, nouveau numéro, services). */
  identifiers: number;
  services: number;
  sites: number;
  calls: number;
  positions: number;
  messages: number;
}

/** Volumes de fond. Le scénario caché ajoute quelques centaines d'enregistrements par-dessus. */
export const PRESETS: Record<SizeName, SizePreset> = {
  small: { identifiers: 2_000, services: 5, sites: 150, calls: 50_000, positions: 20_000, messages: 10_000 },
  medium: { identifiers: 20_000, services: 10, sites: 600, calls: 500_000, positions: 200_000, messages: 100_000 },
  large: {
    identifiers: 200_000,
    services: 20,
    sites: 3_000,
    calls: 5_000_000,
    positions: 2_000_000,
    messages: 1_000_000,
  },
};

/** Période simulée : l'année 2025, en UTC. */
export const PERIOD_START = Date.UTC(2025, 0, 1);
export const DAYS = 365;
export const DAY_MS = 86_400_000;
export const HOUR_MS = 3_600_000;
