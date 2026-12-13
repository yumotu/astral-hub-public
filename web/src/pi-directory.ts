import { findProjects } from './project-finder.ts';
import type { ServerProject } from './ProjectBrowser';

type Directory = Pick<ServerProject, 'id' | 'name' | 'serverPath' | 'readOnly'>;

export function directoryChoices(projects: readonly Directory[], source = false) {
  return findProjects(projects, '').map(({ project, suffix }) => {
    const access = source ? (project.readOnly ? ' · 只读' : ' · 支持修改') : '';
    const number = suffix ? ' · 编号 ' + suffix : '';
    const location = project.serverPath || '';
    return {
      value: project.id,
      title: project.name,
      label: project.name + access + number + (location ? ' · ' + location : ''),
      detail: [location, (access + number).slice(3)].filter(Boolean).join(' · '),
    };
  });
}

export function defaultDirectoryLabel(projects: readonly Directory[], selected: string | null) {
  if (!selected) return '独立会话';
  const hit = findProjects(projects, '').find(({ project }) => project.id === selected);
  if (!hit) return '原目录暂不可用';
  return hit.project.name + (hit.suffix ? ' · 编号 ' + hit.suffix : '');
}
