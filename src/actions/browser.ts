import fs from 'fs/promises';
import path from 'path';
import {
  chromium,
  firefox,
  webkit,
  type Browser,
  type BrowserContext,
  type Page,
} from 'playwright';
import type { Step, WafConfig } from '../index';
import { FAILED_LOAD_PREFIX, type RuntimeContext } from '../context';
import type { Logger } from '../logger';
import { waitForPendingRequests, watchNetwork } from '../network';
import { loadOptions } from './navigation';

const TAB_POLL_MS = 50;

export interface BrowserHandle {
  browser: Browser;
  page: Page;
}

export async function browserOpen(
  step: Step,
  context: RuntimeContext,
  _page: Page | null,
  _browser: Browser | null,
  logger: Logger,
  config: WafConfig,
): Promise<BrowserHandle> {
  const engine = config.browser.engine ?? 'chromium';
  const launcher = engine === 'firefox' ? firefox : engine === 'webkit' ? webkit : chromium;

  const launchOptions: Parameters<typeof chromium.launch>[0] = {
    headless: config.browser.headless,
  };

  const browser = await launcher.launch(launchOptions);

  const contextOptions: Parameters<Browser['newContext']>[0] = {};
  if (config.browser.viewport) {
    contextOptions.viewport = config.browser.viewport;
  }
  if (config.browser.userAgent) {
    contextOptions.userAgent = config.browser.userAgent;
  }
  if (config.browser.baseUrl) {
    contextOptions.baseURL = config.browser.baseUrl;
  }
  if (config.browser.ignoreHTTPSErrors !== undefined) {
    contextOptions.ignoreHTTPSErrors = config.browser.ignoreHTTPSErrors;
  }

  if (config.browser.storageState) {
    const resolved = path.resolve(config.browser.storageState);
    const exists = await fs.access(resolved).then(
      () => true,
      () => false,
    );
    if (exists) {
      contextOptions.storageState = resolved;
    } else {
      logger.info(`No storage state at "${resolved}", starting a fresh session`);
    }
  }

  let page: Page;
  try {
    const browserContext = await browser.newContext(contextOptions);
    // on the context, as a popup can get its first response before there is a page to listen on
    watchPages(browserContext, config, context, logger);
    page = await browserContext.newPage();

    if (step.argument) {
      logger.info(`Navigating to ${step.argument}`);
      await page.goto(step.argument, loadOptions(step));
    }
  } catch (err) {
    // The caller never gets a handle, so close here. A close failure must not mask `err`.
    await browser.close().catch(() => {});
    throw err;
  }

  context.trackBrowser(browser);
  return { browser, page };
}

/** Starts the network watch, console capture and dialog handling for every page of the context. */
function watchPages(
  browserContext: BrowserContext,
  config: WafConfig,
  context: RuntimeContext,
  logger: Logger,
): void {
  watchNetwork(browserContext, config.network, context);
  // recorded whatever the config says; `failOnConsoleError` is applied by the executor
  browserContext.on('console', (message) => {
    if (message.type() !== 'error') {
      return;
    }
    const text = message.text();
    const { url } = message.location();
    // Chromium's text for a failed load does not say which request it was
    context.recordConsoleError(
      text.startsWith(FAILED_LOAD_PREFIX) && url ? `${text} (${url})` : text,
    );
  });
  browserContext.on('weberror', (webError) =>
    context.recordConsoleError(`page error: ${webError.error().message}`),
  );
  browserContext.on('dialog', (dialog) => {
    // dismissing "leave this page?" would block the navigation that asked for it
    const leaving = dialog.type() === 'beforeunload';
    const accept = leaving || config.browser.dialogs === 'accept';
    const report = `${accept ? 'Accepted' : 'Dismissed'} ${dialog.type()} dialog: "${dialog.message()}"`;
    if (leaving || config.browser.dialogs !== undefined) {
      logger.info(report);
    } else {
      logger.warn(`${report}. Set browser.dialogs to "accept" to confirm dialogs`);
    }
    // the page may close before the answer arrives
    (accept ? dialog.accept() : dialog.dismiss()).catch(() => {});
  });
}

/**
 * Returns the tab later steps should use: `latest` (the default) is the newest one, `first` the
 * original. `latest` waits for a tab other than the current one to open.
 * Throws on any other `argument`, or if no such tab opens within the timeout.
 */
export async function switchTab(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<Page> {
  const which = step.argument ?? 'latest';
  if (which !== 'latest' && which !== 'first') {
    throw new Error(`switch-tab argument must be "latest" or "first", got "${which}"`);
  }
  const timeout = step.timeout ?? 10000;
  const deadline = timeout === 0 ? Infinity : Date.now() + timeout;
  const pick = (): Page | undefined => {
    const tabs = page.context().pages();
    const tab = which === 'first' ? tabs[0] : tabs.at(-1);
    return which === 'latest' && tab === page ? undefined : tab;
  };

  let next = pick();
  while (next === undefined) {
    if (Date.now() >= deadline) {
      throw new Error(`switch-tab: no other tab opened within ${timeout}ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, TAB_POLL_MS));
    next = pick();
  }
  await next.waitForLoadState('load', { timeout });
  logger.info(`Switched to the ${which} tab: ${next.url()}`);
  return next;
}

export async function browserClose(
  _step: Step,
  context: RuntimeContext,
  _page: Page,
  browser: Browser | null,
  logger: Logger,
): Promise<void> {
  if (!browser) {
    logger.info('No browser is open, nothing to close');
    return;
  }
  // responses still in flight would be lost with the browser
  await waitForPendingRequests(context);
  await browser.close();
  context.untrackBrowser(browser);
}
