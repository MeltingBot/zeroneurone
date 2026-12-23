import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { VitePWA } from 'vite-plugin-pwa'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs'
import { execSync } from 'child_process'
import { resolve } from 'path'
import { pathToFileURL } from 'url'
import type { Plugin, PluginOption } from 'vite'

// Read version from package.json
const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'))

// Get git commit hash (short)
const getGitCommit = () => {
  try {
    return execSync('git rev-parse --short HEAD').toString().trim()
  } catch {
    return 'unknown'
  }
}

// Write version.json to the build output (dist/, or --outDir) for runtime version checking
function writeVersionFile(): Plugin {
  let outDir = 'dist'
  return {
    name: 'write-version-file',
    // closeBundle also fires when a dev or Vitest server closes, with Vitest's
    // placeholder outDir: write only for an actual build.
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      const data = JSON.stringify({
        version: pkg.version,
        buildTime: new Date().toISOString(),
      })
      mkdirSync(outDir, { recursive: true })
      writeFileSync(resolve(outDir, 'version.json'), data)
    },
  }
}

// Base path for deployments under a sub-directory (e.g. VITE_BASE=/Zeroneurone/).
// Defaults to the domain root. Normalised to a leading and trailing slash, as
// Vite and the router expect.
const base = `/${(process.env.VITE_BASE || '').replace(/^\/+|\/+$/g, '')}/`.replace(/\/\/$/, '/')
const escapedBase = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Dev HTTPS for phones, two fixes on top of basic-ssl:
 * - HTTP/1.1 only (TLS ALPN): over HTTP/2 with an untrusted certificate,
 *   Chrome on Android fails the hundreds of module requests of the dev server
 *   with ERR_TOO_MANY_RETRIES. basic-ssl merges its certificate into this.
 * - Node 22.21 calls server.shouldUpgradeCallback() on every upgrade request,
 *   but the HTTP/2 server Vite creates for HTTPS (allowHTTP1) does not define
 *   it: the HMR WebSocket crashed the dev server. Restores Node's default.
 */
function devHttpsFix(): Plugin {
  return {
    name: 'zn-dev-https-fix',
    config() {
      // ALPNCallback, not ALPNProtocols: Node's HTTP/2 server overwrites the latter
      return { server: { https: { ALPNCallback: () => 'http/1.1' } } }
    },
    configureServer(server) {
      const httpServer = server.httpServer as (typeof server.httpServer & {
        shouldUpgradeCallback?: (req: unknown) => boolean
      }) | null
      if (httpServer && typeof httpServer.shouldUpgradeCallback !== 'function') {
        httpServer.shouldUpgradeCallback = () => httpServer.listenerCount('upgrade') > 0
      }
    },
  }
}

/**
 * Vite plugins of this machine alone, from vite.config.local.mjs (ignored by
 * git) when it exists, e.g. to serve plugins under development. Its default
 * export is an array of Vite plugins. ZN_LOCAL_CONFIG=0 leaves it out (the
 * e2e tests run the app alone); never under Vitest.
 */
async function localPlugins(): Promise<PluginOption[]> {
  const file = resolve(import.meta.dirname, 'vite.config.local.mjs')
  if (process.env.ZN_LOCAL_CONFIG === '0' || process.env.VITEST || !existsSync(file)) return []
  const mod = await import(pathToFileURL(file).href)
  return mod.default ?? []
}

