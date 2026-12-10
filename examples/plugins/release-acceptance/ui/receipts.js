'use strict';

const receiptStages = [...stages, { id: 'deploy', label: '部署', packageBound: true }];
const jobStates = ['queued', 'in_progress', 'success', 'failure', 'cancelled', 'skipped'];

function repository(value) {
  return isText(value, 160) && /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(value)
    ? value.toLowerCase()
    : null;
}

function identifier(value) {
  if (Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value) ? value : null;
}

function attemptNumber(value) {
  const normalized = Number(identifier(value));
  return Number.isSafeInteger(normalized) && normalized > 0 ? normalized : null;
}

function evidenceText(value, limit) {
  return isText(value, limit) ? value.trim() : null;
}

function readEntries(value, read) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('作业和产物证据须使用数组。');
  return value.map(read);
}

function readJob(value) {
  if (!isRecord(value) || !identifier(value.id) || !jobStates.includes(value.state))
    throw new Error('作业需要有效的 ID 和状态。');
  return { id: identifier(value.id), name: evidenceText(value.name, 160), state: value.state };
}

function readArtifact(value) {
  const sha256 = normalizedHex(value?.sha256, 64);
  if (!isRecord(value) || !identifier(value.id) || (value.sha256 != null && !sha256))
    throw new Error('产物需要有效的 ID，可填写 64 位 SHA-256。');
  return { id: identifier(value.id), name: evidenceText(value.name, 160), sha256 };
}

function readStage(value) {
  if (!isRecord(value)) throw new Error('阶段证据须使用对象。');
  return {
    version: isText(value.version, 64) ? value.version : null,
    commit: normalizedHex(value.commit, 40),
    artifactSha256: normalizedHex(value.artifactSha256, 64),
    signerSha256: normalizedHex(value.signerSha256, 64),
    state: isText(value.state, 24) ? value.state : null,
    ref: evidenceText(value.ref, 240),
    jobId: identifier(value.jobId),
    artifactId: identifier(value.artifactId),
    repo: repository(value.repo),
    runId: identifier(value.runId),
    attempt: attemptNumber(value.attempt),
  };
}

function inspectReceipt(summary) {
  const repo = repository(summary.repo);
  const runId = identifier(summary.runId);
  if (
    !repo ||
    !runId ||
    !isRecord(summary.target) ||
    !Array.isArray(summary.receipts) ||
    !summary.receipts.length ||
    (Object.hasOwn(summary, 'synthetic') && typeof summary.synthetic !== 'boolean')
  )
    throw new Error('回执需要 repo、runId、target 和非空 receipts 数组。');

  const target = inspectTarget(summary.target);
  const receipts = summary.receipts.map((receipt) => {
    if (!isRecord(receipt) || (receipt.stages !== undefined && !isRecord(receipt.stages)))
      throw new Error('回执条目和阶段证据须使用对象。');
    const attempt = attemptNumber(receipt.attempt);
    if (receipt.attempt != null && !attempt)
      throw new Error('attempt 须为正整数，未知时请省略或填 null。');
    return {
      attempt,
      jobs: readEntries(receipt.jobs, readJob),
      artifacts: readEntries(receipt.artifacts, readArtifact),
      stages: receiptStages.flatMap(({ id }) =>
        Object.hasOwn(receipt.stages ?? {}, id) ? [[id, readStage(receipt.stages[id])]] : [],
      ),
    };
  });
  return { repo, runId, target, synthetic: summary.synthetic === true, receipts };
}

function addEvidence(table, id, entry) {
  if (!table.has(id)) table.set(id, new Map());
  const variants = table.get(id);
  const key = JSON.stringify(entry);
  if (!variants.has(key)) variants.set(key, entry);
}

