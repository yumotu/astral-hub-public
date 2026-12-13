import assert from 'node:assert/strict';
import {createDemoPi} from '../web/src/full-demo-pi.ts';
import { createDemoPlanning } from '../web/src/full-demo-planning.mjs';
import test from 'node:test';
import { createFullDemoRouter, DEMO_USER } from '../web/src/full-demo-runtime.ts';
import { destinationFromNotification, destinationFromNotificationRef } from '../shared/app-entry.mjs';
import { checkFocusMove, moveDigest, moveIdentity } from '../shared/pa-focus-overlap.mjs';
import { focusNotes } from '../shared/pa-focus-time.mjs';

test('模拟日程也只接受与改期时段和最新安排匹配的确认', async () => {
  const ask = session();
  const path = '/superagent/agenda';
  const add = async (title, time) => (await ask(path, 'POST', {
    id: crypto.randomUUID(), date: '2099-12-09', time, title, kind: 'event', notes: focusNotes(15),
  })).data.item;
  const original = await add('合成专注', '16:00');
  const target = { ...original, time: '16:55' };
  const patch = async (rows) => ask(path + '/' + original.id, 'PATCH', {
    revision: 1, time: target.time,
    focusOverlaps: await moveDigest(moveIdentity(target, checkFocusMove(rows, target).proof)),
  });
  const meeting = await add('临时会议', '17:00');
  const stale = await patch([]);
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, 'AGENDA_FOCUS_CHANGED');
  const accepted = await patch([meeting]);
  assert.equal(accepted.data.item.time, '16:55');
  assert.equal(accepted.data.item.revision, 2);
  assert.equal((await patch([meeting])).status, 409);
});

test('demo schedules only unconfirmed positions and closes competing carry previews', async () => {
  const agenda = new Map();
  const route = createDemoPlanning(agenda, () => ({}), () => ({ date: '2030-01-02', time: '10:00' }));
  const path = '/api/personal-agent/runs';
  const create = async (body) => (await route(path, 'POST', { goal: '今天下午', ...body }).json()).run;
  const read = async (id) => (await route(path + '/' + id, 'GET').json()).run;
  const confirm = (id) => route(path + '/' + id + '/confirm', 'POST', { revision: 1, count: 1 });
  const initial = await create({ id: 'one', budget: 10, focus: [1,2].map(() => ({ title: '核对路线', cost: 10 })) });
  assert.equal(confirm(initial.id).status, 200);
  const carry = { carryFrom: initial.id, anchor: { date: '2030-01-02', zone: initial.zone } };
  const next = await create({ ...carry, id: 'two' });
  assert.deepEqual(next.plan.slots.map(i => i.id), ['2']);
  await create({ ...carry, id: 'other', anchor: { ...carry.anchor, date: '2030-01-03' } });
  assert.equal(agenda.size, 1);
  assert.equal(confirm(next.id).status, 200);
  assert.equal(confirm(next.id).status, 200);
  assert.equal((await read(initial.id)).receipt.continuedBy, next.id);
  assert.equal((await read('other')).continuedBy, next.id);
  assert.equal(confirm('other').status, 409);
  assert.equal(agenda.size, 2);
});

test('demo reopens expired plans without adding anything or changing the anchored date', async () => {
  let now = { date: '2030-01-02', time: '10:00' };
  const agenda = new Map();
  const route = createDemoPlanning(agenda, () => ({}), () => now);
  const path = '/api/personal-agent/runs';
  const initial = { id: 'first', goal: '明天上午安排资料', focus: [{ title: '核对路线图', cost: 20 }] };
  const { run } = await route(path, 'POST', initial).json();
  const anchor = { date: run.request.date, zone: run.zone };
  now = { date: anchor.date, time: '08:00' };
  assert.equal((await route(path + '/first', 'GET').json()).run.staleReason, 'started');
  const ack = { revision: run.revision, count: 1 };
  assert.equal(route(path + '/first/confirm', 'POST', ack).status, 409);
  const retry = { ...initial, id: 'second', anchor };
  const second = (await route(path, 'POST', retry).json()).run;
  assert.equal(second.request.date, '2030-01-03');
  assert.equal(second.plan.slots[0].start, '08:05');
  now = { date: '2030-01-04', time: '07:00' };
  assert.equal((await route(path, 'GET').json()).runs[0].staleReason, 'past');
  assert.equal(route(path, 'POST', { ...retry, id: 'third' }).status, 409);
  assert.equal(agenda.size, 0);
  const next = { ...retry, id: 'fourth', anchor: { ...anchor, date: '2030-01-05' } };
  assert.equal(route(path, 'POST', next).status, 202);
  const confirm = () => route(path + '/fourth/confirm', 'POST', ack);
  assert.equal(confirm().status, 200);
  now = { date: '2030-01-06', time: '08:00' };
  assert.equal(confirm().status, 200);
  assert.equal(agenda.size, 1);
  assert.equal([...agenda.values()][0].date, '2030-01-05');
});

function session(demoDelivery) {
  const route = createFullDemoRouter('https://demo.astral.invalid', demoDelivery);
  return async (path, method = 'GET', data, key) => {
    const response = await route(new Request('https://demo.astral.invalid/api' + path, {
      method,
      headers: { ...(data && { 'Content-Type': 'application/json' }), ...(key && { 'Idempotency-Key': key }) },
      ...(data && { body: JSON.stringify(data) }),
    }));
    return { status: response.status, data: await (path === '/pi/message' ? response.text() : response.json()) };
  };
}

