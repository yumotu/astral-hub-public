import {
  Sparkles,
  Layers,
  BookOpen,
  Users,
  Mail,
  LineChart,
  CalendarDays,
  Fish,
  Radar,
  Orbit,
  MessageSquare,
} from 'lucide-react';
import type { Page } from '../types';
import { EXPLORE_PAGE, type ShellPage } from '../app-entry';

export type SidebarPlugin = {
  id: string;
  name: string;
  description: string;
  page: Page;
  builtin: boolean;
  icon: typeof Layers;
  badge?: number;
};

export const builtinSidebarPlugins: SidebarPlugin[] = [
  { id: 'tarot', name: '塔罗', description: '抽牌、图鉴与手记', page: 'tarot', builtin: true, icon: Layers },
  { id: 'mail', name: '邮件', description: '收件箱与邮件助手', page: 'mail', builtin: true, icon: Mail },
  { id: 'investment', name: '投资研究', description: '基金、股票与组合', page: 'investment', builtin: true, icon: LineChart },
  { id: 'builtin:focus-radar', name: '关注雷达', description: 'SuperAgent 动态视图', page: 'focus-radar', builtin: true, icon: Radar },
  { id: 'learning', name: '学习', description: '讲解、练习与错题本', page: 'learning', builtin: true, icon: BookOpen },
  { id: 'yushe', name: '鱼社', description: 'QQ、B站与共享记忆', page: 'yushe', builtin: true, icon: Fish },
];

// 图标栏形态只显示图标与短标签。
export const nav: { id: ShellPage; label: string; rail: string; description: string; icon: typeof Orbit }[] = [
  { id: 'personal-agent', label: '星屿', rail: '星屿', description: '对话与个人记录', icon: Sparkles },
  {
    id: 'pi',
    label: '智能助手',
    rail: '助手',
    description: 'DPH · 长任务与电脑工作区',
    icon: MessageSquare,
  },
  {
    id: EXPLORE_PAGE,
    label: '探索',
    rail: '探索',
    description: '层级对话与知识锚点',
    icon: Orbit,
  },
  {
    id: 'workspace',
    label: '工作台',
    rail: '工作台',
    description: '日程与待办',
    icon: CalendarDays,
  },
  { id: 'social', label: '联系人', rail: '联系人', description: '消息与好友申请', icon: Users },
];
