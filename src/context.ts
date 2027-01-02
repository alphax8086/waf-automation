import type { Browser } from 'playwright';
import type { Step, WafConfig } from './index';
import type { Logger } from './logger';

/** An out-of-range HTTP response, attributed to the step that was checked when it was picked up. */
export interface NetworkEvent {
  url: string;
  method: string;
  status: number;
  severity: 'fail' | 'warn';
  stepIndex: number;
  stepLabel: string;
}

/** How Chromium starts the console error it logs for a request that failed. */
export const FAILED_LOAD_PREFIX = 'Failed to load resource:';
/** The form for an HTTP error status, as opposed to a `net::` connection failure. */
export const HTTP_STATUS_LOAD_PREFIX = `${FAILED_LOAD_PREFIX} the server responded with a status of`;

type UntaggedNetworkEvent = Omit<NetworkEvent, 'stepIndex' | 'stepLabel'>;

export class RuntimeContext {
  private store: Map<string, unknown> = new Map();
  private logger: Logger;
  private pendingFinally: Step[][] = [];
  private preResolved: WeakSet<Step> = new WeakSet();
  private unresolved: WeakMap<Step, string[]> = new WeakMap();
  private openBrowsers: Set<Browser> = new Set();
  private untaggedNetwork: UntaggedNetworkEvent[] = [];
  private networkEvents: NetworkEvent[] = [];
  private pendingConsoleErrors: string[] = [];
  private capturedErrors: WeakSet<object> = new WeakSet();

  constructor(config: WafConfig, logger: Logger) {
    this.logger = logger;
    if (config.variables) {
      for (const [key, value] of Object.entries(config.variables)) {
        this.store.set(key, value);
      }
    }
  }

  set(key: string, value: unknown): void {
    this.store.set(key, value);
  }

  get(key: string): unknown {
    return this.store.get(key);
  }

  has(key: string): boolean {
    return this.store.has(key);
  }

  /** Queues one fragment call's cleanup steps to run at the end of the run. */
  addFinallySteps(steps: Step[]): void {
    this.pendingFinally.push([...steps]);
  }

  /** Returns a copy of the queued cleanup groups, oldest first. */
  getFinallySteps(): Step[][] {
    return this.pendingFinally.map((group) => [...group]);
  }

  /** Marks a step whose tokens are already resolved, so it is never interpolated again. */
  markPreResolved(step: Step): void {
    this.preResolved.add(step);
  }

  isPreResolved(step: Step): boolean {
    return this.preResolved.has(step);
  }

  /** Records the tokens that could not be resolved in an interpolated step. */
  markUnresolved(step: Step, tokens: string[]): void {
    this.unresolved.set(step, tokens);
  }

  getUnresolved(step: Step): string[] {
    return this.unresolved.get(step) ?? [];
  }

  /** Remembers a launched browser, so the run can close it if no step does. */
  trackBrowser(browser: Browser): void {
    this.openBrowsers.add(browser);
  }

  untrackBrowser(browser: Browser): void {
    this.openBrowsers.delete(browser);
  }

  /** Closes every browser still tracked and returns how many there were. Never throws. */
  async closeBrowsers(): Promise<number> {
    const open = [...this.openBrowsers];
    this.openBrowsers.clear();
    await Promise.all(open.map((browser) => browser.close().catch(() => {})));
    return open.length;
  }

  /** Buffers a response until a step is there to attribute it to. */
  recordNetworkEvent(event: UntaggedNetworkEvent): void {
    this.untaggedNetwork.push(event);
  }

  /** Attributes every buffered event to the step and returns just those. */
  tagPendingNetworkEvents(stepIndex: number, stepLabel: string): NetworkEvent[] {
    const tagged = this.untaggedNetwork.map((event) => ({ ...event, stepIndex, stepLabel }));
    this.untaggedNetwork = [];
    this.networkEvents.push(...tagged);
    return tagged;
  }

  /** Returns a copy of the attributed events, in the order they were tagged. */
  getNetworkEvents(): NetworkEvent[] {
    return [...this.networkEvents];
  }

  /** Buffers a page console error until a step is there to attach it to. */
  recordConsoleError(message: string): void {
    this.pendingConsoleErrors.push(message);
  }

  /** Returns the buffered console errors and empties the buffer. */
  drainConsoleErrors(): string[] {
    const drained = this.pendingConsoleErrors;
    this.pendingConsoleErrors = [];
    return drained;
  }

  /** Marks an error the step it came from has already handled. Non-objects cannot be marked. */
  markCaptured(error: unknown): void {
    if (typeof error === 'object' && error !== null) {
      this.capturedErrors.add(error);
    }
  }

  isCaptured(error: unknown): boolean {
    return typeof error === 'object' && error !== null && this.capturedErrors.has(error);
  }

  /**
   * Looks up a context key. An exact key wins, so names containing dots keep working; otherwise
   * it is read as a dot path into stored objects and arrays.
   */
  lookup(key: string): { found: boolean; value?: unknown } {
    if (this.store.has(key)) {
      return { found: true, value: this.store.get(key) };
    }
    const [root, ...path] = key.split('.');
    if (!this.store.has(root)) {
      return { found: false };
    }
    let value = this.store.get(root);
    for (const segment of path) {
      if (typeof value !== 'object' || value === null || !Object.hasOwn(value, segment)) {
        return { found: false };
      }
      value = (value as Record<string, unknown>)[segment];
    }
    return { found: true, value };
  }

  /** Replaces tokens in `str`. One that cannot be resolved is kept and passed to `onMissing`. */
  interpolate(str: string, onMissing?: (token: string) => void): string {
    // One pass for both prefixes: a value pulled from ctx is never re-scanned for env tokens.
    return str.replace(/\{\{(ctx|env)\.([^}]+)\}\}/g, (_match, source: string, key: string) => {
      if (source === 'env') {
        return this.resolveEnv(key, onMissing);
      }
      const { found, value: val } = this.lookup(key);
      if (found) {
        if (val === null || val === undefined) return '';
        if (typeof val === 'string') return val;
        if (typeof val === 'number' || typeof val === 'boolean') return String(val);
        return JSON.stringify(val);
      }
      this.logger.warn(`Interpolation token {{ctx.${key}}} not found in context — leaving as-is`);
      onMissing?.(`{{ctx.${key}}}`);
      return `{{ctx.${key}}}`;
    });
  }

  private resolveEnv(name: string, onMissing?: (token: string) => void): string {
    const value = Object.hasOwn(process.env, name) ? process.env[name] : undefined;
    if (value === undefined) {
      this.logger.warn(`Interpolation token {{env.${name}}} is not set — leaving as-is`);
      onMissing?.(`{{env.${name}}}`);
      return `{{env.${name}}}`;
    }
    this.logger.registerSecret(value);
    return value;
  }

  all(): Record<string, unknown> {
    return Object.fromEntries(this.store.entries());
  }
}