test('演示探索重放导入与提问只落一张卡和一轮对话，显式另建允许同文', async () => {
  const ask = session();
  const create = (body, key = 'sample') => ask('/explore/conversations', 'POST', body, key);
  const body = { relation: 'root', title: '样本', importText: '独立合成的文献正文。' };
  const first = await create(body);
  assert.equal(first.status, 201);
  const conversationId = first.data.conversation.id;
  const check = () => ask('/explore', 'GET', undefined, 'sample');
  assert.equal((await check()).data.createdCardId, conversationId);
  assert.equal((await create({ ...body, importText: '不同原文' })).status, 409);
  const chat = text => ask('/explore/chat', 'POST', { conversationId, text }, 'sample');
  const turn = await chat('说明一下');
  assert.equal(turn.status, 200);
  assert.deepEqual(await chat('说明一下'), turn);
  assert.equal((await chat('其他问题')).status, 409);
  const replay = await create(body);
  assert.equal(replay.status, 200);
  assert.equal(replay.data.conversation.id, conversationId);
  assert.equal(replay.data.conversation.messages.length, 2);
  const note = text => ask('/explore/highlights', 'POST', { conversationId, quote: text }, 'sample');
  const entry = await note('独立合成');
  assert.equal(entry.status, 201);
  assert.equal((await note('独立合成')).status, 200);
  assert.equal((await note('其他正文')).status, 409);
  await ask('/explore/highlights/' + entry.data.highlight.id, 'DELETE');
  assert.equal((await note('独立合成')).status, 404);
  assert.notEqual((await create(body, 'another')).data.conversation.id, conversationId);
  await ask('/explore/conversations/' + conversationId, 'DELETE');
  assert.equal((await check()).data.createdCardId, conversationId);
  assert.equal((await create(body)).status, 404);
  assert.equal((await ask('/explore')).data.conversations.filter(c => c.title === '样本').length, 1);
});

test('演示通知能从编号读取对应简报，已读回执不虚增消息序号', async () => {
  const ask = session();
  const list = async () => (await ask('/notifications')).data;
  const { notifications: [notice], cursor, unread } = await list();
  assert.equal(unread, 1);
  assert.deepEqual(destinationFromNotificationRef(notice), { type:'notification', id:notice.id });
  const path = '/notifications/' + notice.id;
  const detail = (await ask(path)).data.notification;
  const report = (await ask('/superagent/briefing')).data.runs[0];
  assert.deepEqual(destinationFromNotification(detail), {
    type:'target', noticeId:notice.id, target:{type:'superagent-briefing',runId:report.id},
  });
  assert.equal((await ask('/notifications/'+crypto.randomUUID())).status,404);
  assert.equal((await ask('/notifications/'+crypto.randomUUID()+'/read','POST',{})).status,404);
  const all = through => ask('/notifications/read-all','POST',{ through });
  assert.equal((await all(-1)).status,400);
  assert.equal((await all(0)).data.unread,1);
  const done = (await all(cursor)).data;
  assert.equal(done.read,1);
  assert.equal(done.unread,0);
  assert.equal(done.cursor,cursor);
  assert.ok(done.notifications[0].readAt);
  assert.equal((await all(cursor)).data.read,0);
  assert.deepEqual((await ask(path+'/read','POST',{})).data,{ok:true});
  assert.equal((await list()).notifications[0].readAt,done.notifications[0].readAt);
  const next = session();
  assert.deepEqual((await next(path+'/read','POST',{})).data,{ok:true});
  assert.equal((await next('/notifications')).data.unread,0);
  assert.equal((await session()('/notifications')).data.unread,1);
});

test('演示简报保存和生成都返回完整快照，保留指定记录并复用请求编号', async () => {
  const ask = session();
  const path = '/superagent/briefing';
  const first = (await ask(path)).data;
  const { nextRunAt: ignored, ...fields } = first.schedule;
  const plan = { ...fields, enabled: true, weekday: 3, cadence: 'weekly', time: '21:17', timezone: 'UTC' };
  const save = body => ask(path, 'PUT', body);
  assert.equal((await save({ ...plan, time: '24:00' })).status, 400);
  assert.equal((await save({ ...plan, timezone: 'invalid-zone' })).status, 400);
  const saved = (await save(plan)).data;
  assert.equal(saved.schedule.revision, plan.revision + 1);
  assert.deepEqual(saved.runs, first.runs);
  const next = new Date(saved.schedule.nextRunAt);
  assert.equal(next.getUTCDay(), 3);
  assert.equal(next.toISOString().slice(11, 16), '21:17');
  assert.deepEqual((await save(plan)).data, saved);
  assert.equal((await save({ ...plan, time: '22:14' })).status, 409);
  const run = id => ask(path + '/run', 'POST', { id });
  assert.equal((await run('x')).status, 400);
  assert.equal((await run(first.runs[0].id)).status, 409);
  const id = crypto.randomUUID();
  const generated = (await run(id)).data;
  assert.deepEqual(generated.schedule, saved.schedule);
  assert.equal(generated.runs.length, 2);
  assert.equal(generated.runs[0].id, id);
  assert.equal(generated.runs[0].kind, 'manual');
  assert.deepEqual((await run(id)).data, generated);
  assert.deepEqual((await ask(path)).data, generated);
  assert.equal((await session()(path)).data.runs.length, 1);
});

