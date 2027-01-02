import type { ActionType, WafConfig } from './index';

type Check = (value: unknown) => string | undefined;

interface ActionSpec {
  required?: readonly string[];
  optional?: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const text: Check = (value) => {
  if (typeof value === 'string') {
    return undefined;
  }
  return typeof value === 'number' || typeof value === 'boolean' || value instanceof Date
    ? 'must be text; put the value in quotes'
    : 'must be text';
};
const bool: Check = (value) => (typeof value === 'boolean' ? undefined : 'must be true or false');
const list: Check = (value) => (Array.isArray(value) ? undefined : 'must be a list');
const map: Check = (value) => (isRecord(value) ? undefined : 'must be a map of keys to values');
const milliseconds: Check = (value) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? undefined
    : 'must be a number of milliseconds, 0 or more';
const oneOf =
  (...allowed: string[]): Check =>
  (value) =>
    allowed.includes(value as string) ? undefined : `must be one of: ${allowed.join(', ')}`;
/** For a field whose full check lives elsewhere. */
const unchecked: Check = () => undefined;

const STEP_FIELDS: Record<string, Check> = {
  action: unchecked,
  label: text,
  selector: text,
  selectorType: oneOf('css', 'xpath'),
  ifExists: text,
  argument: text,
  target: text,
  onError: oneOf('fail', 'ignore'),
  timeout: milliseconds,
  waitUntil: oneOf('load', 'domcontentloaded', 'networkidle', 'commit'),
  state: oneOf('visible', 'hidden', 'attached', 'detached'),
  retry: unchecked, // retry.ts
  cookies: list,
  condition: map,
  steps: list,
  elseSteps: list,
  items: list,
  as: text,
  file: text,
  with: map,
  mode: oneOf('equals', 'contains', 'regex'),
  op: oneOf('eq', 'gte', 'lte'),
  soft: bool,
  kind: oneOf('timestamp', 'uuid', 'random'),
  prefix: text,
  store: text,
  waitForResponse: map,
};

// Accepted on every action, even one that has no use for it.
const COMMON_FIELDS = ['action', 'label', 'onError', 'ifExists', 'timeout', 'selectorType'];

const element = { required: ['selector'] };
const ACTIONS: Record<ActionType, ActionSpec> = {
  'browser-open': { optional: ['argument', 'waitUntil'] },
  'browser-close': {},
  'switch-tab': { optional: ['argument'] },
  'navigate': { required: ['argument'], optional: ['waitUntil'] },
  'reload': { optional: ['waitUntil'] },
  'go-back': { optional: ['waitUntil'] },
  'click': { required: ['selector'], optional: ['retry', 'waitForResponse'] },
  'type': { required: ['selector', 'argument'] },
  'clear': element,
  'press-key': { required: ['argument'], optional: ['waitForResponse'] },
  'select-option': { required: ['selector', 'argument'] },
  'hover': element,
  'set-input-files': { required: ['selector', 'argument'] },
  'set-checked': { required: ['selector', 'argument'] },
  'scroll-into-view': element,
  'scroll': { required: ['argument'] },
  'wait-for-selector': { required: ['selector'], optional: ['state', 'retry'] },
  'wait-for-navigation': { optional: ['retry'] },
  'wait-for-timeout': { optional: ['argument', 'retry'] },
  'scrape-text': { required: ['selector', 'target'] },
  'scrape-attribute': { required: ['selector', 'argument', 'target'] },
  'scrape-all': { required: ['selector', 'argument', 'target'] },
  'element-exists': { required: ['selector', 'target'] },
  'store-value': { required: ['argument', 'target'] },
  'log': { required: ['argument'] },
  'save-to-file': { required: ['argument', 'target'] },
  'screenshot': { optional: ['argument'] },
  'loop': { required: ['steps'], optional: ['condition', 'items', 'as'] },
  'if': { required: ['condition', 'steps'] },
  'if-else': { required: ['condition'], optional: ['steps', 'elseSteps'] },
  'break': {},
  'assert-text': { required: ['selector', 'argument'], optional: ['mode', 'soft'] },
  'assert-visible': { required: ['selector'], optional: ['soft'] },
  'assert-not-exists': { required: ['selector'], optional: ['soft'] },
  'assert-url': { required: ['argument'], optional: ['mode', 'soft'] },
  'assert-value': { required: ['selector', 'argument'], optional: ['mode', 'soft'] },
  'assert-count': { required: ['selector', 'argument', 'op'], optional: ['soft'] },
  'assert-equals': { required: ['argument', 'target'], optional: ['soft'] },
  'save-storage-state': { required: ['argument'] },
  'add-cookies': { required: ['cookies'] },
  'generate-value': { required: ['kind', 'store'], optional: ['prefix'] },
  'use': { required: ['file'], optional: ['with'] },
};

const NUMERIC_ARGUMENT = new Set(['assert-count', 'wait-for-timeout', 'scroll']);

const CONFIG_FIELDS: Record<string, Check> = {
  name: text,
  description: text,
  browser: map,
  variables: map,
  network: unchecked, // network.ts
  failureDir: text,
  steps: list,
  finally: list,
};
const FRAGMENT_FIELDS: Record<string, Check> = {
  name: text,
  description: text,
  steps: list,
  finally: list,
};
const BROWSER_FIELDS: Record<string, Check> = {
  headless: bool,
  engine: oneOf('chromium', 'firefox', 'webkit'),
  viewport: map,
  userAgent: text,
  storageState: text,
  baseUrl: text,
  ignoreHTTPSErrors: bool,
  failOnConsoleError: bool,
  defaultTimeout: unchecked, // retry.ts
  dialogs: oneOf('accept', 'dismiss'),
};
const pixels: Check = (value) =>
  Number.isInteger(value) ? undefined : 'must be a whole number, unquoted';
const VIEWPORT_FIELDS: Record<string, Check> = { width: pixels, height: pixels };
const COOKIE_FIELDS: Record<string, Check> = {
  name: text,
  value: text,
  url: text,
  domain: text,
  path: text,
  expires: (value) => (typeof value === 'number' ? undefined : 'must be a number, unquoted'),
  httpOnly: bool,
  secure: bool,
  sameSite: oneOf('Strict', 'Lax', 'None'),
};
const RESPONSE_FIELDS: Record<string, Check> = {
  url: text,
  method: text,
  status: (value) => (Number.isInteger(value) ? undefined : 'must be a whole number, unquoted'),
  store: text,
};
const CONDITION_FIELDS: Record<string, Check> = {
  type: oneOf('element-exists', 'context-equals', 'context-greater-than', 'context-contains'),
  selector: text,
  key: text,
  value: (value) =>
    ['string', 'number', 'boolean'].includes(typeof value)
      ? undefined
      : 'must be text, a number, true or false',
};

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

function suggestion(name: string, known: string[]): string {
  const [best] = known
    .map((candidate) => ({
      candidate,
      distance: editDistance(name.toLowerCase(), candidate.toLowerCase()),
    }))
    .sort((a, b) => a.distance - b.distance);
  return best.distance <= 2 ? ` (did you mean "${best.candidate}"?)` : '';
}

/** Checks each key of `record` against `fields`. An `undefined` value counts as absent. */
function checkFields(
  record: Record<string, unknown>,
  fields: Record<string, Check>,
  path: string,
  problems: string[],
): void {
  const prefix = path === '' ? '' : `${path}.`;
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) {
      continue;
    }
    if (!Object.hasOwn(fields, key)) {
      problems.push(`${prefix}${key}: unknown key${suggestion(key, Object.keys(fields))}`);
      continue;
    }
    const problem = fields[key](value);
    if (problem !== undefined) {
      problems.push(`${prefix}${key}: ${problem}`);
    }
  }
}

