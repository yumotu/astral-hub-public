import { findProjects, projectLabels } from './project-finder.ts';
import type { CycleDraft } from './cycle-editor';
import type { Choice } from './shell/choice-search';

type Computer = {
  deviceId: string;
  deviceName: string;
  projectId: string;
  projectName: string;
  online: boolean;
};
type TargetChoice = Choice & { target: CycleDraft['target'] };

export function cycleChoices(
  dph: { projectId?: string; projectName?: string } | null,
  projects: { id: string; name?: string }[],
  computers: Computer[],
  goals: { id: string; title: string }[],
) {
  const pi = findProjects(
    projects.map((p) => ({ id: p.id, name: p.name || p.id })),
    '',
  );
  const names = findProjects(
    goals.map((g) => ({ id: g.id, name: g.title || g.id })),
    '',
  );
  // Availability changes independently of identity. Include offline devices
  // when finding duplicate names and keep scheduled targets selectable.
  const devices = projectLabels(
    computers.map((c) => ({
      id: c.deviceId + ':' + c.projectId,
      name: c.deviceName + ' / ' + c.projectName,
    })),
  );
  const targets: TargetChoice[] = [
    {
      value: 'dph:' + (dph?.projectId ?? ''),
      label:
        'DPH（默认）' + (dph?.projectId ? ' / ' + (dph.projectName || dph.projectId) : ' · 未关联'),
      target: { kind: 'server', runtime: 'DPH', projectId: dph?.projectId ?? null },
    },
    {
      value: 'server:',
      label: 'Pi（兼容）· 日程与资料',
      target: { kind: 'server', runtime: 'Pi', projectId: null },
    },
  ];
  for (const {
    project: { id, name },
    suffix,
  } of pi)
    targets.push({
      value: 'server:' + id,
      label: 'Pi（兼容） / ' + name + (suffix ? ' · 编号 ' + suffix : ''),
      title: name,
      detail: 'Pi（兼容）' + (suffix ? ' · 编号 ' + suffix : ''),
      target: { kind: 'server', runtime: 'Pi', projectId: id },
    });
  for (const c of computers) {
    const value = c.deviceId + ':' + c.projectId;
    targets.push({
      value,
      label: '我的电脑 / ' + devices.get(value) + (c.online ? '' : '（离线）'),
      target: {
        kind: 'computer',
        deviceId: c.deviceId,
        projectId: c.projectId,
        access: 'read',
        execute: false,
      },
    });
  }
  const links: Choice[] = [{ value: '', label: '不关联目标' }];
  for (const {
    project: { id: value, name: title },
    suffix,
  } of names)
    links.push({
      value,
      title,
      label: suffix ? title + ' · 编号 ' + suffix : title,
      detail: suffix ? '编号 ' + suffix : undefined,
    });
  return { targets, links };
}