test('cycle report browsing in the full demo does not generate a fresh report', async () => {
  const ask = session();
  const path = '/superagent/cycles';
  const id = crypto.randomUUID();
  const plan = { id, name: '历史计划', template: 'custom', prompt: '合成演示记录',
    cadence: 'daily', time: '07:30', timezone: 'Asia/Shanghai', enabled: true,
    target: { kind: 'server', runtime: 'DPH', projectId: null } };
  assert.equal((await ask(path, 'POST', plan)).status, 201);
  const ids = [];
  for (let i = 0; i < 52; i++)
    ids.unshift((await ask(path + '/' + id + '/run', 'POST', { id: crypto.randomUUID() })).data.run.id);
  const head = (await ask(path + '?run=' + ids[51])).data;
  assert.equal(head.nextReport, ids[49]);
  const link = path + '/reports?before=' + head.nextReport;
  const page = await ask(link);
  assert.equal(page.status, 200);
  assert.deepEqual(page.data.runs.slice(0, 2).map(r => r.id), ids.slice(50));
  assert.equal(page.data.nextReport, null);
  assert.deepEqual(await ask(link), page);
  assert.equal((await session()(link)).status, 404);
});

test('cycle demo checks one-off dates, revisions and manual IDs, retains reports and isolates resets', async () => {
  const ask = session();
  const path = '/superagent/cycles';
  const initial = (await ask(path)).data;
  assert.ok(initial.plans.every(p => !p.enabled || Date.parse(p.nextRunAt) > Date.now()));
  const draft = {
    id: crypto.randomUUID(), name: '演示周期', template: 'custom', prompt: '只整理模拟日程',
    cadence: 'daily', time: '07:30', timezone: 'Asia/Shanghai', enabled: true,
    target: { kind: 'server', runtime: 'DPH', projectId: null },
  };
  const target = path + '/' + draft.id;
  assert.equal((await ask(path, 'POST', { ...draft, cadence: 'once', date: '2001-01-01' })).status, 400);
  assert.equal((await ask(path, 'POST', draft)).status, 201);
  assert.equal((await ask(path, 'POST', draft)).data.plan.revision, 1);
  assert.equal((await ask(path, 'POST', { ...draft, prompt: '另一项' })).status, 409);
  const paused = await ask(target, 'PATCH', { revision: 1, enabled: false });
  assert.equal(paused.data.plan.nextRunAt, null);
  assert.equal((await ask(target, 'PATCH', { revision: 1, name: '过期' })).status, 409);
  assert.equal((await ask(target, 'PATCH', { revision: 2, name: '调整后' })).data.plan.revision, 3);
  const nonce = { id: crypto.randomUUID() };
  const result = await ask(target + '/run', 'POST', nonce);
  const report = result.data.run;
  assert.equal(result.status, 202);
  assert.equal(report.status, 'succeeded');
  assert.equal(report.title, '调整后');
  assert.match(report.summary, /本地演示/);
  assert.deepEqual(report.usage, {});
  assert.equal(report.slot, 'manual:' + nonce.id);
  assert.equal((await ask(target + '/run', 'POST', nonce)).data.run.id, report.id);
  const list = (await ask(path)).data;
  assert.equal(list.runs.filter(r => r.planId === draft.id).length, 1);
  assert.equal(list.plans.find(p => p.id === draft.id).enabled, false);
  assert.equal((await ask('/superagent/tasks/' + report.taskId)).data.task.status, 'succeeded');
  const timeline = await ask('/personal-agent/timeline?kind=cycle');
  assert.ok(timeline.data.items.some(item => item.sourceRef.id === report.id && item.action.type === 'open-cycle'));
  assert.equal((await ask(target, 'DELETE', { revision: 3 })).status, 200);
  assert.equal((await ask(path, 'POST', draft)).status, 409);
  assert.equal((await ask(path + '?run=' + report.id)).data.runs[0].id, report.id);
  assert.equal((await session()(path + '?run=' + report.id)).status, 404);
});

test('demo cycle stops a waiting computer run on pause and keeps unrelated plans intact', async () => {
  const ask = session();
  const path = '/superagent/cycles';
  const { plans, runs } = (await ask(path)).data;
  const pending = runs.find(r => r.status === 'waiting_user');
  const plan = plans.find(p => p.id === pending.planId);
  const url = path + '/' + plan.id;
  const repeated = { id: crypto.randomUUID() };
  assert.equal((await ask(url + '/run', 'POST', repeated)).data.run.merged, true);
  const paused = (await ask(url, 'PATCH', { revision: plan.revision, enabled: false })).data.plan;
  assert.equal(paused.revision, plan.revision + 1);
  assert.equal(paused.activeRunId, null);
  assert.equal((await ask(url + '/run', 'POST', repeated)).data.run.merged, true);
  assert.equal((await ask('/superagent/tasks/' + pending.taskId)).data.task.status, 'cancelled');
  const run = (await ask(url + '/run', 'POST', { id: crypto.randomUUID() })).data.run;
  assert.equal(run.status, 'waiting_user');
  const other = plans.find(p => p.authorization?.active);
  const revoke = await ask(path + '/' + other.id + '/revoke', 'POST', { revision: other.revision });
  assert.equal(revoke.data.plan.authorization, null);
  assert.equal((await ask(url, 'DELETE', { revision: paused.revision })).status, 200);
  assert.equal((await ask('/superagent/tasks/' + run.taskId)).data.task.status, 'cancelled');
  assert.equal((await session()(path)).data.runs.find(r => r.id === pending.id).status, 'waiting_user');
});