function checkCondition(condition: unknown, path: string, problems: string[]): void {
  if (!isRecord(condition)) {
    return;
  }
  checkFields(condition, CONDITION_FIELDS, path, problems);
  const needed = condition['type'] === 'element-exists' ? ['selector'] : ['key', 'value'];
  for (const key of ['type', ...needed]) {
    if (condition[key] === undefined) {
      problems.push(`${path}: missing "${key}"`);
    }
  }
}

function checkLoop(step: Record<string, unknown>, path: string, problems: string[]): void {
  const { condition, items, steps } = step;
  if ((condition === undefined) === (items === undefined)) {
    problems.push(`${path}: loop needs exactly one of "condition" or "items"`);
  }
  // nothing in an empty body could ever make the condition false
  if (condition !== undefined && Array.isArray(steps) && steps.length === 0) {
    problems.push(`${path}.steps: must not be empty in a loop with a condition`);
  }
}

function checkStep(step: unknown, path: string, breakAllowed: boolean, problems: string[]): void {
  if (!isRecord(step)) {
    problems.push(
      `${path}: must be a step with an "action"${step === null ? ', but is empty' : ''}`,
    );
    return;
  }
  const action = step['action'];
  if (typeof action !== 'string') {
    problems.push(`${path}: missing "action"`);
    return;
  }
  if (!Object.hasOwn(ACTIONS, action)) {
    const hint = suggestion(action, Object.keys(ACTIONS));
    problems.push(`${path}: unknown action "${action}"${hint}`);
    return;
  }

  checkFields(step, STEP_FIELDS, path, problems);

  const { required = [], optional = [] } = ACTIONS[action as ActionType];
  for (const key of required) {
    if (step[key] === undefined) {
      problems.push(`${path}: ${action} needs "${key}"`);
    }
  }
  // retry.ts reports a misplaced `retry`, and says where it is allowed
  const usable = [...COMMON_FIELDS, ...required, ...optional, 'retry'];
  for (const key of Object.keys(step)) {
    if (step[key] !== undefined && Object.hasOwn(STEP_FIELDS, key) && !usable.includes(key)) {
      // left alone, it would look like a check or setting that is in force
      problems.push(`${path}: ${action} does not use "${key}"`);
    }
  }

  checkCondition(step['condition'], `${path}.condition`, problems);
  const response = step['waitForResponse'];
  if (isRecord(response)) {
    checkFields(response, RESPONSE_FIELDS, `${path}.waitForResponse`, problems);
    if (response['url'] === undefined) {
      problems.push(`${path}.waitForResponse: missing "url"`);
    }
  }
  const cookies = step['cookies'];
  if (Array.isArray(cookies)) {
    cookies.forEach((cookie: unknown, i) => {
      const cookiePath = `${path}.cookies[${i}]`;
      if (isRecord(cookie)) {
        checkFields(cookie, COOKIE_FIELDS, cookiePath, problems);
      } else {
        problems.push(`${cookiePath}: must be a map of keys to values`);
      }
    });
  }
  const argument = step['argument'];
  if (NUMERIC_ARGUMENT.has(action) && typeof argument === 'string' && !argument.includes('{{')) {
    // assert.ts is stricter than the other two, which take the number a text starts with
    const invalid =
      action === 'assert-count'
        ? argument.trim() === '' || Number.isNaN(Number(argument))
        : Number.isNaN(parseFloat(argument)) && !(action === 'scroll' && argument === 'bottom');
    if (invalid) {
      problems.push(`${path}.argument: must be a number, got "${argument}"`);
    }
  }
  if (action === 'loop') {
    checkLoop(step, path, problems);
  }
  if (action === 'if-else' && step['steps'] === undefined && step['elseSteps'] === undefined) {
    problems.push(`${path}: if-else needs "steps" or "elseSteps"`);
  }
  if (action === 'break' && !breakAllowed) {
    problems.push(`${path}: break is only allowed inside a loop`);
  }

  const childBreak = breakAllowed || action === 'loop';
  checkSteps(step['steps'], `${path}.steps`, childBreak, problems);
  checkSteps(step['elseSteps'], `${path}.elseSteps`, childBreak, problems);
}

