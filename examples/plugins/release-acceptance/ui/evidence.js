'use strict';

const stages = [
  { id: 'build', label: '构建' },
  { id: 'signature', label: '签名一致', packageBound: true },
  { id: 'emulator', label: '模拟器', packageBound: true },
  { id: 'device', label: '同包真机', packageBound: true },
  { id: 'publish', label: '发布', packageBound: true },
];
const statusLabels = {
  unverified: '未核验',
  running: '运行中',
  manual: '待人工确认',
  completed: '已完成',
};
const maxBytes = 64 * 1024;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isText(value, limit) {
  return (
    typeof value === 'string' &&
    value.length <= limit &&
    value.trim().length > 0 &&
    !/[\x00-\x1f\x7f]/.test(value)
  );
}

function normalizedHex(value, length) {
  return typeof value === 'string' && value.length === length && /^[0-9a-f]+$/i.test(value)
    ? value.toLowerCase()
    : null;
}

function inspectStage(stage, target, entries) {
  const record = Object.hasOwn(entries, stage.id) ? entries[stage.id] : null;
  const unverified = (reason) => ({ ...stage, state: 'unverified', reason });
  if (!record) return unverified('缺少阶段证据。');
  if (!isRecord(record)) return unverified('阶段证据格式有误。');
  if (record.version !== target.version || normalizedHex(record.commit, 40) !== target.commit)
    return unverified('版本或 commit 与目标不一致。');

  if (stage.packageBound) {
    if (!target.artifact?.sha256) return unverified('目标缺少有效的安装包 SHA-256。');
    const digest = normalizedHex(record.artifactSha256, 64);
    if (!digest) return unverified('阶段证据缺少有效的安装包 SHA-256。');
    if (digest !== target.artifact.sha256) return unverified('安装包 SHA-256 与目标不一致。');
  }

  if (!['running', 'manual', 'completed'].includes(record.state) || !isText(record.ref, 240))
    return unverified('缺少有效的阶段状态或证据编号。');

  if (stage.id === 'signature' && record.state === 'completed') {
    const actual = normalizedHex(record.signerSha256, 64);
    if (!target.artifact.signerSha256 || !actual) return unverified('缺少有效的签名证书 SHA-256。');
    if (target.artifact.signerSha256 !== actual)
      return unverified('签名证书 SHA-256 与预期不一致。');
  }

  return { ...stage, state: record.state, ref: record.ref.trim() };
}

function inspectTarget({ version, commit, artifact }) {
  const normalizedCommit = normalizedHex(commit, 40);
  if (
    !isText(version, 64) ||
    !/^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/.test(version) ||
    !normalizedCommit
  )
    throw new Error('目标需要有效版本和完整的 40 位 Git commit。');

  let targetArtifact = null;
  if (isRecord(artifact)) {
    targetArtifact = {
      name: isText(artifact.name, 160) ? artifact.name.trim() : null,
      sha256: normalizedHex(artifact.sha256, 64),
      signerSha256: normalizedHex(artifact.signerSha256, 64),
    };
  }
  return { version, commit: normalizedCommit, artifact: targetArtifact };
}

function inspectSummary(summary) {
  if (
    !isRecord(summary) ||
    summary.schemaVersion !== 1 ||
    !isRecord(summary.target) ||
    !isRecord(summary.stages) ||
    (Object.hasOwn(summary, 'synthetic') && typeof summary.synthetic !== 'boolean')
  )
    throw new Error('摘要格式有误。需要 schemaVersion 1、target 和 stages。');

  const target = inspectTarget(summary.target);
  return {
    target,
    synthetic: summary.synthetic === true,
    rows: stages.map((stage) => inspectStage(stage, target, summary.stages)),
  };
}

function sampleSummary(mismatch) {
  const identity = { version: '0.0.1-demo', commit: 'b'.repeat(40) };
  const packageIdentity = { ...identity, artifactSha256: 'c'.repeat(64) };
  return {
    schemaVersion: 1,
    synthetic: true,
    target: {
      ...identity,
      artifact: {
        name: 'demo-android.apk',
        sha256: packageIdentity.artifactSha256,
        signerSha256: 'd'.repeat(64),
      },
    },
    stages: {
      build: { ...identity, state: 'completed', ref: 'DEMO-CI-012' },
      signature: {
        ...packageIdentity,
        state: 'completed',
        ref: 'DEMO-SIGN-012',
        signerSha256: (mismatch ? 'e' : 'd').repeat(64),
      },
      emulator: { ...packageIdentity, state: 'running', ref: 'DEMO-EMU-012' },
      device: mismatch
        ? {
            ...packageIdentity,
            artifactSha256: 'a'.repeat(64),
            state: 'completed',
            ref: 'DEMO-DEVICE-012',
          }
        : { ...packageIdentity, state: 'manual', ref: 'DEMO-DEVICE-012' },
      ...(mismatch
        ? {
            publish: {
              ...packageIdentity,
              commit: 'a'.repeat(40),
              state: 'completed',
              ref: 'DEMO-RELEASE-012',
            },
          }
        : {}),
    },
  };
}
