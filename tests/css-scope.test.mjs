import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCss, stripComments, stylesheets } from '../scripts/verification/ui-style-metrics.mjs';

const root = fileURLToPath(new URL('../web/src/', import.meta.url));
const styles = async (file) => stripComments(await readFile(join(root, file), 'utf8'));

test('the style inventory includes nested shell controls with portable paths', async () => {
  const paths = await stylesheets(root);
  for (const name of ['choice-field', 'choice-search', 'toolbar-popover'])
    assert.ok(paths.includes('shell/' + name + '.css'));
});

test('high-traffic views consume theme colours rather than local hex literals', async () => {
  const theme = await styles('theme.css');
  const tokens = new Set(Array.from(theme.matchAll(/(--[\w-]+)\s*:/g), ([, key]) => key));
  for (const file of ['style', 'explore', 'learning', 'mail-schedule', 'assistant-deepseek']) {
    const css = await styles(file + '.css');
    const literal = /#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})\b/i;
    for (const rule of parseCss(css).rules) {
      const body = css.slice(rule.start, rule.end);
      assert.ok(!literal.test(body), file + '.css ' + rule.selector + ' should use a colour token');
    }
    for (const [, key] of css.matchAll(/var\((--(?:allocation-|mail-dialog-|mail-switch-|shadow-ink-|message-paper|diff-|explore-(?:link|branch|brand|action)-)[\w-]*)\)/g))
      assert.ok(tokens.has(key), file + '.css references undefined theme token ' + key);
  }
});

test('shared page and dialog roots cannot acquire unscoped nested form rules', async () => {
  // Preserve existing control sizing and motion. New selectors must target their own component.
  const existing = new Set([
    'personal-agent.css .pa-page select',
    'personal-agent.css .pa-source textarea',
    'theme.css .pa-page button',
    'theme.css .pa-page button:active:not(:disabled)',
    'explore.css .explore-page button:disabled',
  ]);
  const rootControl = /\.(?:pa-(?:page|source|panel|sheet|conversation)|assistant-workspace|explore-page|learning-page|mail-page|mail-schedule-page|workspace|app-shell)\s+(?:form|textarea|select|input|fieldset|button)(?![\w.-])/;
  const violations = [];
  for (const file of await stylesheets(root)) {
    for (const { selector } of parseCss(await styles(file)).rules) {
      for (const item of selector.split(',')) {
        const key = file + ' ' + item.trim().replace(/\s+/g, ' ');
        if (rootControl.test(item) && !existing.has(key)) violations.push(key);
      }
    }
  }
  assert.deepEqual(violations, [], 'Scope new form styles to their component or a direct child');
});