test('demo cannot recreate an archived capture or acknowledge a different agenda request', async () => {
  const ask = session();
  const path = '/superagent/agenda';
  const lookup = path + '/creation-receipt';
  const draft = { id: crypto.randomUUID(), title: ' 讨论计划 ', date: '2099-12-09',
    time: '15:00', notes: ' 会议材料 ', kind: 'event' };
  assert.equal((await ask(lookup, 'POST', draft)).status, 409);
  const saved = (await ask(path, 'POST', draft)).data.item;
  const changed = (await ask(path + '/' + draft.id, 'PATCH',
    { revision: saved.revision, title: '变更后的标题' })).data.item;
  assert.equal((await ask(lookup, 'POST', draft)).status, 409);
  assert.equal((await ask(path + '/' + draft.id, 'DELETE', { revision: changed.revision })).status, 200);
  assert.equal((await ask(path, 'POST', draft)).status, 409);
  assert.equal((await ask(lookup, 'POST', { ...draft, title: changed.title })).status, 409);
  assert.deepEqual(await ask(lookup, 'POST', { ...draft, notes: draft.notes.trim() }), {
    status: 200, data: { receipt: { id: draft.id, status: 'archived' } },
  });
  assert.equal((await ask(path)).data.items.some((item) => item.id === draft.id), false);
  assert.equal((await session()(lookup, 'POST', draft)).status, 409);
});

test('demo enforces the agenda limit without blocking exact replays or subsequent recovery', async () => {
  const ask = session();
  const path = '/superagent/agenda';
  let draft;
  for (let i = (await ask(path)).data.items.length; i < 500; i++) {
    draft = { kind: 'todo', id: crypto.randomUUID(), title: '容量验证 ' + i };
    assert.equal((await ask(path, 'POST', draft)).status, 201);
  }
  assert.equal((await ask(path, 'POST', draft)).data.item.id, draft.id);
  const next = { ...draft, id: crypto.randomUUID() };
  const response = await ask(path, 'POST', next);
  assert.equal(response.status, 409);
  assert.equal(response.data.code, 'AGENDA_CAPACITY');
  await ask(path + '/' + draft.id, 'DELETE', { revision: 1 });
  assert.equal((await ask(path, 'POST', next)).status, 201);
  assert.equal((await ask(path)).data.items.length, 500);
});

test('manual demo projects replay the original request even at capacity and never deduplicate by name', async () => {
  const ask = session();
  const base = '/assistant/project-progress';
  const add = body => ask(base + '/projects', 'POST', body);
  const body = { name: '同名项目', requestId: crypto.randomUUID() };
  const first = await add(body);
  assert.equal(first.status, 201);
  assert.equal(first.data.project.id, body.requestId);
  assert.equal((await add({ ...body, name: '冲突' })).status, 409);
  assert.equal((await add({ ...body, requestId: crypto.randomUUID() })).status, 201);
  const count = (await ask(base)).data.projects.filter(row => row.source === 'manual').length;
  for (let n = count; n < 100; n++) assert.equal((await add({ name: '容量' + n })).status, 201);
  assert.equal((await add({ name: '额外项目' })).status, 409);
  assert.deepEqual(await add(body), { status: 200, data: first.data });
});

test('project receipt lookup is read-only and scoped to the exact project and demo session', async () => {
  const ask = session();
  const base = '/assistant/project-progress';
  const [a, b] = (await ask(base)).data.projects;
  const draft = { projectId: a.id, captureId: crypto.randomUUID(), title: '第一次', text: '相同正文' };
  const missing = await ask(base + '/captures', 'POST', { ...draft, projectId: 'removed' });
  assert.equal(missing.status, 404);
  assert.equal(missing.data.code, 'PROJECT_CAPTURE_NOT_WRITTEN');
  const { item } = (await ask(base + '/captures', 'POST', draft)).data;
  assert.equal((await ask(base + '/captures', 'POST', { ...draft, projectId: 'removed' })).status, 409);
  await ask(base + '/captures', 'POST', { ...draft, captureId: crypto.randomUUID(), title: '第二次' });
  const path = (project, id) => base + '/projects/' + project.id + '/captures/' + id;
  const before = await ask(base);
  assert.deepEqual(await ask(path(a, item.id)), { status: 200, data: { item } });
  assert.equal((await ask(path(a, item.captureId))).status, 404);
  assert.equal((await ask(path(b, item.id))).status, 404);
  assert.equal((await session()(path(a, item.id))).status, 404);
  assert.deepEqual(await ask(base), before);
});

test('PA demo timeline pages share one snapshot and tolerate a removed boundary without mixing filters', async () => {
  const ask = session();
  for (let i = 0; i < 25; i++) {
    const r = await ask('/memory', 'POST', { key: '演示词条 ' + i, content: '仅在内存中' });
    assert.equal(r.status, 201);
  }
  const path = '/personal-agent/timeline?kind=memory';
  const first = (await ask(path)).data;
  assert.equal(first.items.length, 20);
  assert.ok(first.next);
  const after = '&before=' + encodeURIComponent(first.next);
  const boundary = first.items.at(-1);
  await new Promise(resolve => setTimeout(resolve, 12));
  const second = (await ask(path + after)).data;
  assert.equal(second.asOf, first.asOf);
  assert.equal(second.next, null);
  assert.equal(new Set([...first.items, ...second.items].map(i => i.id)).size, 26);
  assert.equal((await ask('/memory/' + boundary.sourceRef.id, 'DELETE', { revision: 1 })).status, 200);
  assert.equal((await ask('/memory', 'POST', { key: '新记忆', content: '下次刷新才出现' })).status, 201);
  assert.deepEqual((await ask(path + after)).data.items, second.items);
  assert.equal((await ask('/personal-agent/timeline?kind=agenda' + after)).status, 400);
  assert.equal((await session()(path + after)).status, 400);
  for (const invalid of ['limit=51', 'limit=0', 'limit=02', 'kind=bad', 'kind=memory&kind=task', 'before=']) {
    assert.equal((await ask('/personal-agent/timeline?' + invalid)).status, 400);
  }
});

