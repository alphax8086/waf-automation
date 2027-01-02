import type { Browser, Page } from 'playwright';
import type { Step } from '../index';
import type { RuntimeContext } from '../context';
import type { Logger } from '../logger';

/** How long, and for what, a page load waits. An unset `timeout` leaves Playwright's own limit. */
export function loadOptions(step: Step): {
  waitUntil: NonNullable<Step['waitUntil']>;
  timeout: number | undefined;
} {
  return { waitUntil: step.waitUntil ?? 'networkidle', timeout: step.timeout };
}

export async function navigate(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const url = step.argument ?? '';
  logger.info(`Navigating to ${url}`);
  await page.goto(url, loadOptions(step));
}

export async function reload(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  logger.info('Reloading page');
  await page.reload(loadOptions(step));
}

export async function goBack(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  logger.info('Going back');
  await page.goBack(loadOptions(step));
}
