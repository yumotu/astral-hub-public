// Retired conversations can be inspected, but never instantiate a sender.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPaSettings } from './pa-controls.mjs';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const output = resolve(process.argv[3] || join(tmpdir(), 'astral-pa-archive'));
await mkdir(output, { recursive: true });
const app = await startOfflineApp({
  repoRoot: fileURLToPath(new URL('../..', import.meta.url)),
  distDir: resolve(process.argv[2] || 'dist'),
  tag: 'pa-archive',
});
const results = [];
let browser;
async function verify(width, height) {
  const phone = width < 700;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: phone,
    hasTouch: phone,
    reducedMotion: 'reduce',
  });
  await signInContext(context, { ...app, theme: phone ? 'light' : 'dark' });
  const now = new Date().toISOString(),
    room = randomUUID(),
    oldId = randomUUID(),
    title = '沿岸观察';
  const native = { id: room, backend: 'pa', title, createdAt: now, updatedAt: now, count: 1 };
  const active = { origin: 'server', nativeId: room, runtime: { backend: 'pi', projectId: null } };
  const legacy = { id: oldId, active, segments: [active], title, updatedAt: now };
  const createRow = (input, status, conversationId = room) => ({
    payload: {
      id: randomUUID(),
      conversationId,
      input,
      attachments: [],
      projectId: null,
      access: 'read',
      mode: 'queue',
      parentId: null,
      thinkingLevel: 'off',
    },
    files: [],
    status,
    retrying: false,
    error: '',
    createdAt: now,
  });
  const old = createRow('核对旧观察笔记', 'unknown');
  const unrelated = createRow('不应显示的另一话题', 'unknown', randomUUID());
  const held = createRow('旧的待发送草稿', 'queued');
  const key = 'astral.outbox:' + JSON.stringify([app.server, app.owner.user.id, 'server']);
  const source = JSON.stringify([old, held, unrelated]);
  await context.addInitScript(
    ({ server, key, source }) => {
      if (location.origin === server) sessionStorage.setItem(key, source);
    },
    { server: app.server, key, source },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const root = page.locator('.pa-conversation');
  const button = (name) => root.getByRole('button', { name, exact: true });
  const visible = async (text) => root.getByText(text, { exact: true }).first().waitFor();
  const readStorage = () => page.evaluate((k) => sessionStorage.getItem(k), key);
  const writes = [],
    errors = [],
    lookups = [];
  let release;
  const hold = new Promise((resolve) => (release = resolve));
  page.on('pageerror', (e) => errors.push(e.message));
  const turn = {
    ...old.payload,
    status: 'done',
    createdAt: now,
    revision: 2,
    output: '已核实的旧回复',
    attachmentFiles: [],
    tools: [],
    thinking: '',
  };
  await context.route('**/*', async (route) => {
    const req = route.request(),
      { origin, pathname: path } = new URL(req.url());
    if (origin !== app.server) {
      errors.push('external');
      return route.abort();
    }
    const send = (json, status = 200) => route.fulfill({ json, status });
    if (req.method() !== 'GET' && /^\/api\/(pi|superagent|personal-agent|assistant)\//.test(path)) {
      writes.push(path);
      return send({ error: 'unexpected write' }, 409);
    }
    if (path === '/api/personal-agent/conversations')
      return send({ configured: true, conversations: [native] });
    if (path === '/api/personal-agent/conversations/' + room)
      return send({
        conversation: native,
        tasks: [{ ...turn, backend: 'pa', seq: 1, input: '星屿新消息', output: '仅在新话题可见' }],
      });
    if (path === '/api/assistant/conversations') return send({ conversations: [legacy] });
    if (path === '/api/pi/conversations/' + room) return send({ turns: [] });
    if (path === '/api/superagent/tasks') return send({ tasks: [], runtimes: ['DPH'] });
    // Let the shell read its normal task feed. Only an explicit lookup can ask for a single id.
    if (path === '/api/pi/tasks/updates') return route.continue();
    if (path.startsWith('/api/pi/tasks/')) {
      lookups.push(path);
      if (lookups.length === 1) return send({ task: { ...turn, input: '不应显示的伪回执' } });
      if (lookups.length === 2) {
        await hold;
        return send({ task: { ...turn, output: '已离开的房间' } }).catch(() => {});
      }
      if (lookups.length === 3) return send({ error: 'missing' }, 404);
      return send({ task: turn });
    }
    return route.continue();
  });
  async function select(id) {
    await openPaSettings(root);
    await root.getByRole('combobox', { name: '目标话题' }).selectOption(id);
    await page.keyboard.press('Escape');
  }
  try {
    await page.goto(app.server);
    await select('pa:' + room);
    await visible('仅在新话题可见');
    assert.equal(await root.locator('.pa-pending-turn').count(), 0);
    assert.equal(await readStorage(), source);
    await select(oldId);
    await visible(old.payload.input);
    await visible(held.payload.input);
    assert.deepEqual(lookups, []);
    assert.equal(await root.locator('.pa-pending-turn').count(), 2);
    assert.equal(await button('复制旧消息').count(), 2);
    for (const name of ['原编号重试', '重试发送', '取回到输入框', '发送消息', '停止回复'])
      assert.equal(await button(name).count(), 0, name);
    const lookup = button('核对发送结果');
    await lookup.click();
    await visible('回执与旧消息不符，未确认送达。');
    assert.doesNotMatch(await root.innerText(), /不应显示|仅在新话题可见|已核实的旧回复/);
    await page.screenshot({ path: join(output, width + '-archive.png') });
    await lookup.click();
    await visible('正在核对旧消息…');
    await select('pa:' + room);
    await visible('仅在新话题可见');
    release();
    await select(oldId);
    await lookup.click();
    await visible('暂未查到记录，可稍后再核对。');
    await lookup.click();
    await visible('已核实的旧回复');
    await visible(held.payload.input);
    assert.doesNotMatch(await root.innerText(), /已离开的房间|不应显示|仅在新话题可见/);
    assert.equal(await lookup.count(), 0);
    assert.deepEqual(lookups, Array(4).fill('/api/pi/tasks/' + old.payload.id));
    assert.equal(await readStorage(), source);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    results.push({
      width,
      height,
      lookups: lookups.length,
      mutations: writes.length,
      storageIntact: true,
      errors,
    });
    console.log('PASS', width, 'isolated archived receipts');
  } catch (error) {
    console.error((await root.innerText().catch(() => '')).slice(0, 460));
    await page.screenshot({ path: join(output, width + '-failure.png') }).catch(() => {});
    throw error;
  } finally {
    release();
    await context.close();
  }
}
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const [w, h] of [
    [320, 640],
    [1024, 640],
  ])
    await verify(w, h);
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
}