test('PA projections reflect a revision-checked approval, decline and reset', async () => {
  const ask = session();
  const home = (await ask('/personal-agent/home')).data;
  const source = home.cards.find((item) => item.kind === 'attention').sourceRef;
  assert.equal(source.type, 'task');
  const { task } = (await ask('/superagent/tasks/' + source.id)).data;
  const approve = { id: crypto.randomUUID(), taskId: task.id, revision: task.revision, text: '授权30分钟' };
  const before = (await ask('/personal-agent/timeline?limit=2')).data;
  assert.equal(before.items.length, 2);
  const more = (await ask('/personal-agent/timeline?limit=2&before=' + encodeURIComponent(before.next))).data;
  assert.ok(more.items.every((item) => !before.items.some(({ id }) => id === item.id)));
  const result = (await ask('/superagent/computer/authorize', 'POST', approve)).data;
  assert.equal(result.task.status, 'running');
  assert.deepEqual((await ask('/superagent/computer/authorize', 'POST', approve)).data, result);
  assert.equal((await ask('/superagent/computer/authorize', 'POST', { ...approve, id: crypto.randomUUID() })).status, 409);
  assert.ok(!(await ask('/personal-agent/home')).data.cards.some((item) => item.sourceRef.id === task.id));
  const fresh = session();
  assert.equal((await fresh('/superagent/tasks/' + source.id)).data.task.status, 'waiting_user');
  const declined = await fresh('/superagent/computer/authorize', 'POST', { ...approve, text: '拒绝授权' });
  assert.equal(declined.data.task.status, 'cancelled');
  assert.equal((await fresh('/superagent/tasks/' + source.id)).data.task.authorizationRequest, undefined);
});

test('Explore preserves selected text and lights a reusable knowledge anchor', async () => {
  const ask = session();
  const seed = (await ask('/explore')).data;
  const root = seed.conversations.find(({ relation }) => relation === 'root');
  const parent = seed.conversations.find(({ parentId }) => parentId === root.id);
  const pending = seed.highlights.find(({ status }) => status === 'pending');
  assert.equal(seed.mindNodes.length, 3);
  const anchor = '  黑洞🪐与弯曲时空\r\n测地线完整原文。  ';
  const created = await ask('/explore/conversations', 'POST', {
    relation: 'child', sourceConversationId: parent.id, title: '测试子卡', anchor,
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.conversation.anchor, anchor);
  const attempt = await ask('/explore/feynman-verify', 'POST', { highlightId: pending.id, explanation: '还不明白。' });
  assert.equal(attempt.data.passed, false);
  const explanation = '事件视界是一条只能单向穿越的边界。可以把它类比成瀑布上游的临界线：越过后水流比船更快，哪怕船用最大的力向上划，也只能继续到下游。黑洞里面的光同样无法向外传播。';
  const checked = await ask('/explore/feynman-verify', 'POST', { highlightId: pending.id, explanation });
  assert.equal(checked.data.passed, true);
  const reply = await ask('/explore/chat', 'POST', { conversationId: created.data.conversation.id, text: '事件视界为什么是单向的？' });
  assert.ok(reply.data.anchorIds.includes(checked.data.node.id));
  assert.equal((await ask('/explore')).data.mindNodes.length, 4);
  assert.equal((await session()('/explore')).data.mindNodes.length, 3);
});

// Preserve the old client protocol fixtures without exposing a send path in the app.
function historicalPiFixture() {
  const pi=createDemoPi();
  return async (path,method='GET',body={})=>{
    const url=new URL('https://legacy.invalid/api'+path);
    const response=await pi(url.pathname,method,body,url);
    return {status:response.status,data:await(path==='/pi/message'?response.text():response.json())};
  };
}

test('Pi yields ordered NDJSON and stores a completed turn in the real conversation shape', async () => {
  const ask = historicalPiFixture();
  const { conversation } = (await ask('/assistant/conversations', 'POST', { id: crypto.randomUUID(), title: '演示消息验收' })).data;
  const id = crypto.randomUUID();
  const sent = await ask('/pi/message', 'POST', { id, conversationId: conversation.active.nativeId, input: '请给出下一步。' });
  const events = sent.data.trim().split('\n').map(JSON.parse);
  assert.equal(events[0].type, 'response_start');
  assert.equal(events.at(-1).type, 'done');
  assert.ok(events.filter((event) => event.type === 'text_delta').length >= 2);
  const snapshot = (await ask('/pi/conversations/' + conversation.active.nativeId)).data;
  assert.equal(snapshot.turns[0].id, id);
  assert.match(snapshot.turns[0].output, /请给出下一步/);
  const retry = await ask('/pi/submissions', 'POST', { id, conversationId: conversation.active.nativeId, input: '请给出下一步。' });
  assert.equal(retry.data.task.status, 'done');
  assert.equal((await ask('/pi/conversations/' + conversation.active.nativeId)).data.turns.length, 1);
});

test('delivery rehearsal interrupts only the first valid submission in the selected demo session', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const finish = () => {
    t.mock.timers.tick(170); // first streamed text schedules the final chunk
    t.mock.timers.tick(240);
  };
  for (const scenario of ['interrupted', 'lost-receipt', 'other', undefined]) {
    const ask = session(scenario);
    const id = crypto.randomUUID(), conversationId = crypto.randomUUID();
    assert.equal((await ask('/personal-agent/conversations','POST',{id:conversationId})).status,201);
    const payload = { id, conversationId, input: '请整理当天的演示内容' };
    const submit = body => ask('/personal-agent/messages', 'POST', body);
    assert.equal((await submit({ ...payload, input: ' ' })).status, 400);
    const synthetic = ['interrupted', 'lost-receipt'].includes(scenario);
    assert.equal((await submit(payload)).status, synthetic ? 503 : 202);
    assert.equal((await ask('/personal-agent/messages/' + id)).status, scenario === 'interrupted' ? 404 : 200);
    finish();
    if (scenario === 'lost-receipt')
      assert.deepEqual((await ask('/personal-agent/conversations/' + conversationId)).data.tasks.map(t => t.id), [id]);
    assert.equal((await submit(payload)).status, scenario==='interrupted'?202:200);
    finish();
    const second = crypto.randomUUID();
    assert.equal((await submit({ ...payload, id: second })).status, 202);
    finish();
    assert.deepEqual((await ask('/personal-agent/conversations/' + conversationId)).data.tasks.map(t => t.id), [id, second]);
  }
});

