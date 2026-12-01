const dayMs = 86_400_000;
const windows = [['1M', 31, 23, 10], ['3M', 92, 82, 35], ['1Y', 366, 330, 120], ['3Y', 1097, 1060, 360]];

export function chinaDate(timestamp) {
  return new Date(timestamp + 8 * 3_600_000).toISOString().slice(0, 10);
}

export function seriesResearch(rows, unit, source) {
  const byDate = new Map();
  for (const { date, value } of rows) {
    if (date && Number.isFinite(value) && value > 0) byDate.set(date, value);
  }
  const ordered = [...byDate].sort(([a], [b]) => a.localeCompare(b));
  const latest = ordered.at(-1)?.[0] ?? null;
  const latestMs = Date.parse(latest);
  const inWindow = (days) => ordered.filter(([date]) => Date.parse(date) >= latestMs - (days - 1) * dayMs);
  function chart(period, selected) {
    const labels = selected.map(([date]) => date);
    const points = selected.map(([, value]) => value);
    return {
      period, unit, granularity: 'day', labels, points,
      change_percent: Number(((points.at(-1) / points[0] - 1) * 100).toFixed(2)),
    };
  }
  const available = inWindow(1097);
  const history = windows.flatMap(([period, days, minDays, minPoints]) => {
    const selected = inWindow(days);
    if (selected.length < minPoints || latestMs - Date.parse(selected[0][0]) < minDays * dayMs) return [];
    return [chart(period, selected)];
  });
  if (available.length >= 2 && !history.some((series) => series.labels[0] === available[0][0]))
    history.push(chart('可用区间', available));
  const risk = { metrics: [], note: `按${unit}日序列计算，历史数据不代表未来表现。` };
  const yearly = history.find((series) => series.period === '1Y');
  if (yearly) {
    const returns = yearly.points.slice(1).map((value, index) => value / yearly.points[index] - 1);
    const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
    const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1);
    risk.volatility_1y = Number((Math.sqrt(variance * 252) * 100).toFixed(2));
  }
  if (available.length >= 2) {
    let peak = available[0][1];
    let drawdown = 0;
    for (const [, value] of available) {
      peak = Math.max(peak, value);
      drawdown = Math.min(drawdown, value / peak - 1);
    }
    const value = Number((drawdown * 100).toFixed(2));
    if (history.some((series) => series.period === '3Y'))
      risk.max_drawdown_3y = value;
    else
      risk.metrics.push({ label: '可用区间最大回撤', value: `${value.toFixed(2)}%`, detail: `${available[0][0]} 至 ${latest}`, tone: value < 0 ? 'negative' : 'neutral' });
  }
  return { as_of: latest, history, risk, sources: latest && source ? [source] : [] };
}

export function researchDividend(events, asOf, source) {
  const sorted = events.filter((event) => Number.isFinite(event.amount) && event.amount > 0 && event.date)
    .toSorted((a, b) => a.date.localeCompare(b.date));
  const recent = sorted.filter((event) => !asOf || event.date <= asOf).at(-1);
  const next = sorted.find((event) => asOf && event.date > asOf);
  if (!recent && !next) return null;
  return {
    last_amount: recent?.amount,
    last_date: recent?.date,
    next_date: next?.date,
    note: `来源 ${source}，具体分配以公告为准。`,
  };
}
