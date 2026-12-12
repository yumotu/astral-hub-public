export const statuses = {
  pending: '计划中',
  running: '进行中',
  blocked: '受阻',
  pending_review: '待验收',
  done: '已完成',
};

type Action = { status: keyof typeof statuses; blocker: string; nextStep: string };
type Version = { version: string; commit: string };
type Review = Version & { matchesCurrent: boolean };
type Stage = Action & {
  title: string;
  evidence: Review[];
  verification: 'matched' | 'unverified';
  confirmation?: Review | null;
};
export type BriefProject = Version & { name: string; nextStep: string; stages: Stage[] };

// Both the compact workbench and the brief use the same status and action rules.
export function projectActions<T extends Action>(stages: T[]) {
  return {
    blocked: stages.filter((stage) => stage.status === 'blocked'),
    planned: stages.filter((stage) => stage.status !== 'done' && stage.nextStep.trim()),
  };
}

// Only project/stage names and actions can contribute free text. Drop a suspect
// field in full rather than leaving a second line or a credential fragment behind.
const privateMarkers = [
  /[\/\\@<>]|(?:https?|file|data|mailto|ssh):|www\.|[\w-]+\.(?:com|net|org|io|dev|cn|invalid)\b/i,
  /bearer\b|authorization|cookie|password|passwd|secret|token|credential|(?:api|access|private)[ _-]?key/i,
  /\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)|[a-z0-9_+=-]{24,}/i,
  /密钥|密码|口令|令牌|凭据|授权码|验证码|会话原文|聊天记录|(?:user|assistant|system|用户|助手|系统)\s*[:：]/i,
];

function stageReview(project: Version, stage: Stage) {
  const same = (item: Review) =>
    item.matchesCurrent === true &&
    item.version === project.version &&
    item.commit === project.commit;
  const identified = !!project.version.trim() && !!project.commit.trim();
  const confirmation = !stage.confirmation
    ? '待人工确认'
    : !same(stage.confirmation)
      ? '历史确认，当前待确认'
      : identified
        ? '已人工确认'
        : '已人工确认（版本信息不全）';
  const count = stage.evidence.length;
  if (!count) return confirmation + ' · 暂无证据';
  if (!identified) return confirmation + ' · 版本或提交缺失，证据未核验';
  const matched = stage.verification === 'matched' ? stage.evidence.filter(same).length : 0;
  return confirmation + ' · ' + (matched ? '证据匹配 ' + matched + '/' + count : '证据未匹配');
}

export function projectBrief(project: BriefProject) {
  let omitted = false;
  function field(value: string, limit = 120) {
    const line = value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
    const normalized = line.normalize('NFKC');
    if (!line || privateMarkers.some((pattern) => pattern.test(normalized))) {
      omitted = true;
      return '（内容已省略）';
    }
    const letters = Array.from(line);
    if (letters.length <= limit) return line;
    omitted = true;
    return letters.slice(0, limit).join('') + '…';
  }
  function section(title: string, items: string[], empty: string, limit: number) {
    if (!items.length) return title + ' · ' + empty;
    const rows = items.slice(0, limit);
    if (items.length > limit) {
      omitted = true;
      rows.push('另有 ' + (items.length - limit) + ' 项未展开');
    }
    return title + '\n- ' + rows.join('\n- ');
  }

  const { blocked, planned } = projectActions(project.stages);
  const steps = project.nextStep.trim() ? [field(project.nextStep)] : [];
  for (const stage of planned) steps.push(field(stage.title, 48) + ' · ' + field(stage.nextStep));
  const blockers = blocked.map(
    (stage) =>
      field(stage.title, 48) + ' · ' + (stage.blocker.trim() ? field(stage.blocker) : '未填写原因'),
  );
  // Highlight work in progress before planned or completed stages without inventing a current stage.
  const order = { running: 0, pending_review: 1, blocked: 2, pending: 3, done: 4 };
  const stageLimit = 6;
  const reviewCount = project.stages.filter((stage) => stage.status === 'pending_review').length;
  const stageTitle =
    project.stages.length > stageLimit
      ? '阶段进展 · 共 ' + project.stages.length + ' 项，待验收 ' + reviewCount + ' 项'
      : '阶段进展';
  const stages = [...project.stages]
    .sort((a, b) => order[a.status] - order[b.status])
    .map(
      (stage) =>
        '【' +
        statuses[stage.status] +
        '】' +
        field(stage.title, 48) +
        ' · ' +
        stageReview(project, stage),
    );
  const text = [
    field(project.name, 80) + ' · 项目进展',
    section('当前阻塞', blockers, '暂无受阻阶段', 4),
    section('下一步', steps, '未填写', 4),
    section(stageTitle, stages, '暂无阶段', stageLimit),
    ...(project.stages.some((stage) => stage.evidence.length)
      ? ['证据仅核对版本与提交，验收状态以阶段记录为准。']
      : []),
  ].join('\n\n');
  return { text, omitted };
}
