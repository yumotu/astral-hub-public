const domains = {
  domestic_equity: {
    reference: '国内参考指数',
    watch: '对照主要宽基指数和上涨股票占比，观察涨跌是否扩展到更多行业。',
    scope: '参考指数只反映所选市场样本。判断整体强弱还需市场宽度和行业分布。',
  },
  international_equity: {
    reference: '海外参考指数',
    watch: '按各自收盘时间对照美国和亚洲主要指数，观察不同市场是同向变化还是继续分化。',
    scope: '不同市场收盘时间和币种各异。单一参考指数的涨跌只适用于对应市场。',
  },
  bond: {
    reference: '固收代理报价',
    watch: '对照国债收益率、信用利差和不同久期品种的走势，核对变动来自利率还是信用条件。',
    scope: '当前报价反映代表性固收代理。票息、信用风险和不同久期的表现需另看对应数据。',
  },
  gold: {
    reference: '黄金代理报价',
    watch: '将黄金走势与原油、工业金属分别核对，再观察美元和实际利率的变化。',
    scope: '当前报价反映黄金样本。大宗商品整体判断还需原油、工业金属等其他行情。',
  },
  fx: {
    reference: '参考汇率',
    watch: '用同口径的连续汇率报价核对波动，再单独查看短端利率或货币基金收益评估现金环境。',
    scope: '参考汇率只反映对应货币对。现金收益需查看短端利率或货币基金收益。',
  },
};

const fallback = {
  reference: '参考报价',
  watch: '对照后续多日数据和同口径基准，核对变化能否持续。',
  scope: '参考报价的解释范围限于已提供的数据。',
};

const signals = {
  risk_on: '现有综合指标偏强',
  risk_off: '现有综合指标偏弱',
  mixed: '已覆盖的指标之间存在分化',
  neutral: '现有综合指标处于中性区间',
};

const componentLabels = { trend: '趋势', breadth: '市场宽度', valuation: '估值', macro: '宏观' };
const missingLabels = {
  'benchmarks.trend_20d_or_trend_60d': '中期趋势',
  breadth: '市场宽度',
  'benchmarks.valuation_percentile': '估值',
  macro: '宏观',
};

const validScore = (value) => Number.isFinite(value) && value >= 0 && value <= 100;
const date = (value) => typeof value === 'string' ? value.match(/^(\d{4}-\d{2}-\d{2})(?:$|[T ])/u)?.[1] ?? null : null;

/**
 * @param {{ id: string, status?: string, market?: { score?: number | null, confidence?: number | null, regime?: string, as_of?: string | null, missing?: string[], observations?: { benchmark_count?: number, components?: Partial<Record<'trend'|'breadth'|'valuation'|'macro', number | null>> } }, quote?: { value?: number | null, unit?: string, change_1d?: number | null, as_of?: string | null } | null }} area
 * @returns {{ summary: string, evidence: string[], watch: string, limitation: string }}
 */
export function analyzeInvestmentMarketArea(area) {
  const { id, market, quote, status } = area;
  const { reference, watch, scope } = Object.hasOwn(domains, id) ? domains[id] : fallback;
  const hasScore = status !== 'quote_only' && status !== 'pending' && validScore(market?.score);
  const hasQuote = Number.isFinite(quote?.value);
  const change = hasQuote && Number.isFinite(quote?.change_1d) ? quote.change_1d : null;
  const marketDate = date(market?.as_of);
  const quoteDate = date(quote?.as_of);
  const isUsdCny = id === 'fx' && typeof quote?.unit === 'string' && quote.unit.trim().toUpperCase() === 'USD/CNY';
  const quoteName = isUsdCny ? '美元兑人民币' : reference;
  const observations = market?.observations;
  const benchmarkCount = observations?.benchmark_count;
  const components = Object.entries(componentLabels).flatMap(([key, label]) => {
    const value = observations?.components?.[key];
    return validScore(value) ? [{ label, value }] : [];
  });
  const rankings = components.toSorted((a, b) => b.value - a.value);
  const high = rankings[0];
  const low = rankings.at(-1);
  const note = high && low && high.value !== low.value
    ? `${high.label}评分最高（${high.value.toFixed(1)}），${low.label}评分最低（${low.value.toFixed(1)}）。`
    : high && rankings.length === 1
      ? `当前评分由${high.label}数据支持。`
      : Number.isInteger(benchmarkCount) && benchmarkCount > 0
        ? `本次判断覆盖 ${benchmarkCount} 个基准。`
        : '';
  let summary = hasScore
    ? `${Object.hasOwn(signals, market?.regime ?? '') ? signals[market.regime] : '已有综合评分，态势标签待补充'}。${note}`
    : hasQuote ? `当前以${quoteName}报价为主，综合态势仍待更多数据。` : '当前缺少可用报价和综合指标，领域判断待补充。';
  if (isUsdCny && change !== null && Number(Math.abs(change).toFixed(2)) > 0)
    summary += `人民币相对美元较前次报价${change > 0 ? '走弱' : '走强'}。`;

  const evidence = [];
  if (hasScore) {
    if (Number.isInteger(benchmarkCount) && benchmarkCount > 0) evidence.push(`评分覆盖 ${benchmarkCount} 个基准。`);
    if (components.length) evidence.push(`分项评分（满分 100）为${components.map(({ label, value }) => `${label} ${value.toFixed(1)}`).join('、')}。`);
  }
  if (change !== null) {
    const magnitude = Math.abs(change).toFixed(2);
    const comparison = id === 'fx' ? '较前一报价' : '较前收盘';
    if (change === 0) evidence.push(`${quoteName}${comparison}持平。`);
    else if (Number(magnitude) === 0) evidence.push(`${quoteName}${comparison}变动不足 0.01%。`);
    else {
      const move = `${quoteName}${comparison}${change > 0 ? '上涨' : '下跌'} ${magnitude}%。`;
      const fxDirection = isUsdCny ? `人民币相对美元${change > 0 ? '走弱' : '走强'}。` : '';
      evidence.push(move + fxDirection);
    }
  }

  const limits = [scope];
  if (hasScore && validScore(market?.confidence) && market.confidence < 50) limits.push('评分数据覆盖较低，当前信号容易受少数指标影响。');
  const gaps = (market?.missing ?? []).filter((field) => Object.hasOwn(missingLabels, field)).map((field) => missingLabels[field]);
  if (gaps.length) limits.push(`仍缺${[...new Set(gaps)].join('、')}数据。`);
  if (hasScore && hasQuote && marketDate && quoteDate && marketDate !== quoteDate) limits.push(`评分日期为 ${marketDate}，报价日期为 ${quoteDate}。`);
  if ((hasScore || hasQuote) && !(hasScore ? marketDate : quoteDate || marketDate)) limits.push('数据日期待确认。');
  if (hasQuote && change === null) limits.push('暂无同口径的前值可比较。');
  return { summary, evidence, watch, limitation: limits.join('') };
}
