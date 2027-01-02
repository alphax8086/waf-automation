import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { chromium, type Browser } from 'playwright';
import path from 'path';
import { run } from '../../src/index';
import type { RunResult, Step, WafConfig } from '../../src/index';

const fixtureUrl = 'file://' + path.resolve(__dirname, '../fixtures/tabs-page.html');
const open: Step = { action: 'browser-open', argument: fixtureUrl };

function runSteps(steps: Step[], browser: Partial<WafConfig['browser']> = {}): Promise<RunResult> {
  return run({ config: { name: 'tabs', browser: { headless: true, ...browser }, steps } });
}

describe('switch-tab', () => {
  it('follows a tab that opens late, then returns to the first one', async () => {
    const result = await runSteps([
      open,
      { action: 'click', selector: '#open' },
      { action: 'switch-tab' },
      { action: 'assert-url', argument: 'page-two.html' },
      { action: 'switch-tab', argument: 'first' },
      { action: 'assert-text', selector: '#heading', argument: 'Original tab' },
    ]);

    expect(result.log.map((l) => l.error).filter(Boolean)).toEqual([]);
    expect(result.status).toBe('success');
  });

  it('fails when no other tab opens', async () => {
    const result = await runSteps([open, { action: 'switch-tab', timeout: 200 }]);

    expect(result.log[1].error).toBe('switch-tab: no other tab opened within 200ms');
  });

  it('rejects any other argument', async () => {
    const result = await runSteps([open, { action: 'switch-tab', argument: '2' }]);

    expect(result.log[1].error).toContain('must be "latest" or "first", got "2"');
  });
});

describe('browser.dialogs', () => {
  const remove: Step[] = [
    open,
    { action: 'click', selector: '#delete' },
    { action: 'assert-not-exists', selector: '#row', timeout: 300 },
  ];

  it('confirms with accept', async () => {
    expect((await runSteps(remove, { dialogs: 'accept' })).status).toBe('success');
  });

  it('cancels by default, with a warning that says why', async () => {
    expect((await runSteps(remove)).status).toBe('failed');
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Dismissed confirm dialog: "Delete it?"'),
    );
  });
});

describe('browsers are never left running', () => {
  let launched: Browser[];

  beforeEach(() => {
    launched = [];
    const launch = chromium.launch.bind(chromium);
    vi.spyOn(chromium, 'launch').mockImplementation(async (options) => {
      const browser = await launch(options);
      launched.push(browser);
      return browser;
    });
  });

  afterEach(async () => {
    await Promise.all(launched.map((browser) => browser.close()));
    vi.restoreAllMocks();
  });

  it.each<[string, Step[], RunResult['status']]>([
    ['no browser-close', [open], 'success'],
    ['browser-open twice', [open, open, { action: 'browser-close' }], 'success'],
    ['browser-open inside a block', [{ action: 'loop', items: [1], steps: [open] }], 'success'],
    ['a failed first navigation', [{ ...open, argument: 'file:///no/such/page.html' }], 'failed'],
  ])('closes everything after %s', async (_case, steps, status) => {
    expect((await runSteps(steps)).status).toBe(status);

    expect(launched.length).toBeGreaterThan(0);
    expect(launched.map((browser) => browser.isConnected())).toEqual(launched.map(() => false));
  });
});
