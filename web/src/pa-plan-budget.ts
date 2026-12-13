// Always offer the exact stored value, including odd durations from chat.
export function budgetChoices(current: number, original = current) {
  return [...new Set([10, 15, 20, 25, 30, 45, 60, 90, 120, current, original])].sort(
    (a, b) => a - b,
  );
}

export function budgetMinutes(text: string): number | undefined {
  const value = text.trim().replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 0xff10));
  if (!/^[0-9]{1,3}$/.test(value)) return;
  const minutes = Number(value);
  return minutes >= 5 && minutes <= 480 ? minutes : undefined;
}
