export type SendChoice = 'conversation' | 'delegate' | 'planning';
export type SendSettings = { mode: SendChoice; thinking: 'off' | 'high' };
const defaults: SendSettings = { mode: 'conversation', thinking: 'off' };
const key = (scope: string) => 'astral.pa.send.v1:' + scope;
export function sendSettings(scope: string): SendSettings {
  try {
    const value = JSON.parse(localStorage.getItem(key(scope)) ?? 'null');
    return {
      mode: value?.mode === 'delegate' || value?.mode === 'planning' ? value.mode : 'conversation',
      thinking: value?.thinking === 'high' ? 'high' : 'off',
    };
  } catch {
    return { ...defaults };
  }
}
export function saveSendSettings(scope: string, settings: SendSettings) {
  try {
    localStorage.setItem(key(scope), JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}
