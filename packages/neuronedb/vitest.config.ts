import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
          environment: 'node',
          // Tests d'intégration du moteur (cycle de vie complet, chiffré, petits blocs) : jusqu'à
          // quelques secondes chacun, davantage quand les fichiers tournent en parallèle.
          testTimeout: 30_000,
        },
      },
    ],
  },
});
