import { test as base } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The specs' `test`. Under WebKit each test gets a persistent context: an
 * ephemeral WebKit context refuses OPFS, as Safari's private browsing does,
 * and the app would fall back to its old storage. Other browsers keep
 * Playwright's own context.
 */
export const test = base.extend({
  context: async ({ browserName, context, playwright, headless, baseURL, locale, viewport, acceptDownloads, permissions, timezoneId, colorScheme, userAgent, deviceScaleFactor }, provide) => {
    if (browserName !== 'webkit') return provide(context);
    // An ASCII path (WebKit refuses one with accents, as a test title may
    // carry), removed after the test so that profiles do not pile up
    const dir = mkdtempSync(join(tmpdir(), 'zn-webkit-'));
    const persistent = await playwright.webkit.launchPersistentContext(dir, {
      headless, baseURL, locale, viewport, acceptDownloads, permissions, timezoneId, colorScheme, userAgent, deviceScaleFactor,
    });
    try {
      await provide(persistent);
    } finally {
      await persistent.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
});

export * from '@playwright/test';
