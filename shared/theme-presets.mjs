const baseLight = {
  text: '#1f2329',
  muted: '#626b79',
  'on-accent': '#ffffff',
  surface: '#ffffff',
  'surface-soft': '#f7f8fa',
  'surface-active': '#eef1f7',
  'surface-deep': '#f2f3f5',
  accent: '#4d63e8',
  selection: '#b9d5ff',
  'selection-text': '#112a50',
  border: '#e2e5eb',
  danger: '#bd3d39',
  shadow: '#1f23290d',
  'soft-glow': '#4d6bfe0a',
};
const baseDark = {
  text: '#e5e7eb',
  muted: '#a6aebb',
  'on-accent': '#111827',
  surface: '#17191c',
  'surface-soft': '#111316',
  'surface-active': '#23262b',
  'surface-deep': '#1e2024',
  accent: '#8ba0ff',
  selection: '#385f99',
  'selection-text': '#ffffff',
  border: '#343840',
  danger: '#f08a84',
  shadow: '#00000040',
  'soft-glow': '#6b86ff0d',
};
export const themePresets = [
  {
    id: 'blue',
    name: '星屿蓝',
    description: '清爽白底与柔和蓝色',
    light: baseLight,
    dark: baseDark,
  },
  {
    id: 'sage',
    name: '原版护眼',
    description: '米白背景与柔和草绿',
    light: {
      ...baseLight,
      text: '#2e3c35',
      muted: '#63735b',
      surface: '#fffefb',
      'surface-soft': '#f6f8f2',
      'surface-active': '#e9efdf',
      'surface-deep': '#eef2e7',
      accent: '#55724a',
      selection: '#bdd7a9',
      'selection-text': '#20351e',
      border: '#dce5d5',
      shadow: '#30452814',
      'soft-glow': '#78966312',
    },
    dark: {
      ...baseDark,
      text: '#e0e9d9',
      muted: '#a6b59e',
      surface: '#1c221d',
      'surface-soft': '#151a16',
      'surface-active': '#2b352c',
      'surface-deep': '#232b24',
      accent: '#b0c99d',
      'on-accent': '#1b2b18',
      selection: '#49633e',
      'selection-text': '#f4faef',
      border: '#3c493c',
      'soft-glow': '#9db78d10',
    },
  },
  {
    id: 'sand',
    name: '暖杏',
    description: '暖纸色与低饱和陶棕',
    light: {
      ...baseLight,
      text: '#3e342c',
      muted: '#7a6859',
      surface: '#fffcf7',
      'surface-soft': '#f8f2e9',
      'surface-active': '#f0e4d3',
      'surface-deep': '#f4ebdd',
      accent: '#93613e',
      selection: '#efd0a3',
      'selection-text': '#45301f',
      border: '#e6dac9',
      'soft-glow': '#b48b5612',
    },
    dark: {
      ...baseDark,
      text: '#eee4d8',
      muted: '#bcac9a',
      surface: '#25211c',
      'surface-soft': '#1b1815',
      'surface-active': '#393027',
      'surface-deep': '#2e2721',
      accent: '#dfb68f',
      'on-accent': '#302115',
      selection: '#77553b',
      border: '#504338',
      'soft-glow': '#cba27510',
    },
  },
  {
    id: 'slate',
    name: '石墨',
    description: '中性灰阶与简洁留白',
    light: {
      ...baseLight,
      text: '#25272b',
      muted: '#656970',
      'surface-soft': '#f5f5f4',
      'surface-active': '#e8e9e8',
      'surface-deep': '#eeeeec',
      accent: '#545b66',
      selection: '#c9d3dd',
      'selection-text': '#202b35',
      border: '#dedfdd',
      'soft-glow': '#6670800b',
    },
    dark: {
      ...baseDark,
      text: '#e7e7e5',
      muted: '#b0b2b4',
      surface: '#202122',
      'surface-soft': '#171819',
      'surface-active': '#303233',
      'surface-deep': '#282a2b',
      accent: '#c3cad2',
      'on-accent': '#20252b',
      selection: '#505d6a',
      border: '#444749',
      'soft-glow': '#c3cad20c',
    },
  },
];
export function themePreset(value) {
  return themePresets.find((p) => p.id === value) || themePresets[0];
}
export function themeColors(palette, appearance) {
  const preset = themePreset(palette);
  const dark = appearance === 'dark';
  const colors = preset[dark ? 'dark' : 'light'];
  const tones = preset.id === 'blue'
    ? dark ? ['#101318', '#171b22', '#202631', '#2b3445'] : ['#f4f7fc', '#ffffff', '#edf2f9', '#e4ebf8']
    : [colors['surface-soft'], colors.surface, colors['surface-deep'], colors['surface-active']];
  const [canvas, content, group, state] = tones;
  return {
    ...colors,
    'surface-canvas': canvas,
    'surface-content': content,
    'surface-group': group,
    'surface-state': state,
    'focus-ring': colors.accent,
  };
}
export function appearanceMode(value, fallback = 'dark') {
  return ['light', 'dark', 'system'].includes(value) ? value : fallback;
}
export function resolvedAppearance(mode, systemDark) {
  return mode === 'system' ? (systemDark ? 'dark' : 'light') : mode === 'light' ? 'light' : 'dark';
}