function importReceipt(runs, { repo, runId, target, synthetic, receipts }) {
  const key = JSON.stringify([synthetic, repo, target.commit, runId]);
  if (!runs.has(key)) {
    runs.set(key, {
      repo,
      runId,
      commit: target.commit,
      synthetic,
      attempts: new Map(),
      selected: '',
    });
  }
  const run = runs.get(key);
  for (const { attempt, jobs, artifacts, stages: records } of receipts) {
    const attemptKey = String(attempt ?? 'unknown');
    if (!run.attempts.has(attemptKey)) run.attempts.set(attemptKey, new Map());
    const evidence = run.attempts.get(attemptKey);
    addEvidence(evidence, 'target', target);
    for (const job of jobs) addEvidence(evidence, 'job:' + job.id, job);
    for (const artifact of artifacts) addEvidence(evidence, 'artifact:' + artifact.id, artifact);
    for (const [id, record] of records) addEvidence(evidence, 'stage:' + id, record);
  }
  return key;
}

function singleEvidence(evidence, id) {
  const variants = evidence.get(id);
  return variants?.size === 1 ? variants.values().next().value : null;
}

function inspectReceiptStages(run, evidence) {
  const target = singleEvidence(evidence, 'target');
  const hasConflict = [...evidence.values()].some((variants) => variants.size > 1);
  const buildRef = singleEvidence(evidence, 'stage:build')?.ref;
  const publishRef = singleEvidence(evidence, 'stage:publish')?.ref;
  const deployRef = singleEvidence(evidence, 'stage:deploy')?.ref;
  return receiptStages.map((stage) => {
    const unverified = (reason) => ({ ...stage, state: 'unverified', reason });
    if (run.selected === 'unknown') return unverified('缺少明确的 attempt。');
    if (hasConflict) return unverified('本次 attempt 的证据存在冲突。');
    const record = singleEvidence(evidence, 'stage:' + stage.id);
    const result = inspectStage(stage, target, { [stage.id]: record });
    if (result.state === 'unverified') return result;
    if (stage.id === 'build') {
      const job = singleEvidence(evidence, 'job:' + record.jobId);
      if (!job) return unverified('缺少本次 attempt 中匹配的构建作业 ID。');
      if (result.state === 'completed' && job.state !== 'success')
        return unverified('构建作业尚无成功记录。');
    }
    if (stage.packageBound) {
      const artifact = singleEvidence(evidence, 'artifact:' + record.artifactId);
      if (!artifact?.sha256 || artifact.sha256 !== record.artifactSha256)
        return unverified('缺少本次 attempt 中匹配的产物 ID 和 SHA-256。');
    }
    if (stage.id === 'publish' || stage.id === 'deploy') {
      if (
        record.repo !== run.repo ||
        record.runId !== run.runId ||
        String(record.attempt) !== run.selected
      )
        return unverified('缺少与当前仓库、run 和 attempt 匹配的独立证据。');
      if (record.ref === buildRef) return unverified('证据编号与构建阶段相同 · ' + record.ref);
      if (publishRef === deployRef)
        return unverified('发布与部署需要可区分的证据编号 · ' + record.ref);
    }
    return result;
  });
}

function sampleReceipt() {
  const target = sampleSummary(false).target;
  const build = (jobId) => ({
    version: target.version,
    commit: target.commit,
    jobId,
    ref: 'DEMO-BUILD-' + jobId,
    state: 'completed',
  });
  return {
    schemaVersion: 2,
    synthetic: true,
    repo: 'demo/astral-hub',
    runId: '1202',
    target,
    receipts: [
      {
        attempt: 1,
        jobs: [{ id: '311', name: 'Android', state: 'success' }],
        artifacts: [{ id: '411', name: 'demo-attempt-1.apk', sha256: 'a'.repeat(64) }],
        stages: { build: build('311') },
      },
      {
        attempt: 2,
        jobs: [{ id: '312', name: 'Android', state: 'success' }],
        artifacts: [{ id: '412', name: 'demo-attempt-2.apk', sha256: target.artifact.sha256 }],
        stages: { build: build('312') },
      },
      { jobs: [{ id: '399', name: '只有 run 编号', state: 'success' }] },
    ],
  };
}
