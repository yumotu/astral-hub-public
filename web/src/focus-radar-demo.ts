import type { FocusRadarItem, FocusRadarRule, FocusRadarSnapshot } from './FocusRadarPage';

type Finding = Pick<FocusRadarItem, 'title' | 'summary' | 'source' | 'noticeId' | 'observedAt' | 'target'>;

export function createRadarExamples() {
  const now = Date.now();
  const time = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const makeRule = (id: string, title: string, keywords: string[], source: FocusRadarRule['source']): FocusRadarRule => ({
    id, title, keywords, source, enabled: true, revision: 1,
    createdAt: time(8_640), updatedAt: time(8_640), lastCheckedAt: time(12),
  });
  const rules = [
    makeRule('demo-rule-team', '周报进展', ['周报', '评审'], 'all'),
    makeRule('demo-rule-research', '研究进度', ['研究', '考察'], 'assistant'),
  ];
  const notices: Finding[] = [
    {
      noticeId: 'demo-mail-schedule',
      source: 'mail',
      title: '项目周报等待确认',
      summary: '设计组已发来本周项目周报。下周排期和交接人已经补齐，有两项依赖还需要确认。',
      observedAt: time(34),
      target: null,
    },
    {
      noticeId: 'demo-assistant-research',
      source: 'assistant',
      title: '竞品研究已整理三份资料',
      summary: '已核对首批公开资料，并把重点差异整理成提纲。下一步可以查验产品定价和发布时间。',
      observedAt: time(85),
      target: null,
    },
    {
      noticeId: 'demo-mail-review',
      source: 'mail',
      title: '周三评审议程已更新',
      summary: '议程增加了交互走查和交付计划，会议之前可以补充和确认评审项。',
      observedAt: time(214),
      target: null,
    },
  ];
  const initial: FocusRadarSnapshot = {
    rules,
    items: notices.map((notice, index) => {
      const rule = rules[index === 1 ? 1 : 0];
      return {
        ...notice,
        id: `${rule.id}:${notice.noticeId}`,
        ruleId: rule.id,
        ruleTitle: rule.title,
        matchedKeyword: rule.keywords[index === 2 ? 1 : 0],
        readAt: index === 2 ? time(35) : null,
        savedAt: index === 2 ? time(35) : null,
      };
    }),
  };
  return {
    initial,
    next: {
      noticeId: 'demo-assistant-weekly',
      source: 'assistant',
      title: '下周周报提纲已就绪',
      summary: '助手已汇总上周进展、未完成事项和交接风险，留出了一项待你确认的计划。',
      observedAt: time(0),
      target: null,
    } satisfies Finding,
  };
}

export function scanRadarExamples(snapshot: FocusRadarSnapshot, notice: Finding): FocusRadarSnapshot {
  const checkedAt = new Date().toISOString();
  const additions = snapshot.rules.flatMap((rule): FocusRadarItem[] => {
    if (!rule.enabled || (rule.source !== 'all' && rule.source !== notice.source)) return [];
    const id = `${rule.id}:${notice.noticeId}`;
    if (snapshot.items.some((item) => item.id === id)) return [];
    const text = `${notice.title} ${notice.summary}`.toLowerCase();
    const matchedKeyword = rule.keywords.find((word) => text.includes(word.toLowerCase()));
    if (!matchedKeyword) return [];
    return [{ ...notice, id, ruleId: rule.id, ruleTitle: rule.title, matchedKeyword, observedAt: checkedAt, readAt: null, savedAt: null }];
  });
  return { rules: snapshot.rules.map((rule) => rule.enabled ? { ...rule, lastCheckedAt: checkedAt } : rule), items: [...additions, ...snapshot.items] };
}
