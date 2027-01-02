import { describe, it, expect } from 'vitest';
import { validateConfigShape, validateFragmentShape } from './validate';
import type { WafConfig } from './index';

const present = { type: 'element-exists', selector: '#x' };

/** Checks a config with the given steps; anything goes, as it does in a YAML file. */
function check(steps: unknown, extra: Record<string, unknown> = {}): () => void {
  const config = { name: 't', browser: { headless: true }, steps, ...extra };
  return () => validateConfigShape(config as unknown as WafConfig);
}

describe('validateConfigShape — valid configs', () => {
  it.each([
    [
      'common keys on any action',
      [{ action: 'reload', label: 'r', onError: 'ignore', timeout: 5 }],
    ],
    ['undefined values', [{ action: 'reload', selector: undefined }]],
    ['an empty string argument', [{ action: 'type', selector: '#x', argument: '' }]],
    [
      'break inside a block in a loop',
      [
        {
          action: 'loop',
          items: [1],
          steps: [{ action: 'if', condition: present, steps: [{ action: 'break' }] }],
        },
      ],
    ],
    ['if-else with only elseSteps', [{ action: 'if-else', condition: present, elseSteps: [] }]],
    [
      'a boolean condition value',
      [{ action: 'if', condition: { type: 'context-equals', key: 'a', value: true }, steps: [] }],
    ],
    [
      'a token in a numeric argument',
      [{ action: 'assert-count', selector: '#x', op: 'eq', argument: '{{ctx.n}}' }],
    ],
    ['scroll to the bottom', [{ action: 'scroll', argument: 'bottom' }]],
    ['a count', [{ action: 'assert-count', selector: '#x', op: 'eq', argument: ' 5 ' }]],
    [
      'a number with a unit, where the action reads only the number',
      [
        { action: 'wait-for-timeout', argument: '500ms' },
        { action: 'scroll', argument: '300px' },
      ],
    ],
    ['a timeout of 0', [{ action: 'reload', timeout: 0 }]],
  ])('accepts %s', (_case, steps) => {
    expect(check(steps)).not.toThrow();
  });

  it('accepts x- keys at the top level, for YAML anchors', () => {
    expect(check([{ action: 'reload' }], { 'x-login': [{ anything: 1 }] })).not.toThrow();
  });
});

