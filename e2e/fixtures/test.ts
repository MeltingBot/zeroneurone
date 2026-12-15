import { test as base } from '@playwright/test';
import { mkdirSync } from 'node:fs';

/**
 * The specs' `test`. Under WebKit each test gets a persistent context: an
 * ephemeral WebKit context refuses OPFS, as Safari's private browsing does,
 * and the app would fall back to its old storage. Other browsers keep
 * Playwright's own context.
 */
export const test = base.extend({
  context: async ({ browserName, context, playwright, headless, baseURL, locale, viewport, acceptDownloads, permissions, timezoneId, colorScheme, userAgent, deviceScaleFactor }, provide, testInfo) => {
    if (browserName !== 'webkit') return provide(context);
    const dir = testInfo.outputPath('webkit-profile');
    mkdirSync(dir, { recursive: true });
    const persistent = await playwright.webkit.launchPersistentContext(dir, {
      headless, baseURL, locale, viewport, acceptDownloads, permissions, timezoneId, colorScheme, userAgent, deviceScaleFactor,
    });
    await provide(persistent);
    await persistent.close();
  },
});

export * from '@playwright/test';
