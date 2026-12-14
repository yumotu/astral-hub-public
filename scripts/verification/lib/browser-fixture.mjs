import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from '../offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

export async function launchChrome(options = {}) {
  const chromium = await loadChromium();
  return chromium.launch({ executablePath: chromePath, ...options });
}

export async function openSignedInContext(browser, options, account) {
  const context = await browser.newContext(options);
  try {
    await signInContext(context, account);
    return context;
  } catch (error) {
    await context.close();
    throw error;
  }
}

export const exactButton = (root, name) => root.getByRole('button', { name, exact: true });

export async function assertNoHorizontalOverflow(page, message) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), message);
}

export function writeResults(output, results, suffix = '') {
  return writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + suffix);
}

export async function startScenarioApp(options) {
  const app = await startOfflineApp({ repoRoot, ...options });
  return { ...app, [Symbol.asyncDispose]: app.close };
}

export async function openBrowserRun(output) {
  await mkdir(output, { recursive: true });
  const resources = new AsyncDisposableStack();
  return {
    async launch(options) {
      const browser = await launchChrome(options);
      resources.defer(() => browser.close());
      return browser;
    },
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  };
}

export function builtPaths([dist, output], defaultOutput, defaultDist = 'dist') {
  return { distDir: resolve(dist || defaultDist), output: resolve(output || defaultOutput) };
}

export const checkoutDist = join(repoRoot, 'dist');

export function selectViewportMatrix(argument, combinations) {
  const selection = (argument || '').trim();
  if (!selection) return combinations;
  return selection.split(',').map((item) => {
    const [size, theme] = item.trim().split(':');
    const match = combinations.find(({ size: [width, height], theme: candidate }) =>
      width + 'x' + height === size && candidate === theme,
    );
    if (!match) throw new Error('未知的组合：' + item);
    return match;
  });
}
