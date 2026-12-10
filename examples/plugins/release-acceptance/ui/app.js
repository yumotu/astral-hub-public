'use strict';

const byId = (id) => document.getElementById(id);
const fileInput = byId('file');
const runSelect = byId('run');
const attemptSelect = byId('attempt');
const runs = new Map();
let selection = 0;
let activeRun = '';

function setNotice(message, isError = false) {
  const notice = byId('notice');
  notice.dataset.kind = isError ? 'error' : 'info';
  notice.textContent = message;
}

function render(result, idleStages = stages) {
  const { target, rows } = result ?? {};
  const { artifact } = target ?? {};
  byId('target').hidden = !target;
  byId('version').textContent = target?.version ?? '';
  byId('commit').textContent = target?.commit ?? '';
  byId('artifact-name').textContent = artifact?.name ?? '未提供名称';
  byId('artifact-digest').textContent = artifact?.sha256 ?? '未提供有效摘要';
  byId('signer').textContent = artifact?.signerSha256 ?? '未提供有效指纹';

  const stageList = byId('stages');
  stageList.replaceChildren(
    ...(rows ?? idleStages).map(({ id, label, state = 'unverified', reason, ref }) => {
      const item = document.createElement('li');
      item.dataset.stage = id;
      const name = document.createElement('h3');
      name.textContent = label;
      const status = document.createElement('span');
      status.className = 'status';
      status.dataset.state = state;
      status.textContent = statusLabels[state];
      const detail = document.createElement('p');
      detail.textContent = ref
        ? '证据 · ' + ref
        : (reason ?? (activeRun ? '等待选择 attempt。' : '等待导入摘要。'));
      item.append(name, status, detail);
      return item;
    }),
  );

  const count = rows?.filter(({ state }) => state === 'completed').length;
  byId('total').hidden = !rows;
  byId('total').textContent = rows ? count + ' / ' + rows.length + ' 已完成' : '';
}

function describeEvidence(type, entry) {
  switch (type) {
    case 'job':
      return [entry.name, entry.state].filter(Boolean).join(' · ');
    case 'artifact':
      return [entry.name, 'SHA-256 ' + (entry.sha256 ?? '缺失')].filter(Boolean).join(' · ');
    case 'stage':
      return [
        entry.ref,
        Object.hasOwn(statusLabels, entry.state) && '记录状态 ' + statusLabels[entry.state],
        entry.version,
        entry.commit,
        entry.jobId && '作业 ' + entry.jobId,
        entry.artifactId && '产物 ' + entry.artifactId,
        entry.artifactSha256 && 'SHA-256 ' + entry.artifactSha256,
        entry.signerSha256 && '证书 ' + entry.signerSha256,
        entry.repo,
        entry.runId && 'run ' + entry.runId,
        entry.attempt && 'attempt ' + entry.attempt,
      ]
        .filter(Boolean)
        .join(' · ');
    case 'target':
      return [
        entry.version,
        entry.artifact?.name,
        entry.artifact?.sha256 && 'SHA-256 ' + entry.artifact.sha256,
        entry.artifact?.signerSha256 && '证书 ' + entry.artifact.signerSha256,
      ]
        .filter(Boolean)
        .join(' · ');
  }
}

function renderAttempt() {
  const run = runs.get(activeRun);
  const evidence = run.attempts.get(run.selected);
  const unknown = run.selected === 'unknown';
  const conflicted = [...(evidence?.values() ?? [])].some((variants) => variants.size > 1);
  const messages = [];
  if (!evidence) messages.push('请选择要查看的 attempt。');
  if (unknown) messages.push('未核验 · 缺少 attempt 编号，以下证据仅关联到此 run。');
  if (conflicted) messages.push('未核验 · 证据存在冲突。');
  byId('attempt-notice').textContent = messages.join(' ');

  const labels = { job: '作业 ID', artifact: '产物 ID', target: '验收目标' };
  const items = [];
  for (const [key, variants] of evidence ?? []) {
    const [type, id] = key.split(':');
    if (type === 'target' && variants.size === 1) continue;
    if (type === 'stage' && variants.size === 1 && !unknown && !conflicted) continue;
    const item = document.createElement('li');
    item.dataset.evidence = key;
    const name = document.createElement('h3');
    name.textContent =
      type === 'stage'
        ? receiptStages.find((stage) => stage.id === id).label
        : [labels[type], id].filter(Boolean).join(' ');
    const details = document.createElement('div');
    if (variants.size > 1) {
      const warning = document.createElement('p');
      warning.className = 'conflict';
      warning.textContent = '冲突 · 未核验';
      details.append(warning);
    }
    for (const entry of variants.values()) {
      const detail = document.createElement('p');
      detail.dataset.observation = '';
      detail.textContent = describeEvidence(type, entry);
      details.append(detail);
    }
    item.append(name, details);
    items.push(item);
  }
  byId('receipt-evidence').replaceChildren(...items);
  const result = evidence && {
    target: singleEvidence(evidence, 'target'),
    rows: inspectReceiptStages(run, evidence),
  };
  render(result, receiptStages);
}

