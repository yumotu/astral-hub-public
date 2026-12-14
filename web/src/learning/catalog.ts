export const TABS = ['review', 'learn', 'wrong'] as const;
export type Tab = (typeof TABS)[number];

export const LEVELS = [
  ['beginner', '从基础开始'],
  ['intermediate', '进阶理解'],
  ['advanced', '深入应用'],
] as const;
