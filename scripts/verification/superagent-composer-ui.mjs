import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
const output = resolve(process.argv[2] || '/tmp/astral-superagent-demo');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
});
const results = [];
const inspect = (frame) =>
  frame.evaluate(() => {
    const area = document.querySelector('.superagent-caretaker-compose textarea'),
      toolbar = document.querySelector('.superagent-composer-toolbar'),
      send = document.querySelector('.superagent-caretaker-send'),
      chip = toolbar.querySelector('select');
    const style = getComputedStyle(area),
      button = getComputedStyle(send),
      cs = getComputedStyle(chip);
    return {
      textarea: {
        background: style.backgroundColor,
        border: style.borderTopWidth,
        shadow: style.boxShadow,
        outline: style.outlineStyle,
        textLeft: area.getBoundingClientRect().left + parseFloat(style.paddingLeft),
      },
      toolbar: {
        left: toolbar.getBoundingClientRect().left,
        width: toolbar.clientWidth,
        scrollWidth: toolbar.scrollWidth,
      },
      select: {
        appearance: cs.appearance,
        radius: cs.borderRadius,
        width: chip.getBoundingClientRect().width,
        height: chip.getBoundingClientRect().height,
        backgroundImage: cs.backgroundImage,
      },
      disabled: {
        value: send.disabled,
        opacity: button.opacity,
        background: button.backgroundColor,
        color: button.color,
        filter: button.filter,
      },
      documentOverflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
try {
  for (const width of [1360, 375, 320])
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        colorScheme: theme,
        timezoneId: 'Asia/Shanghai',
        offline: true,
      });
      const page = await context.newPage();
      const errors = [],
        network = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('request', (r) => {
        if (/^https?:/.test(r.url())) network.push(r.url());
      });
      await page.goto(
        pathToFileURL(
          join(
            output,
            width === 1360 ? 'superagent-cycles-desktop.html' : 'superagent-cycles-mobile.html',
          ),
        ).href +
          '?theme=' +
          theme,
      );
      const frame =
        width === 1360 ? page : await (await page.waitForSelector('iframe')).contentFrame();
      const area = frame.getByRole('textbox', { name: '和 SuperAgent 对话', exact: true });
      await area.waitFor();
      const empty = await inspect(frame);
      assert.equal(
        empty.textarea.background,
        'rgba(0, 0, 0, 0)',
        'textarea must blend with the rounded composer',
      );
      assert.equal(empty.textarea.border, '0px');
      assert.equal(empty.textarea.shadow, 'none');
      assert.equal(empty.textarea.outline, 'none');
      assert.equal(
        empty.select.appearance,
        'none',
        'runtime chip must not use native select chrome',
      );
      assert.ok(parseFloat(empty.select.radius) >= 8);
      assert.ok(empty.select.height >= 28 && empty.select.height <= 32);
      assert.equal(empty.disabled.opacity, '1', 'disabled send must remain crisp');
      assert.equal(empty.disabled.filter, 'none');
      assert.ok(empty.disabled.value);
      assert.ok(Math.abs(empty.textarea.textLeft - empty.toolbar.left) <= 1);
      assert.ok(empty.toolbar.scrollWidth <= empty.toolbar.width + 1 && !empty.documentOverflow);
      await page.screenshot({ path: join(output, `composer-${width}-${theme}-empty.png`) });
      const normalBorder = await area.evaluate(
        (e) => getComputedStyle(e.parentElement).borderColor,
      );
      await area.fill('只读查看演示工作区的变更情况');
      await page.waitForTimeout(220);
      const focusedBorder = await area.evaluate(
        (e) => getComputedStyle(e.parentElement).borderColor,
      );
      assert.notEqual(focusedBorder, normalBorder);
      const filled = await inspect(frame);
      assert.equal(filled.disabled.value, false);
      assert.equal(filled.disabled.opacity, '1');
      await page.screenshot({ path: join(output, `composer-${width}-${theme}-filled.png`) });
      await area.fill('');
      await frame.getByRole('combobox', { name: '执行器', exact: true }).selectOption('Remote');
      const target = frame.locator('.superagent-computer-target');
      await target.waitFor();
      const targetSelects = await target
        .locator('select')
        .evaluateAll((elements) =>
          elements.map((e) => ({
            appearance: getComputedStyle(e).appearance,
            radius: getComputedStyle(e).borderRadius,
            height: e.getBoundingClientRect().height,
            background: getComputedStyle(e).backgroundColor,
            width: e.getBoundingClientRect().width,
          })),
        );
      assert.equal(targetSelects.length, 2);
      for (const s of targetSelects) {
        assert.equal(s.appearance, 'none');
        assert.ok(parseFloat(s.radius) >= 8 && s.height >= 28 && s.width > 50);
      }
      await page.waitForTimeout(220);
      const relay = await inspect(frame);
      assert.equal(relay.disabled.value, true);
      assert.equal(relay.disabled.background, empty.disabled.background);
      assert.ok(relay.toolbar.scrollWidth <= relay.toolbar.width + 1 && !relay.documentOverflow);
      await page.screenshot({ path: join(output, `composer-${width}-${theme}-relay.png`) });
      assert.deepEqual(errors, []);
      assert.deepEqual(network, []);
      results.push({
        width,
        height: 900,
        theme,
        offline: true,
        empty,
        focusedBorder,
        normalBorder,
        filled: filled.disabled,
        relay: relay.select,
        relayDisabled: relay.disabled,
        targetSelects,
        pageErrors: errors,
        networkRequests: network.length,
        screenshots: ['empty', 'filled', 'relay'].map((s) => `composer-${width}-${theme}-${s}.png`),
      });
      await context.close();
    }
  await writeFile(
    join(output, 'composer-ui-results.json'),
    JSON.stringify({ at: new Date().toISOString(), results }, null, 2) + '\n',
  );
  console.log(
    JSON.stringify(
      {
        groups: results.length,
        errors: 0,
        overflow: false,
        screenshots: results.flatMap((x) => x.screenshots),
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