test('Pi demo pages older questions independently from the last 100 completed tasks', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ask = historicalPiFixture();
  const conversationId = crypto.randomUUID();
  const path = '/pi/conversations/' + conversationId;
  const ids = [];
  for (let i = 0; i < 101; i++) {
    const id = crypto.randomUUID();
    ids.push(id);
    const response = await ask('/pi/submissions', 'POST', { id, conversationId, input: '记录 ' + i });
    assert.equal(response.status, 202);
  }
  assert.equal((await ask('/pi/tasks')).data.tasks.filter(task => task.conversationId === conversationId).length, 101);
  t.mock.timers.tick(160);
  t.mock.timers.tick(210);
  const latest = (await ask(path)).data.turns;
  assert.equal(latest.length, 50);
  const older = (await ask(path + '?before=' + latest[0].seq)).data.turns;
  assert.equal(older.length, 50);
  const earliest = (await ask(path + '?before=' + older[0].seq)).data.turns;
  assert.deepEqual([...earliest, ...older, ...latest].map(turn => turn.id), ids);
  assert.deepEqual((await ask(path + '?before=1')).data.turns, []);
  for (const cursor of ['0', '-2', '3.5', 'hello'])
    assert.equal((await ask(path + '?before=' + cursor)).status, 400);
  const tasks = (await ask('/pi/tasks')).data.tasks;
  assert.deepEqual(tasks.map(task => task.id), ids.slice(-100));
  const retry = await ask('/pi/submissions', 'POST', {id: ids[0], conversationId, input: '记录 0'});
  assert.equal(retry.data.task.status, 'done');
  assert.deepEqual((await ask(path)).data.turns, latest);
});

test('opening Pi commands before a first message inspects the empty draft without creating a conversation', async () => {
  const ask = historicalPiFixture();
  const list = async () => (await ask('/pi/conversations')).data.conversations;
  const before = await list();
  const inspect = id => ask('/pi/conversations/' + id + '/inspect', 'POST', { access: 'read', projectId: null });
  const result = await inspect(crypto.randomUUID());
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { commands: [], context: null, sessionContext: null });
  assert.deepEqual(await list(), before);
  assert.equal((await inspect(before[0].id)).status, 409);
});

test('Pi demo forks return editable drafts, preserve the chosen history boundary and never replace an existing branch', async () => {
  const ask = historicalPiFixture();
  const source = (await ask('/pi/conversations')).data.conversations[0].id;
  const path = (id) => '/pi/conversations/' + id;
  const read = async id => (await ask(path(id))).data.turns;
  const post = (body, id = source) => ask(path(id) + '/fork', 'POST', body);
  const [first] = await read(source);
  const before = { id: crypto.randomUUID(), turnId: first.id, position: 'before' };
  const created = await post(before);
  assert.equal(created.status, 201);
  assert.deepEqual(created.data.draft, { input: first.input, attachments: [] });
  assert.deepEqual(created.data.branch, { conversationId: source, turnId: first.id, position: 'before' });
  assert.deepEqual(await read(before.id), []);
  assert.equal((await post({ ...before, position: 'after' })).status, 409);
  assert.equal((await post({ ...before, id: source })).status, 409);
  assert.equal((await post({ ...before, id: crypto.randomUUID(), turnId: crypto.randomUUID() })).status, 404);
  assert.equal((await post({ ...before, id: crypto.randomUUID(), position: 'invalid' })).status, 400);
  const after = { ...before, id: crypto.randomUUID(), position: 'after' };
  assert.deepEqual((await post(after)).data.draft, { input: '', attachments: [] });
  const [inherited] = await read(after.id);
  assert.equal(inherited.output, first.output);
  assert.notEqual(inherited.id, first.id);
  assert.equal((await post({ ...before, id: crypto.randomUUID() }, after.id)).status, 404);
  const append = { id: crypto.randomUUID(), conversationId: after.id, input: '分支里的新问题' };
  await ask('/pi/message', 'POST', append);
  const replay = await post(after);
  assert.equal(replay.status, 201);
  assert.equal(replay.data.conversation.id, after.id);
  assert.deepEqual((await read(after.id)).map(row => row.id), [inherited.id, append.id]);
  assert.deepEqual(await read(source), [first]);
  await ask(path(before.id), 'DELETE');
  assert.equal((await post(before)).status, 409);
  assert.equal((await ask('/pi/conversations')).data.conversations.length, 2);
});

