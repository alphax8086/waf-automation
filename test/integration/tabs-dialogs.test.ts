import { describe, it, expect, afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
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

// real HTTP: a popup's first response has to arrive as it would from a site
describe('popups are watched from their first response', () => {
  const pages: Record<string, string> = {
    '/': `<link rel="icon" href="data:,">
      <button id="bad" onclick="window.open('/bad')">a</button>
      <button id="logs" onclick="window.open('/logs')">b</button>
      <button id="hangs" onclick="window.popup = window.open('/hangs')">c</button>
      <button id="close" onclick="window.popup.close()">d</button>`,
    '/logs': `<link rel="icon" href="data:,"><script>console.error('popup broke')</script>`,
    // in a worker, as the browser itself ends the page's own requests when the tab closes
    '/hangs': `<link rel="icon" href="data:,"><h1 hidden>Started</h1>
      <script>
        const code = "fetch('" + location.origin + "/never').then(() => postMessage(''))";
        const worker = new Worker(URL.createObjectURL(new Blob([code])));
        worker.onmessage = () => (document.querySelector('h1').hidden = false);
      </script>`,
  };
  let server: Server;
  let origin: string;
  let hanging: number;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const url = request.url ?? '';
      if (url === '/never') {
        hanging++;
        // started, so the popup can show that the request is out, but never finished
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('x');
        return;
      }
      response.writeHead(url in pages ? 200 : 500, { 'content-type': 'text/html' });
      response.end(pages[url] ?? '<link rel="icon" href="data:,">');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    hanging = 0;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  function runPopup(steps: Step[]): Promise<RunResult> {
    return run({
      config: {
        name: 'popups',
        browser: { headless: true },
        network: { failOn: '>=500' },
        steps: [
          { action: 'browser-open', argument: `${origin}/` },
          ...steps,
          { action: 'browser-close' },
        ],
      },
    });
  }

  it('fails the run when the first document is a 500, recorded once', async () => {
    const result = await runPopup([
      { action: 'click', selector: '#bad' },
      { action: 'wait-for-timeout', argument: '500' },
    ]);

    expect(result.status).toBe('failed');
    expect(result.networkEvents).toEqual([
      expect.objectContaining({ url: `${origin}/bad`, status: 500, severity: 'fail' }),
    ]);
  });

  it('records a console error from the first script, once', async () => {
    const result = await runPopup([
      { action: 'click', selector: '#logs' },
      { action: 'wait-for-timeout', argument: '500' },
    ]);

    expect(result.status).toBe('success');
    expect(result.log.flatMap((l) => l.consoleErrors ?? [])).toEqual(['popup broke']);
  });

  it('does not wait for a request of a tab that has closed', async () => {
    const result = await runPopup([
      { action: 'click', selector: '#hangs' },
      { action: 'switch-tab' },
      { action: 'assert-visible', selector: 'h1' },
      { action: 'switch-tab', argument: 'first' },
      { action: 'click', selector: '#close' },
      { action: 'wait-for-timeout', argument: '300' },
    ]);

    expect(result.status).toBe('success');
    expect(hanging).toBe(1);
    // the wait for requests in flight gives up after 2 seconds
    expect(result.log.at(-1)).toMatchObject({ action: 'browser-close' });
    expect(result.log.at(-1)?.durationMs).toBeLessThan(1500);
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
