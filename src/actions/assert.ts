import { errors, type Browser, type Page } from 'playwright';
import type { Step } from '../index';
import type { RuntimeContext } from '../context';
import type { Logger } from '../logger';
import { resolveSelector } from './wait';

const DEFAULT_TIMEOUT_MS = 10000;
const POLL_MS = 100;
const NOT_FOUND = '<element not found>';

/** A mistake in the step config, not an assertion result. `soft: true` must not soften it. */
export class AssertionConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssertionConfigError';
  }
}

/** The page does not match yet. Unlike any other error, it may pass on a later look. */
class AssertionFailure extends Error {}

function assertionError(step: Step, detail: string): AssertionFailure {
  return new AssertionFailure(
    `Assertion failed [${step.label ?? step.action}] (${step.action}): ${detail}`,
  );
}

// Replaces only Playwright's timeout; other errors (bad selector, closed page) pass through.
async function failOnTimeout(wait: Promise<unknown>, failure: Error): Promise<void> {
  try {
    await wait;
  } catch (err) {
    throw err instanceof errors.TimeoutError ? failure : err;
  }
}

function matches(actual: string, expected: string, mode: NonNullable<Step['mode']>): boolean {
  switch (mode) {
    case 'equals':
      return actual === expected;
    case 'contains':
      return actual.includes(expected);
    case 'regex':
      return new RegExp(expected).test(actual);
  }
}

function mismatch(step: Step, actual: string): Error {
  const mode = step.mode ?? 'contains';
  return assertionError(step, `expected ${mode} "${step.argument ?? ''}", got "${actual}"`);
}

function compare(step: Step, actual: string): void {
  if (!matches(actual, step.argument ?? '', step.mode ?? 'contains')) {
    throw mismatch(step, actual);
  }
}

/**
 * Repeats `check` until it stops throwing an assertion failure or the step timeout runs out, then
 * throws the last failure. Any other error is thrown at once. As in Playwright, 0 is no limit.
 * `check` gets the time left, for its own waits.
 */
async function poll(step: Step, check: (timeLeft: number) => Promise<void> | void): Promise<void> {
  const timeout = step.timeout ?? DEFAULT_TIMEOUT_MS;
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      // never so short that reading an element that is there could time out
      await check(timeout === 0 ? 0 : Math.max(deadline - Date.now(), 1000));
      return;
    } catch (err) {
      const mayPassLater =
        err instanceof AssertionFailure ||
        // the page is navigating, and the next look sees the new one
        (err instanceof Error && err.message.includes('Execution context was destroyed'));
      if (!mayPassLater || (timeout !== 0 && Date.now() + POLL_MS > deadline)) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }
}

/** Waits for the element to be visible, then for what `read` returns to match `argument`. */
async function pollElement(
  step: Step,
  page: Page,
  selector: string,
  read: (options: { timeout: number }) => Promise<string>,
): Promise<void> {
  const start = Date.now();
  const timeout = step.timeout ?? DEFAULT_TIMEOUT_MS;
  await failOnTimeout(page.waitForSelector(selector, { timeout }), mismatch(step, NOT_FOUND));
  const left = timeout === 0 ? 0 : Math.max(timeout - (Date.now() - start), 1);
  await poll({ ...step, timeout: left }, async (timeLeft) => {
    let actual: string;
    try {
      actual = await read({ timeout: timeLeft });
    } catch (err) {
      if (!(err instanceof errors.TimeoutError)) {
        throw err;
      }
      throw mismatch(step, NOT_FOUND);
    }
    compare(step, actual);
  });
}

/**
 * Waits for an element's trimmed text to match `argument`, using `mode` (default `contains`).
 * Throws if the element does not appear or the text does not match in time.
 */
export async function assertText(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  logger.info(`Asserting text of "${selector}"`);
  await pollElement(step, page, selector, async (options) =>
    ((await page.textContent(selector, options)) ?? '').trim(),
  );
}

/** Throws if no element matching `selector` becomes visible within the timeout. */
export async function assertVisible(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  logger.info(`Asserting "${selector}" is visible`);
  await failOnTimeout(
    page.waitForSelector(selector, {
      state: 'visible',
      timeout: step.timeout ?? DEFAULT_TIMEOUT_MS,
    }),
    assertionError(step, `expected element "${selector}" to be visible`),
  );
}

/** Throws if an element matching `selector` is still attached after the timeout. */
export async function assertNotExists(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  logger.info(`Asserting "${selector}" does not exist`);
  if ((await page.$(selector)) === null) {
    return;
  }
  await failOnTimeout(
    page.waitForSelector(selector, {
      state: 'detached',
      timeout: step.timeout ?? DEFAULT_TIMEOUT_MS,
    }),
    assertionError(step, `expected element "${selector}" to not exist`),
  );
}

/** Waits for the page URL to match `argument`, using `mode` (default `contains`). */
export function assertUrl(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  logger.info('Asserting page URL');
  return poll(step, () => compare(step, page.url()));
}

/**
 * Waits for an input's value to match `argument`, using `mode` (default `contains`).
 * Throws if the element does not appear or the value does not match in time.
 */
export async function assertValue(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  logger.info(`Asserting value of "${selector}"`);
  await pollElement(step, page, selector, (options) => page.inputValue(selector, options));
}

/**
 * Waits for the number of elements matching `selector` to compare with `argument` as `op` says.
 * Throws `AssertionConfigError` if `op` is missing or unknown, or `argument` is not a number.
 */
export async function assertCount(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const comparisons = {
    eq: (a: number, b: number) => a === b,
    gte: (a: number, b: number) => a >= b,
    lte: (a: number, b: number) => a <= b,
  };
  const op = step.op;
  if (op === undefined || !Object.hasOwn(comparisons, op)) {
    throw new AssertionConfigError('assert-count requires "op" to be one of: eq, gte, lte');
  }

  const selector = resolveSelector(step);
  const argument = step.argument ?? '';
  const expected = Number(argument);
  if (argument.trim() === '' || Number.isNaN(expected)) {
    throw new AssertionConfigError(`assert-count requires a number, got "${argument}"`);
  }
  logger.info(`Asserting count of "${selector}"`);
  await poll(step, async () => {
    const count = (await page.$$(selector)).length;
    if (!comparisons[op](count, expected)) {
      throw assertionError(step, `expected count ${op} ${expected}, got ${count}`);
    }
  });
}

/** Compares `argument` (expected) with `target` (actual). Both arrive already interpolated. */
export function assertEquals(
  step: Step,
  _context: RuntimeContext,
  _page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const expected = step.argument ?? '';
  const actual = step.target ?? '';
  logger.info('Asserting values are equal');
  return expected === actual
    ? Promise.resolve()
    : Promise.reject(assertionError(step, `expected equals "${expected}", got "${actual}"`));
}