test('the demo can edit a running question but cannot inherit an unfinished reply', async () => {
  const ask = historicalPiFixture();
  const conversationId = (await ask('/pi/conversations')).data.conversations[0].id;
  const input = '还在写回复的问题';
  const turnId = crypto.randomUUID();
  const submission = await ask('/pi/submissions', 'POST', { id: turnId, conversationId, input });
  assert.equal(submission.data.task.status, 'running');
  const fork = position => ask('/pi/conversations/' + conversationId + '/fork', 'POST', {
    id: crypto.randomUUID(), turnId, position,
  });
  assert.equal((await fork('after')).status, 409);
  const editable = await fork('before');
  assert.equal(editable.status, 201);
  assert.deepEqual(editable.data.draft, { input, attachments: [] });
  await ask('/pi/tasks/' + turnId, 'DELETE');
});

test('mail assistant publishes a single private draft task and leaves the simulated inbox alone', async () => {
  const ask = session();
  const before = (await ask('/assistant/conversations')).data.conversations;
  const data = { id: crypto.randomUUID(), conversationId: crypto.randomUUID(),
    subject: '阅读小组', text: '稍后讨论。', instruction: '请简短润色' };
  const assist = (body) => ask('/mail/compose/assist', 'POST', body);
  const initial = await assist(data);
  assert.equal(initial.status, 202);
  assert.equal(initial.data.task.id, data.id);
  assert.equal(initial.data.task.conversationId, data.conversationId);
  assert.equal((await assist(data)).data.task.id, data.id);
  assert.equal((await assist({...data, instruction:'新的要求'})).status, 409);
  assert.equal((await assist({...data, id:crypto.randomUUID(), instruction:' '})).status, 400);
  const second = {...data, id: crypto.randomUUID()};
  await assist(second);
  assert.equal((await ask('/pi/tasks/' + second.id, 'DELETE')).data.task.status, 'cancelled');
  for (let n = 0; n < 100; n++) {
    if ((await ask('/pi/tasks/' + data.id)).data.task.status === 'done') break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const tasks = (await ask('/pi/tasks')).data.tasks;
  assert.equal(tasks.length, 2);
  const draft = tasks.find(t => t.id === data.id);
  assert.equal(draft.status, 'done');
  assert.match(draft.output, /稍后讨论/);
  assert.equal(tasks.find(t => t.id === second.id).status, 'cancelled');
  assert.deepEqual((await ask('/assistant/conversations')).data.conversations, before);
  assert.equal((await ask('/mail/messages?mailbox=Sent')).data.messages.some(m => m.subject === data.subject), false);
  await ask('/mail/account', 'DELETE');
  assert.equal((await assist({...data, id:crypto.randomUUID()})).status, 409);
});

test('simulated compose confirmations match the real response and do not duplicate messages', async () => {
  const ask = session();
  const mail = {id:crypto.randomUUID(), to:['demo@example.invalid'], subject:'合成预览', text:'仅保存在当前演示中'};
  const preview = (await ask('/mail/compose/prepare','POST',mail)).data;
  const confirm = () => ask('/mail/compose/send','POST',{confirm:true,confirmation:preview.confirmation});
  const first = await confirm();
  assert.equal(first.data.ok, true);
  assert.equal(first.data.subject, mail.subject);
  assert.deepEqual(first.data.to, mail.to);
  assert.deepEqual((await confirm()).data, first.data);
  assert.equal((await ask('/mail/messages?mailbox=Sent')).data.messages.filter(m=>m.subject === mail.subject).length, 1);
});

test('real workbench, mail, investment, learning and social contracts provide populated state', async () => {
  const ask = session();
  assert.equal((await ask('/auth/me')).data.user.id, DEMO_USER.id);
  const routes = [
    ['/assistant/project-progress', 'projects'],
    ['/superagent/agenda', 'items'],
    ['/mail/messages?mailbox=INBOX', 'messages'],
    ['/investment/holdings', 'holdings'],
    ['/learning/lessons', 'lessons'],
    ['/social/overview', 'contacts'],
  ];
  for (const [path, collection] of routes) {
    const response = await ask(path);
    assert.equal(response.status, 200, path);
    assert.ok(response.data[collection]?.length > 0, path + ' ' + collection);
  }
  assert.equal((await ask('/not-a-demo-route', 'POST', {})).status, 501);
});

test('演示卡片改名和删除均检查操作起点的版本', async () => {
  const ask = session();
  const first = (await ask('/explore/conversations', 'POST', { relation: 'root', title: '初始' })).data.conversation;
  const url = c => '/explore/conversations/' + c.id + '?revision=' + encodeURIComponent(c.updatedAt);
  const next = (await ask('/explore/chat', 'POST', { conversationId: first.id, text: '新对话' })).data.conversation;
  assert.equal((await ask(url(first), 'DELETE')).status, 409);
  assert.equal((await ask(url(first), 'PATCH', { title: '过期' })).status, 409);
  const renamed = (await ask(url(next), 'PATCH', { title: '已核对' })).data.conversation;
  assert.ok(renamed.updatedAt > next.updatedAt);
  assert.equal((await ask(url(next), 'DELETE')).status, 409);
  assert.equal((await ask(url(renamed), 'DELETE')).status, 200);
});

test('PA plans in the full demo use the shared calendar, reject stale batches and replay one receipt', async () => {
  const ask = session();
  const path = '/personal-agent/runs';
  const input = { id: crypto.randomUUID(), goal: '明天上午有 40 分钟，帮我安排' };
  const agenda = '/superagent/agenda';
  const list = async () => (await ask(agenda)).data.items;
  const first = (await ask(path, 'POST', input)).data.run;
  assert.ok(first.plan.slots.length >= 2);
  const confirm = run => ask(path+'/'+run.id+'/confirm','POST',{revision:run.revision,count:run.plan.slots.length});
  await ask(agenda,'POST',{id:crypto.randomUUID(),kind:'todo',title:'补交材料 6 分钟'});
  const before = (await list()).length;
  assert.equal((await confirm(first)).status,409);
  assert.equal((await list()).length,before);
  const run = (await ask(path,'POST',{...input,id:crypto.randomUUID()})).data.run;
  const receipt = (await confirm(run)).data.run.receipt;
  assert.deepEqual((await confirm(run)).data.run.receipt,receipt);
  const original = run.plan.slots.map(s => ({date:run.request.date,time:s.start}));
  assert.deepEqual(receipt.items.map(i=>i.original),original);
  const update = await ask(agenda+'/'+receipt.ids[0],'PATCH',{revision:1,time:null,title:'保留未定时'});
  assert.equal(update.status,200);
  const moved = (await confirm(run)).data.run.receipt;
  assert.equal(moved.items[0].time,null);
  assert.equal(moved.items[0].title,'保留未定时');
  assert.deepEqual(moved.items.map(i=>i.original),original);
  assert.equal((await list()).length,before+run.plan.slots.length);
  assert.equal((await ask(path+'/'+run.id)).data.run.status,'confirmed');
  assert.deepEqual((await session()(path)).data.runs,[]);
});

test('Selected materials in the demo retain their own labels and reject a stale calendar', async () => {
  const ask = session();
  const path = '/personal-agent/runs', agenda = '/superagent/agenda';
  const focus = [{ title: '河岸走读', cost: 10 }, { title: '复核记录', cost: 20 }];
  const input = { id: crypto.randomUUID(), goal: '明天全天，安排选中的 2 项对话资料', focus };
  const first = (await ask(path, 'POST', input)).data.run;
  assert.equal(first.request.budget, 30);
  assert.deepEqual(first.plan.slots.map(s => s.title), focus.map(i => i.title));
  assert.deepEqual(Object.keys(first.sources), ['agenda']);
  assert.equal((await ask(path, 'POST', { ...input, focus: focus.slice(1) })).status, 409);
  const adjusted = (await ask(path, 'POST', {
    id: crypto.randomUUID(), parentId: first.id, goal: '改成10分钟', budget: 10,
  })).data.run;
  assert.equal(adjusted.comparison.removed[0].title, focus[1].title);
  await ask(agenda, 'POST', {
    id: crypto.randomUUID(), kind: 'event', title: '新安排',
    date: first.request.date, time: first.plan.slots[0].start,
  });
  const before = (await ask(agenda)).data.items;
  const failed = await ask(path + '/' + first.id + '/confirm', 'POST', {
    revision: first.revision, count: 2,
  });
  assert.equal(failed.status, 409);
  assert.deepEqual((await ask(agenda)).data.items, before);
});

test('Materials preview and its file belong only to the selected synthetic session', async () => {
  const base = 'https://demo.astral.invalid';
  const room = crypto.randomUUID(), bookmark = crypto.randomUUID();
  const router = createFullDemoRouter(base, null, {room, bookmark});
  const req = (path) => new Request(base + '/api/pi/conversations/' + path);
  const { turns } = await (await router(req(room))).json();
  assert.equal(turns.length,8);
  assert.equal(turns.at(-1).id,bookmark);
  const [note] = turns.flatMap(t=>t.artifacts);
  const [draft] = turns.flatMap(t=>t.attachments ?? []);
  assert.equal(draft.name, note.name);
  assert.notEqual(draft.id, note.id);
  const earlier = await router(req(room + '/files/' + draft.id));
  assert.equal((await earlier.clone().arrayBuffer()).byteLength, draft.bytes);
  assert.match(await earlier.text(), /出发前的草稿/);
  assert.equal((await router(req(crypto.randomUUID() + '/files/' + draft.id))).ok,false);
  const uri = room + '/files/' + note.id;
  const file = await router(req(uri));
  assert.equal((await file.clone().arrayBuffer()).byteLength,note.bytes);
  assert.match(await file.text(), /木桥集合/);
  assert.equal((await createFullDemoRouter(base)(req(uri))).ok,false);
  assert.equal((await router(req(crypto.randomUUID() + '/files/' + note.id))).ok,false);
});

test('独立星屿演示队列不写助手历史，重试仅核对原号，可停止和恢复',async()=>{
  const ask=session('lost-receipt'),rooms='/personal-agent/conversations',messages='/personal-agent/messages';
  const room=crypto.randomUUID();
  const previous=await ask('/pi/conversations');
  assert.equal((await ask(rooms,'POST',{id:room})).status,201);
  const first={id:crypto.randomUUID(),conversationId:room,input:'第一条',thinkingLevel:'high'};
  assert.equal((await ask(messages,'POST',first)).status,503);
  assert.equal((await ask(messages,'POST',first)).status,200);
  assert.equal((await ask(messages,'POST',{...first,input:'其他'})).status,409);
  const next={...first,id:crypto.randomUUID(),input:'第二条'};
  assert.equal((await ask(messages,'POST',next)).data.task.status,'queued');
  assert.equal((await ask(messages+'/'+next.id,'DELETE')).data.task.status,'cancelled');
  await new Promise(resolve=>setTimeout(resolve,510));
  const history=(await ask(rooms+'/'+room)).data.tasks;
  assert.deepEqual(history.map(t=>t.status),['done','cancelled']);
  assert.equal((await ask(rooms+'/'+room+'?before=2')).data.tasks.length,1);
  assert.deepEqual(await ask('/pi/conversations'),previous);
  assert.equal((await session('unconfigured')(rooms)).data.configured,false);
  assert.equal((await session('unavailable')(rooms)).status,503);
});