function checkSteps(steps: unknown, path: string, breakAllowed: boolean, problems: string[]): void {
  if (Array.isArray(steps)) {
    steps.forEach((step: unknown, i) => checkStep(step, `${path}[${i}]`, breakAllowed, problems));
  }
}

function withoutExtensions(source: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !key.startsWith('x-')));
}

function throwIfAny(problems: string[], what: string): void {
  if (problems.length > 0) {
    throw new Error(`${what}:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
  }
}

/**
 * Throws one error listing every unknown key, unknown action, missing field and wrong type in
 * `config`. Top-level keys starting with `x-` are ignored, so they can hold YAML anchors.
 * `retry`, `network`, `defaultTimeout` and tokens have their own checks.
 */
export function validateConfigShape(config: WafConfig): void {
  const problems: string[] = [];
  checkFields(withoutExtensions(config), CONFIG_FIELDS, '', problems);
  if (config.steps === undefined) {
    problems.push('missing "steps"');
  }
  if (isRecord(config.browser)) {
    checkFields(config.browser, BROWSER_FIELDS, 'browser', problems);
    const viewport: unknown = config.browser.viewport;
    if (isRecord(viewport)) {
      checkFields(viewport, VIEWPORT_FIELDS, 'browser.viewport', problems);
      for (const key of Object.keys(VIEWPORT_FIELDS)) {
        if (viewport[key] === undefined) {
          problems.push(`browser.viewport: missing "${key}"`);
        }
      }
    }
  } else if (config.browser === undefined) {
    problems.push('missing "browser"');
  }
  checkSteps(config.steps, 'steps', false, problems);
  checkSteps(config.finally, 'finally', false, problems);
  throwIfAny(problems, 'Invalid config');
}

/**
 * The same checks for a fragment file. `break` is allowed in its `steps`, since the config may
 * use the fragment inside a loop, but not in its `finally`.
 */
export function validateFragmentShape(fragment: object, name: string): void {
  const problems: string[] = [];
  const source = withoutExtensions(fragment);
  checkFields(source, FRAGMENT_FIELDS, '', problems);
  checkSteps(source['steps'], 'steps', true, problems);
  checkSteps(source['finally'], 'finally', false, problems);
  throwIfAny(problems, `Invalid fragment "${name}"`);
}
