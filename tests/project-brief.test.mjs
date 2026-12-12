import assert from 'node:assert/strict';
import test from 'node:test';
import { projectActions, projectBrief } from '../web/src/project-brief.ts';

const version = { version: '0.8.1', commit: '31c4825' };
const current = { ...version, matchesCurrent: true };
const stale = { ...current, version: '0.7.0', matchesCurrent: false };
const stage = {
  title: '验收任务',
  status: 'pending_review',
  blocker: '',
  nextStep: '',
  verification: 'unverified',
  confirmation: null,
  evidence: [],
};
const project = { ...version, name: '本地项目', nextStep: '', stages: [] };
const briefOf = (...stages) => projectBrief({ ...project, stages }).text;

test('no stages or actions does not imply completion or verification', () => {
  const { text, omitted } = projectBrief(project);
  assert.match(text, /本地项目/);
  assert.match(text, /下一步 · 未填写/);
  assert.match(text, /暂无受阻阶段/);
  assert.match(text, /暂无阶段/);
  assert.doesNotMatch(text, /已完成|已人工确认|验收通过/);
  assert.equal(omitted, false);
});

test('the compact panel and brief use the same active blockers and planned actions', () => {
  const running = {
    ...stage,
    title: '界面',
    status: 'running',
    nextStep: '核对焦点',
    blocker: '旧依赖',
  };
  const done = {
    ...stage,
    title: '资源',
    status: 'done',
    blocker: '过往阻塞',
    nextStep: '过往动作',
  };
  const blocked = { ...stage, title: '联调', status: 'blocked', blocker: '等测试窗口' };
  const noReason = { ...blocked, title: '复查', blocker: '' };
  const stages = [done, running, blocked, noReason];
  assert.deepEqual(projectActions(stages), { blocked: [blocked, noReason], planned: [running] });
  const { text } = projectBrief({ ...project, stages, nextStep: '整理进度' });
  for (const part of [
    '【进行中】界面',
    '联调 · 等测试窗口',
    '复查 · 未填写原因',
    '整理进度',
    '界面 · 核对焦点',
    '【已完成】资源 · 待人工确认',
  ])
    assert(text.includes(part), part);
  assert.doesNotMatch(text, /旧依赖|过往|暂无受阻阶段/);
});

test('review status, current confirmation and evidence matching remain independent', () => {
  const mixed = { ...stage, evidence: [current, stale], verification: 'matched' };
  const waiting = briefOf(mixed);
  assert.match(waiting, /【待验收】验收任务 · 待人工确认 · 证据匹配 1\/2/);
  assert.doesNotMatch(waiting, /验收通过|已人工确认|已完成/);
  const confirmed = briefOf({ ...mixed, confirmation: current });
  assert.match(confirmed, /【待验收】验收任务 · 已人工确认/);
  assert.doesNotMatch(confirmed, /验收通过|已完成/);
  assert.match(briefOf({ ...stage, confirmation: current }), /已人工确认 · 暂无证据/);
  assert.match(
    briefOf({ ...stage, confirmation: stale, evidence: [stale] }),
    /历史确认，当前待确认 · 证据未匹配/,
  );
});

test('missing versions and inconsistent flags never promote evidence or old confirmations', () => {
  const changed = { ...current, commit: '72448a0' };
  const unknown = projectBrief({
    ...project,
    version: '',
    stages: [{ ...stage, evidence: [current] }],
  });
  assert.match(unknown.text, /证据未核验/);
  for (const item of [changed, { ...current, matchesCurrent: false }]) {
    const text = briefOf({
      ...stage,
      verification: 'matched',
      evidence: [item],
      confirmation: item,
    });
    assert.match(text, /历史确认，当前待确认 · 证据未匹配/);
  }
  assert.match(
    briefOf({ ...stage, verification: 'unverified', evidence: [current] }),
    /证据未匹配/,
  );
});

test('the brief never pulls in evidence addresses, capture content, conversation or auth data', () => {
  const input = {
    ...project,
    captureCount: 2,
    captures: [{ text: '合成捕获原文' }],
    sessionToken: 'synthetic',
    conversation: { messages: ['原始会话'] },
    directory: 'private-folder',
    stages: [
      {
        ...stage,
        verification: 'matched',
        evidence: [{ ...current, label: '敏感证据', reference: 'private-address' }],
      },
    ],
  };
  const before = structuredClone(input);
  const { text } = projectBrief(input);
  assert.doesNotMatch(text, /捕获原文|synthetic|原始会话|private|敏感证据|31c4825/);
  assert.deepEqual(input, before);
});

test('suspicious text in any human-authored field is omitted before formatting', () => {
  for (const value of [
    'file:///private/hidden',
    'C:\\Users\\hidden',
    'reports/hidden',
    '/Users/hidden',
    'https://hidden.invalid',
    'TOKEN=hidden',
    'GH_TOKEN=hidden',
    'Bearer hidden',
    '密码为 hidden',
    'API_KEY=hidden',
    'authToken = hidden',
    'sk-hidden',
    'user: hidden',
    '<img src="hidden">',
    '助手：hidden',
  ]) {
    const { text, omitted } = projectBrief({
      ...project,
      name: value,
      nextStep: value,
      stages: [{ ...stage, title: value, status: 'blocked', blocker: value, nextStep: value }],
    });
    assert.equal(omitted, true, value);
    assert.doesNotMatch(text, /hidden/, value);
  }
});

test('line breaks cannot inject new status rows and boundary records remain concise', () => {
  assert.match(briefOf({ ...stage, title: '两行\n标题' }), /两行 标题/);
  const input = {
    ...stage,
    title: '甲'.repeat(160),
    nextStep: '乙'.repeat(600),
    status: 'blocked',
    blocker: '丙'.repeat(600),
  };
  const text = briefOf(...Array.from({ length: 24 }, () => input));
  assert(text.length < 3000);
  assert.match(text, /另有/);
  assert.match(text, /…/);
});

test('a busy project still reports outstanding reviews outside the visible stage excerpt', () => {
  const running = { ...stage, status: 'running' };
  const text = briefOf(...Array.from({ length: 6 }, () => running), stage, stage);
  assert.match(text, /共 8 项，待验收 2 项/);
  assert.match(text, /另有 2 项未展开/);
  const unsafe = { ...running, title: '原任务'.repeat(25) + ' token=hidden' };
  assert.doesNotMatch(briefOf(unsafe), /原任务|hidden/);
});