describe('validateConfigShape — problems', () => {
  it.each([
    [
      'a mistyped key',
      { action: 'assert-text', selector: '#x', arguement: 'a' },
      'steps[0].arguement: unknown key (did you mean "argument"?)',
    ],
    [
      'the field it replaced',
      { action: 'assert-text', selector: '#x', arguement: 'a' },
      'steps[0]: assert-text needs "argument"',
    ],
    [
      'an unknown action',
      { action: 'clik', selector: '#x' },
      'unknown action "clik" (did you mean "click"?)',
    ],
    ['an action unlike any other', { action: 'teleport' }, 'unknown action "teleport"'],
    ['a missing action', { selector: '#x' }, 'steps[0]: missing "action"'],
    ['an empty entry', null, 'steps[0]: must be a step with an "action", but is empty'],
    ['a text entry', 'reload', 'steps[0]: must be a step with an "action"'],
    [
      'an unquoted number',
      { action: 'type', selector: '#x', argument: 123 },
      'steps[0].argument: must be text; put the value in quotes',
    ],
    ['a list for text', { action: 'log', argument: ['a'] }, 'steps[0].argument: must be text'],
    [
      'a quoted timeout',
      { action: 'reload', timeout: '5' },
      'steps[0].timeout: must be a number of milliseconds',
    ],
    [
      'a bad choice',
      { action: 'reload', onError: 'skip' },
      'steps[0].onError: must be one of: fail, ignore',
    ],
    [
      'a text soft flag',
      { action: 'assert-visible', selector: '#x', soft: 'yes' },
      'steps[0].soft: must be true or false',
    ],
    [
      'a count that is not a number',
      { action: 'assert-count', selector: '#x', op: 'eq', argument: 'one' },
      'steps[0].argument: must be a number, got "one"',
    ],
    [
      'a count with text after the number',
      { action: 'assert-count', selector: '#x', op: 'eq', argument: '5 items' },
      'steps[0].argument: must be a number, got "5 items"',
    ],
    [
      'a blank count',
      { action: 'assert-count', selector: '#x', op: 'eq', argument: ' ' },
      'steps[0].argument: must be a number, got " "',
    ],
    [
      'an infinite timeout',
      { action: 'reload', timeout: Infinity },
      'steps[0].timeout: must be a number of milliseconds',
    ],
    [
      'waitForResponse where it has no effect',
      { action: 'select-option', selector: '#x', argument: 'a', waitForResponse: { url: 'x' } },
      'steps[0]: select-option does not use "waitForResponse"',
    ],
    [
      'text given to a visibility check',
      { action: 'assert-visible', selector: '#x', argument: 'a' },
      'steps[0]: assert-visible does not use "argument"',
    ],
    [
      'waitForResponse without a url',
      { action: 'click', selector: '#x', waitForResponse: { method: 'POST' } },
      'steps[0].waitForResponse: missing "url"',
    ],
    [
      'a quoted response status',
      { action: 'click', selector: '#x', waitForResponse: { url: 'x', status: '200' } },
      'steps[0].waitForResponse.status: must be a whole number',
    ],
    [
      'steps that are not a list',
      { action: 'if', condition: present, steps: { action: 'reload' } },
      'steps[0].steps: must be a list',
    ],
    [
      'a problem in a child step',
      { action: 'if', condition: present, steps: [{ action: 'click' }] },
      'steps[0].steps[0]: click needs "selector"',
    ],
    [
      'a problem in an else step',
      { action: 'if-else', condition: present, elseSteps: [{ action: 'click' }] },
      'steps[0].elseSteps[0]: click needs "selector"',
    ],
    [
      'if-else with no steps at all',
      { action: 'if-else', condition: present },
      'steps[0]: if-else needs "steps" or "elseSteps"',
    ],
    [
      'a condition without a selector',
      { action: 'if', condition: { type: 'element-exists' }, steps: [] },
      'steps[0].condition: missing "selector"',
    ],
    [
      'a condition without a value',
      { action: 'if', condition: { type: 'context-equals', key: 'a' }, steps: [] },
      'steps[0].condition: missing "value"',
    ],
    [
      'a condition that is not a map',
      { action: 'if', condition: 'yes', steps: [] },
      'steps[0].condition: must be a map',
    ],
    [
      'a list as condition value',
      { action: 'if', condition: { type: 'context-equals', key: 'a', value: [] }, steps: [] },
      'steps[0].condition.value: must be text, a number',
    ],
    [
      'a loop with no body',
      { action: 'loop', condition: present, step: [] },
      'steps[0]: loop needs "steps"',
    ],
    [
      'a condition loop with an empty body',
      { action: 'loop', condition: present, steps: [] },
      'steps[0].steps: must not be empty',
    ],
    [
      'a loop with both sources',
      { action: 'loop', condition: present, items: [], steps: [{ action: 'reload' }] },
      'exactly one of "condition" or "items"',
    ],
    [
      'a loop with no source',
      { action: 'loop', steps: [{ action: 'reload' }] },
      'exactly one of "condition" or "items"',
    ],
    ['break outside a loop', { action: 'break' }, 'steps[0]: break is only allowed inside a loop'],
  ])('reports %s', (_case, step, message) => {
    expect(check([step])).toThrow(message);
  });

  it.each([
    ['a mistyped top-level key', { netwrok: {} }, 'netwrok: unknown key (did you mean "network"?)'],
    [
      'a mistyped browser key',
      { browser: { headless: true, baseURL: 'x' } },
      'browser.baseURL: unknown key (did you mean "baseUrl"?)',
    ],
    ['a missing browser', { browser: undefined }, 'missing "browser"'],
    [
      'a problem in finally',
      { finally: [{ action: 'click' }] },
      'finally[0]: click needs "selector"',
    ],
  ])('reports %s', (_case, extra, message) => {
    expect(check([{ action: 'reload' }], extra)).toThrow(message);
  });

  it('checks inside a cookie and the viewport', () => {
    const cookies = [{ name: 'a', value: 1, ulr: 'x' }, 'b'];
    const browser = { headless: true, viewport: { width: '800', heigth: 600 } };
    const run = check([{ action: 'add-cookies', cookies }], { browser });

    expect(run).toThrow('browser.viewport.heigth: unknown key (did you mean "height"?)');
    expect(run).toThrow('browser.viewport: missing "height"');
    expect(run).toThrow('browser.viewport.width: must be a whole number, unquoted');
    expect(run).toThrow('steps[0].cookies[0].value: must be text; put the value in quotes');
    expect(run).toThrow('steps[0].cookies[0].ulr: unknown key (did you mean "url"?)');
    expect(run).toThrow('steps[0].cookies[1]: must be a map of keys to values');
  });

  it('reports missing steps', () => {
    expect(check(undefined)).toThrow('missing "steps"');
  });

  it('lists every problem at once', () => {
    expect(check([{ action: 'click' }, { action: 'hover' }])).toThrow(
      'Invalid config:\n  - steps[0]: click needs "selector"\n  - steps[1]: hover needs "selector"',
    );
  });
});

describe('validateFragmentShape', () => {
  const steps = [{ action: 'reload' }];

  it('allows break in steps, as the fragment may be used in a loop, but not in finally', () => {
    expect(() => validateFragmentShape({ steps: [{ action: 'break' }] }, 'f')).not.toThrow();
    expect(() => validateFragmentShape({ steps, finally: [{ action: 'break' }] }, 'f')).toThrow(
      'finally[0]: break is only allowed inside a loop',
    );
  });

  it('rejects config keys a fragment would ignore', () => {
    expect(() => validateFragmentShape({ steps, browser: {} }, 'f.yaml')).toThrow(
      'Invalid fragment "f.yaml":\n  - browser: unknown key',
    );
  });
});
