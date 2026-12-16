import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',

  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'on-first-retry',
    // Use fresh storage state for each test to avoid IndexedDB persistence issues
    storageState: undefined,
  },

  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Ensure fresh context for each test
        launchOptions: {
          args: ['--disable-web-security'],
        },
      },
    },
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        // Headless Firefox turns WebGL off: forced on (software rendering), the map specs run
        launchOptions: { firefoxUserPrefs: { 'webgl.force-enabled': true } },
      },
    },
    // The dev server injects each stylesheet in module-evaluation order, so a
    // rule that only loses the cascade once CSS is extracted per chunk looks
    // fine here and breaks in production. Layout specs also run on the build.
    // Safari's engine, on demand: ZN_E2E_WEBKIT=1 npx playwright test --project=webkit
    ...(process.env.ZN_E2E_WEBKIT ? [{
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    }] : []),
    {
      name: 'chromium-build',
      testMatch: /canvas-(node-layout|export-png)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:4173' },
    },
    {
      name: 'firefox-build',
      testMatch: /canvas-(node-layout|export-png)\.spec\.ts/,
      use: { ...devices['Desktop Firefox'], baseURL: 'http://localhost:4173', launchOptions: { firefoxUserPrefs: { 'webgl.force-enabled': true } } },
    },
  ],

  webServer: [
    {
      command: 'npm run dev',
      url: 'http://localhost:5173',
      // The app alone, without this machine's vite.config.local.mjs
      env: { ZN_LOCAL_CONFIG: '0' },
      reuseExistingServer: !process.env.CI,
      timeout: 120 * 1000,
    },
    {
      command: 'npm run build && npm run preview -- --port 4173 --strictPort',
      url: 'http://localhost:4173',
      reuseExistingServer: !process.env.CI,
      timeout: 300 * 1000,
    },
  ],
});
