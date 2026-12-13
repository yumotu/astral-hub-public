import type { DshControls } from './DshControls';

const names = new Map([
  ['off', '关闭'],
  ['low', '轻量'],
  ['medium', '标准'],
  ['high', '深入'],
  ['max', '充分'],
]);

// A missing catalogue means the host chooses the effort. Never infer an
// alternative from the first option when a known selection has disappeared.
export function dphEffort(controls: DshControls | null) {
  const model = controls?.model;
  const reasoning = controls?.models?.groups
    .find((group) => group.id === model?.provider)
    ?.models.find((item) => item.id === model?.model)?.reasoning;
  const value = model?.reasoningEffort || reasoning?.defaultEffort || '';
  const entries = reasoning?.efforts || [];
  const choices = entries.map((entry) => ({
    ...entry,
    label: names.get(entry.id) || entry.name,
  }));
  const ambiguous = new Set(choices.map((choice) => choice.id)).size !== choices.length;
  const options = ambiguous
    ? []
    : choices.map((choice) => ({
        ...choice,
        label: choices.some((other) => other.id !== choice.id && other.label === choice.label)
          ? choice.label + ' · ' + choice.id
          : choice.label,
      }));
  const current = options.find((choice) => choice.id === value);
  const invalid = !!reasoning && !!value && !current;
  return {
    value,
    options,
    current,
    problem: ambiguous
      ? '主机返回了重复的思考档位编号，请刷新核对。'
      : invalid
        ? '原思考选项已失效，请重新选择。'
        : '',
    label: current?.label || (value && !reasoning ? names.get(value) || value : '跟随主机'),
  };
}
