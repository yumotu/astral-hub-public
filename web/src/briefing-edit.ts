export type BriefingDraft = {
  cadence: 'daily' | 'weekly';
  weekday: number;
  time: string;
  timezone: string;
  enabled: boolean;
  revision: number;
};

export function samePlan(a: BriefingDraft, b: BriefingDraft) {
  return (
    a.time === b.time &&
    a.timezone === b.timezone &&
    a.enabled === b.enabled &&
    a.cadence === b.cadence &&
    a.weekday === b.weekday
  );
}

// Only replay fields actually changed by this editor, against the explicitly reviewed version.
export function rebasePlan(
  original: BriefingDraft,
  local: BriefingDraft,
  remote: BriefingDraft,
): BriefingDraft {
  return {
    revision: remote.revision,
    time: local.time === original.time ? remote.time : local.time,
    timezone: local.timezone === original.timezone ? remote.timezone : local.timezone,
    enabled: local.enabled === original.enabled ? remote.enabled : local.enabled,
    cadence: local.cadence === original.cadence ? remote.cadence : local.cadence,
    weekday: local.weekday === original.weekday ? remote.weekday : local.weekday,
  };
}