// https://vite.dev/config/
export default defineConfig({
  base,
  plugins: [
    // HTTPS=1 npm run dev -- --host: self-signed HTTPS to open the dev server
    // from a phone on the LAN. Over plain http on an IP, the browser withholds
    // crypto.subtle, crypto.randomUUID and geolocation (not a secure context).
    ...(process.env.HTTPS === '1' ? [devHttpsFix(), basicSsl()] : []),
    react(),
    tailwindcss(),
    ...(await localPlugins()),
    writeVersionFile(),
    {
      name: 'html-version',
      transformIndexHtml(html) {
        return html.replace(/%APP_VERSION%/g, pkg.version)
      },
    },
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'logo.png', 'logo-192.png', 'logo-512.png'],
      manifest: {
        name: 'ZeroNeurone',
        short_name: 'ZeroNeurone',
        description: 'Cognitive amplification tool for analysts and investigators - infinite whiteboard with graph analysis',
        theme_color: '#111827',
        background_color: '#ffffff',
        display: 'standalone',
        start_url: base,
        scope: base,
        icons: [
          {
            src: 'logo-192.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: 'logo-512.png',
            sizes: '512x512',
            type: 'image/png'
          },
          {
            src: 'logo-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,mjs,css,html,ico,png,svg,woff2}'],
        // "Share to ZeroNeurone" from Android (companion installed): receives
        // the share posted to m/share (share_target, companion.webmanifest)
        importScripts: ['share-target-sw.js'],
        navigateFallbackDenylist: [new RegExp(`^${escapedBase}version\\.json$`), new RegExp(`^${escapedBase}plugins/`)],
        // Exclude version.json and plugins from SW precache (always fetched fresh)
        globIgnores: ['version.json', 'plugins/**'],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024, // 5 MB
        // The plugin's default (^assets/) precaches everything under assets/
        // with revision null, i.e. as if its name carried a content hash. The
        // MapLibre worker files (maplibre-gl-worker.mjs, maplibre-gl-shared.mjs)
        // live there under fixed names: a browser kept the old copy forever
        // while the main chunk moved on, and the worker then misread the glyph
        // payload ("t.bitmap is undefined"). Only real Vite hashes skip the
        // revision now; every other file is revisioned by content.
        dontCacheBustURLsMatching: /^assets\/.+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/,
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/.*tile\.openstreetmap\.org/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'osm-tiles',
              expiration: {
                maxEntries: 500,
                maxAgeSeconds: 60 * 60 * 24 * 30 // 30 days
              }
            }
          }
        ]
      }
    })
  ],
  // MapLibre v6 loads its worker from a separate file (maplibre-gl-worker.mjs).
  // Vite's dependency optimizer does not emit it, so the worker 404s in dev:
  // MapLibre then parses no GeoJSON source at all — link lines, zones and any
  // other vector layer silently never render, with no error in the console.
  optimizeDeps: {
    exclude: ['maplibre-gl'],
  },
  // NeuroneDB lives in packages/neuronedb and is served from its sources: Vite
  // builds its Worker (new Worker(new URL(...))) like the app's own. TypeScript
  // reads its declarations instead (paths in tsconfig.app.json).
  resolve: {
    alias: [
      { find: /^neuronedb$/, replacement: resolve(import.meta.dirname, 'packages/neuronedb/src/index.ts') },
      { find: /^neuronedb\/parquet$/, replacement: resolve(import.meta.dirname, 'packages/neuronedb/src/parquet/index.ts') },
    ],
  },
  worker: { format: 'es' },
  server: {
    // Dev only: the local relay (node relay/index.js, port 4444) under
    // /relay, so a phone on the LAN reaches it as wss:// through the HTTPS
    // dev server (an HTTPS page cannot use a plain ws:// relay)
    proxy: {
      '/relay': {
        target: 'ws://localhost:4444',
        ws: true,
        rewrite: (path) => path.replace(/^\/relay/, '') || '/',
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        // Split the heavy vendors out of the entry chunk. They change far less
        // often than application code, so a release no longer invalidates them
        // in the browser cache.
        manualChunks(id) {
          // Locales are deliberately left alone: each is imported on demand by
          // i18n.ts, so grouping them would pull all eleven back into one
          // eagerly-loaded chunk.
          // Rollup's CommonJS interop helpers otherwise land in the jszip chunk,
          // which every page would then load for them
          if (id.startsWith('\0commonjs') || id.includes('commonjsHelpers')) return 'react';
          if (!id.includes('/node_modules/')) return undefined;
          // React and the state libraries get their own chunk: left unassigned,
          // Rollup files them into the first manual chunk depending on them
          // (xyflow), and every page — the mobile companion too — then loads
          // React Flow just to get React.
          if (/\/node_modules\/(react|react-dom|scheduler|zustand|use-sync-external-store)\//.test(id)) return 'react';
          if (id.includes('/@xyflow/')) return 'xyflow';
          if (id.includes('/graphology') || id.includes('/@dagrejs/')) return 'graph';
          if (/\/(yjs|y-websocket|y-indexeddb|lib0)\//.test(id)) return 'yjs';
          if (id.includes('/jszip/')) return 'jszip';
          return undefined;
        },
      },
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __GIT_COMMIT__: JSON.stringify(getGitCommit()),
  },
  test: {
    // Node by default: most suites are pure logic and start faster without a
    // DOM. Suites that need one opt in with `// @vitest-environment jsdom`
    // (jsdom, not happy-dom: DOMPurify misbehaves under happy-dom).
    environment: 'node',
    // Node 22.4+ (on by default from Node 25) has a global localStorage of its own that shadows jsdom's
    // and fails without a backing file: the suites that use localStorage break. Turned off in the workers.
    execArgv: ['--no-experimental-webstorage'],
    // Benchmarks are opt-in (npm run bench): they run for minutes.
    exclude: ['**/node_modules/**', '**/__benchmarks__/**'],
    projects: [
      {
        extends: true,
        test: { name: 'zn', include: ['src/**/*.test.{ts,tsx}', 'relay/**/*.test.js'] },
      },
      {
        // The engine's own tests (Node): full engine lifecycles, a few seconds each
        extends: true,
        test: { name: 'neuronedb', include: ['packages/neuronedb/tests/unit/**/*.test.ts'], testTimeout: 30_000 },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/services/**', 'src/db/**', 'src/stores/**', 'src/utils/**'],
      exclude: ['**/*.test.{ts,tsx}', '**/__tests__/**'],
    },
  },
})