function renderRun() {
  const run = runs.get(activeRun);
  const known = [...run.attempts.keys()].filter((key) => key !== 'unknown');
  known.sort((a, b) => Number(a) - Number(b));
  attemptSelect.replaceChildren(
    new Option('选择 attempt', ''),
    ...known.map((key) => new Option('Attempt ' + key, key)),
  );
  if (run.attempts.has('unknown')) {
    attemptSelect.add(new Option('未知 attempt · 未核验', 'unknown'));
  }
  attemptSelect.value = run.selected;
  byId('run-scope').textContent = [run.repo, 'run ' + run.runId, run.synthetic && '合成']
    .filter(Boolean)
    .join(' · ');
  byId('run-commit').textContent = 'Git commit · ' + run.commit;
  renderAttempt();
}

function showReceipt(summary) {
  const receipt = inspectReceipt(summary);
  activeRun = importReceipt(runs, receipt);
  runSelect.replaceChildren(
    ...Array.from(
      runs,
      ([key, run]) =>
        new Option(
          [run.repo, 'run ' + run.runId, run.commit.slice(0, 12), run.synthetic && '合成']
            .filter(Boolean)
            .join(' · '),
          key,
        ),
    ),
  );
  runSelect.value = activeRun;
  byId('receipt').hidden = false;
  byId('clear').hidden = false;
  setNotice(receipt.synthetic ? '已导入合成回执。' : '已导入本地回执。');
  renderRun();
}

function showImportError(message) {
  if (!activeRun) render(null);
  byId('clear').hidden = false;
  setNotice(message, true);
}

function showSummary(summary) {
  try {
    if (summary?.schemaVersion === 2) {
      showReceipt(summary);
      return;
    }
    const result = inspectSummary(summary);
    activeRun = '';
    byId('receipt').hidden = true;
    byId('clear').hidden = false;
    render(result);
    setNotice(result.synthetic ? '当前显示合成样例。' : '已导入本地摘要。');
  } catch (error) {
    showImportError(error.message);
  }
}

fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (!file) return;

  const request = ++selection;
  setNotice('正在读取本地摘要…');
  if (file.size > maxBytes) {
    showImportError('文件超过 64 KiB，请选择更小的 JSON 摘要。');
    return;
  }

  let data;
  try {
    data = await file.arrayBuffer();
  } catch {
    if (request === selection) showImportError('读取文件失败，请重新选择。');
    return;
  }
  if (request !== selection) return;

  let summary;
  try {
    summary = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    showImportError('无法解析文件。请选择有效的 UTF-8 JSON。');
    return;
  }
  showSummary(summary);
});

function showSample(mismatch) {
  selection++;
  showSummary(sampleSummary(mismatch));
}

function clear() {
  selection++;
  activeRun = '';
  runs.clear();
  runSelect.replaceChildren();
  attemptSelect.replaceChildren();
  byId('receipt-evidence').replaceChildren();
  byId('receipt').hidden = true;
  byId('clear').hidden = true;
  render(null);
  setNotice('尚未导入摘要。请选择本地文件或载入合成样例。');
}

runSelect.addEventListener('change', () => {
  activeRun = runSelect.value;
  renderRun();
});
attemptSelect.addEventListener('change', () => {
  runs.get(activeRun).selected = attemptSelect.value;
  renderAttempt();
});
byId('receipt-sample').addEventListener('click', () => {
  selection++;
  showSummary(sampleReceipt());
});
byId('sample').addEventListener('click', () => showSample(false));
byId('mismatch').addEventListener('click', () => showSample(true));
byId('clear').addEventListener('click', () => {
  clear();
  fileInput.focus();
});
clear();
