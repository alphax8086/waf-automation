import { describe, it, expect, vi } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import {
  classifyStatus,
  parseThreshold,
  validateNetwork,
  waitForPendingRequests,
  watchNetwork,
} from './network';
import { RuntimeContext } from './context';
import { Logger } from './logger';

const makeContext = (): RuntimeContext =>
  new RuntimeContext({ name: 't', browser: { headless: true }, steps: [] }, new Logger());

describe('parseThreshold', () => {
  it.each([
    ['>=500', [500, 503], [499]],
    ['<=299', [200, 299], [300]],
    ['>400', [401], [400]],
    ['<400', [399], [400]],
    ['==404', [404], [405]],
    ['404', [404], [403, 405]],
    [' >= 500 ', [500], [499]],
  ])('%s', (spec, matching, other) => {
    const test = parseThreshold(spec);
    expect(matching.every(test)).toBe(true);
    expect(other.some(test)).toBe(false);
  });

  it('accepts a number, as YAML gives it', () => {
    expect(parseThreshold(404 as unknown as string)(404)).toBe(true);
  });

  it.each(['', '5xx', '>=', '=500', '!=500', '50', '5000', '>=500 or 404', null])(
    'rejects %j',
    (spec) => {
      expect(() => parseThreshold(spec as string)).toThrow('Invalid network threshold');
    },
  );
});

describe('classifyStatus', () => {
  const network = { failOn: '>=500', warnOn: '>=400' };

  it.each([
    [503, 'fail'],
    [404, 'warn'],
    [200, undefined],
  ])('%i → %s', (status, severity) => {
    expect(classifyStatus(status, network)).toBe(severity);
  });

  it('records nothing without a config', () => {
    expect(classifyStatus(500, undefined)).toBeUndefined();
  });
});

describe('validateNetwork', () => {
  it.each([undefined, {}, { failOn: '>=500', ignore: ['**/*.png', 'regex:/health$'] }])(
    'accepts %j',
    (network) => {
      expect(() => validateNetwork(network)).not.toThrow();
    },
  );

  it.each([
    [null, 'must be an object'],
    ['>=500', 'must be an object'],
    [{ failon: '>=500' }, 'Unknown network key(s): failon'],
    [{ failOn: '>=500', warn: 1, toString: 2 }, 'Unknown network key(s): warn, toString'],
    [{ warnOn: 'bad' }, 'Invalid network threshold'],
    [{ ignore: '**/*.png' }, 'must be a list'],
    [{ ignore: [1] }, 'must be a list'],
    [{ ignore: ['regex:('] }, 'Invalid regular expression'],
  ])('rejects %j', (network, message) => {
    expect(() => validateNetwork(network)).toThrow(message);
  });
});

describe('watching a browser context', () => {
  function fakeContext() {
    const listeners = new Map<string, (arg?: unknown) => void>();
    const on = vi.fn((event: string, listener: (arg?: unknown) => void) => {
      listeners.set(event, listener);
    });
    const emit = (event: string, arg?: unknown): void => listeners.get(event)?.(arg);
    return { browserContext: { on } as unknown as BrowserContext, on, emit };
  }
  const tab = {} as Page;
  const request = (url: string, page = tab, serviceWorker: object | null = null) => ({
    url: () => url,
    method: () => 'GET',
    frame: () => ({ page: () => page }),
    serviceWorker: () => serviceWorker,
  });
  const response = (url: string, status: number, source = request(url)) => ({
    url: () => url,
    status: () => status,
    request: () => source,
  });

  it('attaches nothing without failOn or warnOn', () => {
    const { browserContext, on } = fakeContext();
    watchNetwork(browserContext, undefined, makeContext());
    watchNetwork(browserContext, { ignore: ['**'] }, makeContext());
    expect(on).not.toHaveBeenCalled();
  });

  it('records only out-of-range responses that are not ignored', () => {
    const { browserContext, emit } = fakeContext();
    const context = makeContext();
    watchNetwork(browserContext, { failOn: '>=500', ignore: ['**/skip'] }, context);

    emit('response', response('http://a/ok', 200));
    emit('response', response('http://a/skip', 500));
    emit('response', response('http://a/bad', 500));

    expect(context.tagPendingNetworkEvents(0, 's')).toEqual([
      expect.objectContaining({ url: 'http://a/bad', method: 'GET', severity: 'fail' }),
    ]);
  });

  it.each(['requestfinished', 'requestfailed', 'pageclose'])(
    'waits for an unfinished request until %s',
    async (event) => {
      const { browserContext, emit } = fakeContext();
      const context = makeContext();
      watchNetwork(browserContext, { failOn: '>=500' }, context);
      const pending = request('http://a/slow');
      emit('request', pending);
      setTimeout(() => emit(event, event === 'pageclose' ? tab : pending), 60);

      const start = Date.now();
      await waitForPendingRequests(context, 5000);

      expect(Date.now() - start).toBeGreaterThanOrEqual(50);
      expect(Date.now() - start).toBeLessThan(2000);
    },
  );

  it('gives up after the timeout, and does not wait for ignored URLs', async () => {
    const { browserContext, emit } = fakeContext();
    const context = makeContext();
    watchNetwork(browserContext, { failOn: '>=500', ignore: ['**/poll'] }, context);

    emit('request', request('http://a/poll'));
    let start = Date.now();
    await waitForPendingRequests(context, 5000);
    expect(Date.now() - start).toBeLessThan(1000);

    emit('request', request('http://a/never'));
    start = Date.now();
    await waitForPendingRequests(context, 80);
    expect(Date.now() - start).toBeGreaterThanOrEqual(70);
  });

  it('keeps waiting for other tabs when one closes, and for a request with no page yet', async () => {
    const opening = {
      ...request('http://a/opening'),
      frame: () => {
        throw new Error('Frame for this navigation request is not available');
      },
    };
    for (const other of [request('http://a/slow', {} as Page), opening]) {
      const { browserContext, emit } = fakeContext();
      const context = makeContext();
      watchNetwork(browserContext, { failOn: '>=500' }, context);
      emit('request', request('http://a/hanging'));
      emit('request', other);
      emit('pageclose', tab);

      let start = Date.now();
      await waitForPendingRequests(context, 80);
      expect(Date.now() - start).toBeGreaterThanOrEqual(70);

      emit('requestfinished', other);
      start = Date.now();
      await waitForPendingRequests(context, 5000);
      expect(Date.now() - start).toBeLessThan(1000);
    }
  });

  it('skips requests made by a service worker', async () => {
    const { browserContext, emit } = fakeContext();
    const context = makeContext();
    watchNetwork(browserContext, { failOn: '>=500' }, context);
    const fromWorker = request('http://a/bad', tab, {});

    emit('request', fromWorker);
    emit('response', response('http://a/bad', 500, fromWorker));

    const start = Date.now();
    await waitForPendingRequests(context, 5000);
    expect(Date.now() - start).toBeLessThan(1000);
    expect(context.tagPendingNetworkEvents(0, 's')).toEqual([]);
  });
});
