import { defineConfig } from 'vite';

// Page de banc (npm run dev, puis /bench/index.html). Les jeux de données sont servis depuis data/.
// Pas d'en-têtes COOP/COEP : le VFS opfs-sahpool n'utilise pas SharedArrayBuffer.
export default defineConfig({
  server: { port: 5179, strictPort: true },
  optimizeDeps: {
    exclude: ['@sqlite.org/sqlite-wasm'],
    entries: ['bench/index.html', 'bench/crash.html', 'bench/ops.html', 'bench/recover.html'],
  },
  worker: { format: 'es' },
});
