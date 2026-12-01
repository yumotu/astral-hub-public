import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { computeTailRisk } from "./bond-risk.mjs";
import { chinaDate, researchDividend, seriesResearch } from "./asset-research.mjs";

const EQUITY_WATCH = [
  { symbol: 'sh600519', code: '600519' }, { symbol: 'sz300750', code: '300750' },
  { symbol: 'sh600036', code: '600036' }, { symbol: 'sh510300', code: '510300' },
];
const BOND_AND_GOLD = [
  { id: 'bond', symbol: 'sh511010', name: '国债 ETF' },
  { id: 'gold', symbol: 'sh518880', name: '黄金 ETF' },
];

const ALLOWED_DATASETS = new Set([
  "fund_basic",
  "fund_nav",
  "index_daily",
  "daily_basic",
  "fina_indicator",
  "income",
  "balancesheet",
  "cashflow",
  "dividend",
  "us_daily_adj",
  "us_fina_indicator",
  "us_etf_basic",
  "us_etf_daily",
  "us_tradecal",
  "hk_daily",
  "fx_daily",
  "eco_cal",
]);

const DEFAULT_FUND_CODES = [
  "004870", "004597", "008163", "002611", "004253",
  "012922", "019172", "021528", "022364", "012773", "016790", "000084",
];

const DOMESTIC_INDEXES = [
  { symbol: "sh000001", code: "000001.SH", name: "上证指数", region: "中国A股" },
  { symbol: "sz399001", code: "399001.SZ", name: "深证成指", region: "中国A股" },
  { symbol: "sz399006", code: "399006.SZ", name: "创业板指", region: "中国A股" },
  { symbol: "sh000688", code: "000688.SH", name: "科创50", region: "中国A股" },
];

const INTERNATIONAL_INDEXES = [
  { symbol: "hkHSI", code: "HSI", name: "恒生指数", region: "中国香港", currency: "HKD" },
  { symbol: "hkHSTECH", code: "HSTECH", name: "恒生科技指数", region: "中国香港", currency: "HKD" },
  { symbol: "usSPY", code: "SPY", name: "标普500 ETF", region: "美国", currency: "USD" },
  { symbol: "usQQQ", code: "QQQ", name: "纳斯达克100 ETF", region: "美国", currency: "USD" },
];

const LIVE_SOURCES = [
  { name: "腾讯财经行情与历史接口", url: "https://finance.qq.com/", scope: "国内外指数、股票与 ETF 行情和日线" },
  { name: "天天基金公开接口", url: "https://fund.eastmoney.com/、https://api.fund.eastmoney.com/", scope: "基金名称、类别、净值和历史净值曲线" },
  { name: "ExchangeRate-API", url: "https://www.exchangerate-api.com/", scope: "参考汇率及发布时间" },
];

const DEFAULT_TIMEOUT_MS = 8_000;
const DASHBOARD_CACHE_MS = 60_000;
const FUND_CACHE_MS = 6 * 60 * 60 * 1_000;

function normalizeRecords(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.data)) return payload.data;
  if (payload && Array.isArray(payload.items)) return payload.items;
  return [];
}

function number(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function positive(value) {
  const parsed = number(value);
  return parsed > 0 ? parsed : null;
}

function tencentCurrency(symbol) {
  if (symbol.startsWith('hk')) return 'HKD';
  if (symbol.startsWith('us') || symbol.startsWith('hf_')) return 'USD';
  return 'CNY';
}

function matchesCurrency(holding, currency) {
  return !holding.currency || holding.currency === currency;
}

function isoDate(value) {
  if (!value) return null;
  const text = String(value).trim().replace(/^(\d{4})(\d{2})(\d{2}).*$/, "$1-$2-$3").replaceAll("/", "-").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(text);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === text ? text : null;
}

const sourceLabel = (source) => ({ tushare: 'Tushare', fixture: '本地数据快照' }[source] ?? null);

function extractJsonAssignment(text, variable) {
  const marker = `${variable} = `;
  const start = text.indexOf(marker);
  if (start < 0) return null;
  const valueStart = start + marker.length;
  const opening = text[valueStart];
  if (opening !== "[" && opening !== "{") return null;
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let index = valueStart; index < text.length; index += 1) {
    const character = text[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "[" || character === "{") depth += 1;
    if (character === "]" || character === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(valueStart, index + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function parseTencentQuotes(text) {
  const quotes = {};
  for (const part of String(text).split(";").map((item) => item.trim()).filter(Boolean)) {
    const match = part.match(/^v_([^=]+)="([\s\S]*)"$/);
    if (!match) continue;
    const fields = match[2].split("~");
    quotes[match[1]] = {
      symbol: match[1],
      name: fields[1] || match[1],
      code: fields[2] || null,
      price: positive(fields[3]),
      previous_close: positive(fields[4]),
      open: positive(fields[5]),
      change: number(fields[31]),
      change_percent: number(fields[32]),
      high: positive(fields[33]),
      low: positive(fields[34]),
      volume: number(fields[36]),
      as_of: isoDate(fields[30]),
      raw_timestamp: fields[30] || null,
    };
  }
  return quotes;
}

function parseTencentHistory(payload, symbol) {
  const bars = payload?.data?.[symbol];
  const rows = Array.isArray(bars?.qfqday) && bars.qfqday.length ? bars.qfqday : bars?.day;
  if (!Array.isArray(rows)) return [];
  const unique = new Map();
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const date = isoDate(row[0]);
    const close = positive(row[2]);
    if (date && close !== null) unique.set(date, {
      date, open: positive(row[1]), close, high: positive(row[3]), low: positive(row[4]), volume: number(row[5]),
    });
  }
  return [...unique.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function trend(history, length) {
  if (history.length < length || length < 2) return null;
  const last = history.at(-1)?.close;
  const first = history.at(-length)?.close;
  return closeChange(last, first);
}

function closeChange(last, first) {
  return last > 0 && first > 0 ? Number(((last / first - 1) * 100).toFixed(2)) : null;
}

function yearToDate(history) {
  const last = history.at(-1);
  if (!last) return null;
  const previous = history.findLast((row) => row.date.slice(0, 4) < last.date.slice(0, 4));
  return closeChange(last.close, previous?.close);
}

function annualizedReturn(points, days) {
  const ordered = points.filter((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y)).toSorted((left, right) => left.x - right.x);
  if (!ordered.length) return null;
  const latest = ordered.at(-1);
  const threshold = latest.x - days * 86_400_000;
  const reference = ordered.find((point) => point.x >= threshold) ?? ordered[0];
  if (!Number.isFinite(latest.y) || !Number.isFinite(reference.y) || reference.y <= 0) return null;
  const elapsedDays = (latest.x - reference.x) / 86_400_000;
  if (elapsedDays < days - 36) return null;
  return Number(((Math.pow(latest.y / reference.y, 365 / elapsedDays) - 1) * 100).toFixed(2));
}

function fundRiskMetrics(points) {
  const ordered = points.filter((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y)).toSorted((left, right) => left.x - right.x);
  const latestX = ordered.at(-1)?.x ?? null;
  const threeYearPoints = latestX === null ? [] : ordered.filter((point) => point.x >= latestX - 3 * 365 * 86_400_000);
  const values = threeYearPoints.map((point) => point.y).filter((value) => Number.isFinite(value) && value > 0);
  const coversThreeYears = values.length >= 360 && latestX - threeYearPoints[0].x >= 1060 * 86_400_000;
  const recentPoints = latestX === null ? [] : threeYearPoints.filter((point) => point.x >= latestX - 60 * 86_400_000);
  if (values.length < 2) {
    return {
      max_drawdown_3y: null,
      volatility_3y: null,
      max_drawdown_60d: null,
      volatility_60d: null,
      cvar_95_daily: null,
      var_95_daily: null,
      downside_deviation_3y: null,
      sortino_3y: null,
      return_observations: 0,
      cvar_observations: 0,
      cvar_tail_observations: 0,
      cvar_sample_quality: "insufficient",
    };
  }
  let peak = values[0];
  let maxDrawdown = 0;
  const returns = [];
  for (const value of values) {
    peak = Math.max(peak, value);
    maxDrawdown = Math.min(maxDrawdown, (value / peak - 1) * 100);
  }
  for (let index = 1; index < values.length; index += 1) returns.push(values[index] / values[index - 1] - 1);
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / returns.length;
  const recentValues = recentPoints.map((point) => point.y).filter((value) => Number.isFinite(value) && value > 0);
  let recentDrawdown = null;
  let recentVolatility = null;
  if (recentValues.length >= 2) {
    let recentPeak = recentValues[0];
    recentDrawdown = 0;
    for (const value of recentValues) {
      recentPeak = Math.max(recentPeak, value);
      recentDrawdown = Math.min(recentDrawdown, (value / recentPeak - 1) * 100);
    }
    const recentReturns = [];
    for (let index = 1; index < recentValues.length; index += 1) recentReturns.push(recentValues[index] / recentValues[index - 1] - 1);
    const recentMean = recentReturns.reduce((sum, value) => sum + value, 0) / recentReturns.length;
    const recentVariance = recentReturns.reduce((sum, value) => sum + (value - recentMean) ** 2, 0) / recentReturns.length;
    recentVolatility = Number((Math.sqrt(recentVariance) * Math.sqrt(252) * 100).toFixed(2));
  }
  return {
    max_drawdown_3y: coversThreeYears ? Number(maxDrawdown.toFixed(2)) : null,
    volatility_3y: coversThreeYears ? Number((Math.sqrt(variance) * Math.sqrt(252) * 100).toFixed(2)) : null,
    max_drawdown_60d: recentDrawdown === null ? null : Number(recentDrawdown.toFixed(2)),
    volatility_60d: recentVolatility,
    ...computeTailRisk(values),
  };
}

function parseFundList(text) {
  const start = text.indexOf("var r = ");
  if (start < 0) return [];
  const list = extractJsonAssignment(text.slice(start), "var r");
  return Array.isArray(list) ? list.map((row) => ({ code: row[0], name: row[2], category: row[3] })).filter((row) => row.code) : [];
}

function parseFundProfile(text) {
  const name = text.match(/var fS_name = "([^"]*)"/i)?.[1] ?? null;
  const code = text.match(/var fS_code = "([^"]*)"/i)?.[1] ?? null;
  const trend = extractJsonAssignment(text, "Data_netWorthTrend");
  const points = Array.isArray(trend) ? trend.map((point) => ({ x: positive(point?.x), y: positive(point?.y), distribution: point?.unitMoney })).filter((point) => point.x !== null && point.x <= 8.64e15 - 8 * 3_600_000 && point.y !== null) : [];
  const purchaseFee = number(text.match(/var fund_Rate\s*=\s*"([-+\d.]+)"/)?.[1]);
  return { code, name, points, purchaseFee };
}

export function researchSymbol(kind, input) {
  const value = String(input ?? '').trim();
  if (kind === 'fund') return /^\d{6}$/.test(value) ? value : null;
  if (kind !== 'stock') return null;
  if (/^(sh|sz)\d{6}$/i.test(value)) return value.toLowerCase();
  const exchangeCode = value.match(/^(\d{6})\.(SH|SZ)$/i);
  if (exchangeCode) return exchangeCode[2].toLowerCase() + exchangeCode[1];
  if (/^[56]\d{5}$/.test(value)) return 'sh' + value;
  if (/^[013]\d{5}$/.test(value)) return 'sz' + value;
  if (/^us[A-Z][A-Z.]{0,9}$/i.test(value)) return 'us' + value.slice(2).toUpperCase();
  if (/^hk\d{5}$/i.test(value)) return value.toLowerCase();
  return null;
}

function toFundCandidate(meta, profile, evidence = null) {
  const points = profile.points;
  const metrics = fundRiskMetrics(points);
  const latest = points.filter((point) => Number.isFinite(point?.x)).toSorted((left, right) => left.x - right.x).at(-1);
  const previous = points.filter((point) => Number.isFinite(point?.x)).toSorted((left, right) => left.x - right.x).at(-2);
  const bondMetrics = evidence?.metrics ?? {};
  const annualizedReturn3y = annualizedReturn(points, 365 * 3);
  const calmar3y = annualizedReturn3y !== null && metrics.max_drawdown_3y < 0
    ? Number((annualizedReturn3y / Math.abs(metrics.max_drawdown_3y)).toFixed(2))
    : null;
  return {
    code: meta.code,
    name: profile.name || meta.name || evidence?.name || meta.code,
    category: meta.category || evidence?.category || null,
    annualized_return_3y: annualizedReturn3y,
    annualized_return_5y: annualizedReturn(points, 365 * 5),
    max_drawdown_3y: metrics.max_drawdown_3y,
    volatility_3y: metrics.volatility_3y,
    max_drawdown_60d: metrics.max_drawdown_60d,
    volatility_60d: metrics.volatility_60d,
    cvar_95_daily: metrics.cvar_95_daily,
    var_95_daily: metrics.var_95_daily,
    downside_deviation_3y: metrics.downside_deviation_3y,
    sortino_3y: metrics.sortino_3y,
    calmar_3y: calmar3y,
    return_observations: metrics.return_observations,
    cvar_observations: metrics.cvar_observations,
    cvar_tail_observations: metrics.cvar_tail_observations,
    cvar_sample_quality: metrics.cvar_sample_quality,
    duration_years: bondMetrics.duration_years ?? null,
    duration_upper_bound_years: bondMetrics.duration_upper_bound_years ?? null,
    spread_duration_years: bondMetrics.spread_duration_years ?? null,
    credit_spread_bps: bondMetrics.credit_spread_bps ?? null,
    credit_quality_score: bondMetrics.credit_quality_score ?? null,
    leverage_ratio: bondMetrics.leverage_ratio ?? null,
    cash_ratio: bondMetrics.cash_ratio ?? null,
    repo_asset_ratio: bondMetrics.repo_asset_ratio ?? null,
    fixed_income_asset_ratio: bondMetrics.fixed_income_asset_ratio ?? null,
    equity_ratio: bondMetrics.equity_ratio ?? null,
    bond_evidence: evidence ? {
      report_date: evidence.report_date,
      published_date: evidence.published_date,
      source_url: evidence.source_url,
      evidence_notes: evidence.evidence_notes,
    } : null,
    data_as_of: latest ? chinaDate(latest.x) : null,
    current_price: latest?.y ?? null,
    previous_price: previous?.y ?? null,
    source: "eastmoney_fund_profile",
  };
}

function datasetCodes(params = {}) {
  const value = params.ts_code ?? params.fund_code ?? params.code;
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string") return value.split(",").map((item) => item.trim()).filter(Boolean);
  return [];
}

export async function createDataProvider({
  dataFile = process.env.INVESTMENT_DATA_FILE ?? fileURLToPath(new URL("../../data/portfolio-snapshot.json", import.meta.url)),
  bondEvidenceFile = process.env.INVESTMENT_BOND_EVIDENCE_FILE ?? fileURLToPath(new URL("../../data/bond-fund-evidence.json", import.meta.url)),
  token = process.env.TUSHARE_TOKEN,
  live = process.env.INVESTMENT_LIVE_DATA !== "0",
  fetchImpl = globalThis.fetch,
  timeoutMs = Number(process.env.INVESTMENT_LIVE_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS),
} = {}) {
  let fixture = null;
  if (dataFile) {
    try {
      fixture = JSON.parse(await readFile(dataFile, "utf8"));
    } catch (error) {
      if (process.env.INVESTMENT_DATA_FILE) throw error;
    }
  }
  let bondEvidence = { funds: {} };
  try {
    bondEvidence = JSON.parse(await readFile(bondEvidenceFile, "utf8"));
  } catch (error) {
    if (process.env.INVESTMENT_BOND_EVIDENCE_FILE) throw error;
  }
  const dashboardCache = { expiresAt: 0, value: null };
  let dashboardRequest = null;
  const fundCache = new Map();
  const researchCache = new Map();

  async function requestText(url, headers = {}, encoding) {
    if (typeof fetchImpl !== "function") throw new Error("No fetch implementation is available for live data.");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, { signal: controller.signal, headers: { "user-agent": "domestic-investment-mcp/0.1", ...headers } });
      if (!response.ok) throw new Error(`Live data request failed with HTTP ${response.status}.`);
      return encoding && typeof response.arrayBuffer === 'function'
        ? new TextDecoder(encoding).decode(await response.arrayBuffer())
        : await response.text();
    } catch (error) {
      if (error?.name === "AbortError") throw new Error(`Live data request timed out after ${timeoutMs}ms.`);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function requestJson(url, headers = {}) {
    const text = await requestText(url, headers);
    try { return JSON.parse(text); } catch { throw new Error("Live data source returned invalid JSON."); }
  }

  async function tencentQuotes(symbols) {
    return parseTencentQuotes(await requestText(`https://qt.gtimg.cn/q=${symbols.join(',')}`, {}, 'gb18030'));
  }

  async function tencentBars(symbol, count) {
    const payload = await requestJson(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},day,,,${count},qfq`);
    return {
      rows: parseTencentHistory(payload, symbol),
      adjusted: Array.isArray(payload?.data?.[symbol]?.qfqday) && payload.data[symbol].qfqday.length > 0,
    };
  }

  function fundResearch(profile) {
    const result = seriesResearch(profile.points.map((point) => ({ date: chinaDate(point.x), value: point.y })), '单位净值', '天天基金');
    const events = profile.points.flatMap((point) => {
      const amount = typeof point.distribution === 'string'
        ? number(point.distribution.match(/分红[^\d]*([\d.]+)\s*元/)?.[1]) : null;
      return amount === null ? [] : [{ date: chinaDate(point.x), amount }];
    });
    const dividends = researchDividend(events, result.as_of, '天天基金净值记录');
    return {
      ...result, name: profile.name, dividends,
      sources: result.sources.length || profile.purchaseFee === null ? result.sources : ['天天基金'],
      valuation: { status: '净值口径', metrics: Number.isFinite(profile.purchaseFee) ? [{ label: '参考申购费率', value: `${profile.purchaseFee}%`, detail: '天天基金展示费率' }] : [], note: '基金估值需依据持仓或跟踪指数，单位净值用于展示历史走势。' },
      missing: [
        ...(!result.history.length ? ['每日单位净值'] : []),
        '基金估值及口径',
        ...(!dividends ? ['分红公告'] : []),
      ],
    };
  }

  async function licensedFundNav(code) {
    const ticker = `${code}.OF`;
    const response = await query('fund_nav', { ts_code: ticker }, 'ts_code,nav_date,unit_nav,accum_nav,adj_nav');
    const rows = response.records.filter((row) => row.ts_code === ticker || row.ts_code === code)
      .map((row) => ({ ...row, trade_date: isoDate(row.nav_date ?? row.trade_date) }))
      .filter((row) => row.trade_date).sort((left, right) => left.trade_date.localeCompare(right.trade_date));
    return { rows, source: response.source };
  }

  async function licensedFundResearch(code) {
    const { rows, source } = await licensedFundNav(code);
    const result = seriesResearch(rows.map((row) => ({ date: row.trade_date, value: positive(row.unit_nav ?? row.nav) })), '单位净值', sourceLabel(source));
    return { ...result, missing: [...(!result.history.length ? ['每日单位净值'] : []), '基金估值及口径', '分红公告'] };
  }

  async function stockResearch(symbol) {
    const ticker = /^(sh6|sz[03])\d{5}$/.test(symbol) ? `${symbol.slice(2)}.${symbol.slice(0, 2).toUpperCase()}` : null;
    const recent = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
    const [bars, quotes, valuationRows, distributions] = await Promise.allSettled([
      live ? tencentBars(symbol, 800) : null,
      live ? tencentQuotes([symbol]) : null,
      ticker && (token || fixture?.datasets?.daily_basic) ? query('daily_basic', { ts_code: ticker, start_date: recent }, 'ts_code,trade_date,pe_ttm,pb,dv_ttm') : null,
      ticker && (token || fixture?.datasets?.dividend) ? query('dividend', { ts_code: ticker, div_proc: '实施' }, 'ts_code,record_date,ex_date,pay_date,cash_div_tax') : null,
    ]);
    const result = seriesResearch(
      (bars.value?.rows ?? []).map((row) => ({ date: row.date, value: row.close })),
      bars.value?.adjusted ? '前复权收盘价' : '收盘价', '腾讯财经日线',
    );
    const quote = quotes.value?.[symbol];
    const latest = valuationRows.value?.records.filter((row) => row.ts_code === ticker)
      .toSorted((a, b) => String(a.trade_date).localeCompare(String(b.trade_date))).at(-1);
    const valuationSource = sourceLabel(valuationRows.value?.source);
    const valuationDate = isoDate(latest?.trade_date);
    const valuationFields = [['市盈率 TTM', number(latest?.pe_ttm), ' 倍'], ['市净率', number(latest?.pb), ' 倍'], ['股息率 TTM', number(latest?.dv_ttm), '%']];
    const metrics = valuationFields.flatMap(([label, value, unit]) => value === null ? [] : [{ label, value: `${value}${unit}`, detail: `${valuationSource} · ${valuationDate || '日期待核实'}` }]);
    const dividendSource = sourceLabel(distributions.value?.source);
    const dividends = researchDividend(
      (distributions.value?.records ?? []).filter((row) => row.ts_code === ticker)
        .map((row) => ({ date: isoDate(row.pay_date || row.ex_date || row.record_date), amount: number(row.cash_div_tax) })),
      chinaDate(Date.now()), `${dividendSource} · 税前每股现金分红`,
    );
    return {
      ...result, name: quote?.name, as_of: result.as_of ?? quote?.as_of ?? valuationDate ?? dividends?.last_date ?? null,
      sources: [...new Set([...result.sources, Number.isFinite(quote?.price) && '腾讯财经行情', metrics.length && valuationSource, dividends && dividendSource].filter(Boolean))],
      valuation: metrics.length ? { status: '每日指标', metrics } : null, dividends,
      missing: [
        ...(!result.history.length ? ['日收盘价走势'] : []),
        ...(ticker ? valuationFields.filter(([, value]) => value === null).map(([label]) => label) : ['估值及口径']),
        ...(!dividends ? ['分红公告'] : []),
      ],
    };
  }

  async function assetResearch(kind, input) {
    const symbol = researchSymbol(kind, input);
    if (!symbol) throw Object.assign(new Error('该标的代码暂不支持在线查询。'), { status: 400 });
    const key = `${kind}:${symbol}`;
    const cached = researchCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.promise;
    const entry = { expiresAt: Number.POSITIVE_INFINITY, promise: null };
    entry.promise = (async () => {
      try {
        if (kind === 'stock') return await stockResearch(symbol);
        if (live) {
          try {
            const profile = parseFundProfile(await requestText(`https://fund.eastmoney.com/pingzhongdata/${symbol}.js`));
            if ((!profile.code || profile.code === symbol) && profile.points.length) return fundResearch(profile);
          } catch { /* Fall back to a configured licensed source. */ }
        }
        if (token || fixture?.datasets?.fund_nav) return await licensedFundResearch(symbol);
      } catch {
        // Upstream sources can be unavailable while account lookup remains usable.
      }
      return { history: [], sources: [], missing: ['每日单位净值', '基金估值及口径', '分红公告'] };
    })().then((result) => {
      entry.expiresAt = Date.now() + (result.sources.length ? 15 * 60_000 : 60_000);
      return result;
    });
    researchCache.delete(key);
    researchCache.set(key, entry);
    if (researchCache.size > 160) researchCache.delete(researchCache.keys().next().value);
    return entry.promise;
  }

  async function queryLive(dataset, params = {}) {
    const codes = datasetCodes(params);
    if (dataset === "fund_basic") {
      return { source: "eastmoney", dataset, records: parseFundList(await requestText("https://fund.eastmoney.com/js/fundcode_search.js")), params };
    }
    if (dataset === "fund_nav") {
      const code = codes[0];
      if (!code) throw new Error("fund_nav requires fund_code or ts_code.");
      const profile = parseFundProfile(await requestText(`https://fund.eastmoney.com/pingzhongdata/${encodeURIComponent(code)}.js`));
      return { source: "eastmoney", dataset, records: profile.points.map((point) => ({ ts_code: code, trade_date: chinaDate(point.x), nav: point.y, nav_date: chinaDate(point.x), unit_nav: point.y })), params };
    }
    const symbols = {
      index_daily: { "000001.SH": "sh000001", "399001.SZ": "sz399001", "399006.SZ": "sz399006", "000688.SH": "sh000688" },
      hk_daily: { HSI: "hkHSI", HSTECH: "hkHSTECH" },
      us_daily_adj: { SPY: "usSPY", QQQ: "usQQQ" },
    }[dataset];
    const symbol = symbols?.[params.ts_code];
    if (symbol) {
      const end = new Date();
      const start = new Date(end);
      start.setFullYear(start.getFullYear() - 5);
      const payload = await requestJson(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},day,${start.toISOString().slice(0, 10)},${end.toISOString().slice(0, 10)},2000,qfq`);
      return { source: "tencent", dataset, records: parseTencentHistory(payload, symbol), params };
    }
    throw new Error(`Live source does not provide ${dataset} without TUSHARE_TOKEN.`);
  }

  async function query(dataset, params = {}, fields = "") {
    if (!ALLOWED_DATASETS.has(dataset)) throw new Error(`Unsupported dataset: ${dataset}. Allowed datasets are ${[...ALLOWED_DATASETS].join(", ")}.`);
    if (fixture?.datasets?.[dataset]) return { source: "fixture", dataset, records: normalizeRecords(fixture.datasets[dataset]), params };
    if (token) {
      const response = await fetchImpl("https://api.tushare.pro", { method: "POST", signal: AbortSignal.timeout(timeoutMs), headers: { "content-type": "application/json" }, body: JSON.stringify({ token, api_name: dataset, params, fields }) });
      if (!response.ok) throw new Error(`Tushare request failed with HTTP ${response.status}.`);
      const payload = await response.json();
      if (payload.code !== 0) throw new Error(`Tushare ${dataset} failed: ${payload.msg ?? "unknown error"}`);
      const fieldsList = payload.data?.fields ?? [];
      const records = (payload.data?.items ?? []).map((row) => Object.fromEntries(fieldsList.map((field, index) => [field, row[index]])));
      return { source: "tushare", dataset, records, params };
    }
    if (live) return queryLive(dataset, params);
    throw new Error("No data source configured. Set TUSHARE_TOKEN, INVESTMENT_DATA_FILE, or enable live public data.");
  }

  function fixtureCandidates(kind) {
    const list = fixture?.[kind];
    return Array.isArray(list) ? list : [];
  }

  async function funds(codes = []) {
    const candidates = fixtureCandidates("funds");
    if (candidates.length && !token && !live) return codes.length ? candidates.filter((item) => codes.includes(item.code)) : candidates;
    const requested = codes.length ? codes.slice(0, 20) : DEFAULT_FUND_CODES;
    if (token) {
      const outcomes = await Promise.allSettled(requested.map(async (code) => {
        const { rows, source } = await licensedFundNav(code);
        const prices = rows.filter((row) => positive(row.unit_nav ?? row.nav) !== null);
        if (!prices.length) return null;
        const points = rows.map((row) => ({ x: Date.parse(row.trade_date), y: positive(row.adj_nav ?? row.accum_nav ?? row.unit_nav ?? row.nav) })).filter((point) => point.y !== null);
        const metrics = fundRiskMetrics(points);
        const annualizedReturn3y = annualizedReturn(points, 365 * 3);
        const calmar3y = annualizedReturn3y !== null && metrics.max_drawdown_3y < 0
          ? Number((annualizedReturn3y / Math.abs(metrics.max_drawdown_3y)).toFixed(2))
          : null;
        const evidence = bondEvidence.funds?.[code] ?? null;
        const bondMetrics = evidence?.metrics ?? {};
        return {
          code,
          name: code,
          category: evidence?.category ?? null,
          annualized_return_3y: annualizedReturn3y,
          annualized_return_5y: annualizedReturn(points, 365 * 5),
          max_drawdown_3y: metrics.max_drawdown_3y,
          volatility_3y: metrics.volatility_3y,
          max_drawdown_60d: metrics.max_drawdown_60d,
          volatility_60d: metrics.volatility_60d,
          cvar_95_daily: metrics.cvar_95_daily,
          var_95_daily: metrics.var_95_daily,
          downside_deviation_3y: metrics.downside_deviation_3y,
          sortino_3y: metrics.sortino_3y,
          calmar_3y: calmar3y,
          return_observations: metrics.return_observations,
          cvar_observations: metrics.cvar_observations,
          cvar_tail_observations: metrics.cvar_tail_observations,
          cvar_sample_quality: metrics.cvar_sample_quality,
          duration_years: bondMetrics.duration_years ?? null,
          duration_upper_bound_years: bondMetrics.duration_upper_bound_years ?? null,
          spread_duration_years: bondMetrics.spread_duration_years ?? null,
          credit_spread_bps: bondMetrics.credit_spread_bps ?? null,
          credit_quality_score: bondMetrics.credit_quality_score ?? null,
          leverage_ratio: bondMetrics.leverage_ratio ?? null,
          cash_ratio: bondMetrics.cash_ratio ?? null,
          repo_asset_ratio: bondMetrics.repo_asset_ratio ?? null,
          fixed_income_asset_ratio: bondMetrics.fixed_income_asset_ratio ?? null,
          equity_ratio: bondMetrics.equity_ratio ?? null,
          bond_evidence: evidence ? { report_date: evidence.report_date, published_date: evidence.published_date, source_url: evidence.source_url, evidence_notes: evidence.evidence_notes } : null,
          data_as_of: prices.at(-1).trade_date,
          current_price: positive(prices.at(-1).unit_nav ?? prices.at(-1).nav),
          previous_price: positive(prices.at(-2)?.unit_nav ?? prices.at(-2)?.nav),
          source,
        };
      }));
      const result = outcomes.flatMap((outcome) => outcome.status === 'fulfilled' && outcome.value ? [outcome.value] : []);
      if (result.length || !live) return result;
    }
    if (!live) return candidates;
    const now = Date.now();
    let metadata = new Map();
    try {
      metadata = new Map(parseFundList(await requestText("https://fund.eastmoney.com/js/fundcode_search.js")).map((item) => [item.code, item]));
    } catch { /* Profile data remains useful when the optional metadata endpoint is unavailable. */ }
    const fetched = await Promise.all(requested.map(async (code) => {
      const cached = fundCache.get(code);
      if (cached && cached.expiresAt > now) return cached.value;
      try {
        const profile = parseFundProfile(await requestText(`https://fund.eastmoney.com/pingzhongdata/${encodeURIComponent(code)}.js`));
        if (!profile.points.length || (profile.code && profile.code !== code)) return null;
        const value = toFundCandidate(metadata.get(code) ?? { code }, profile, bondEvidence.funds?.[code] ?? null);
        fundCache.set(code, { expiresAt: now + FUND_CACHE_MS, value });
        return value;
      } catch { return null; }
    }));
    return fetched.filter(Boolean);
  }

  async function liveMarket() {
    const instruments = [...DOMESTIC_INDEXES, ...BOND_AND_GOLD];
    const [quotesResult, ...historyResults] = await Promise.allSettled([
      tencentQuotes([...instruments, ...EQUITY_WATCH].map((item) => item.symbol)),
      ...instruments.map((item) => tencentBars(item.symbol, 125)),
    ]);
    const quotes = quotesResult.value ?? {};
    const histories = new Map(instruments.map((item, index) => [item.symbol, historyResults[index].value?.rows ?? []]));
    const benchmarks = DOMESTIC_INDEXES.flatMap((item) => {
      const history = histories.get(item.symbol);
      return history.length >= 20 ? [{ name: item.name, code: item.code, trend_20d: trend(history, 20), trend_60d: trend(history, 60), as_of: history.at(-1).date }] : [];
    });
    const asOf = benchmarks.map((item) => item.as_of).sort().at(-1) ?? null;
    const assets = {};
    for (const item of BOND_AND_GOLD) {
      const quote = quotes[item.symbol];
      const history = histories.get(item.symbol);
      const quoteAvailable = Number.isFinite(quote?.price);
      if (history.length >= 20) assets[item.id] = { as_of: history.at(-1).date, benchmarks: [{ name: item.name, trend_20d: trend(history, 20), trend_60d: trend(history, 60) }] };
      if (assets[item.id] || quoteAvailable) {
        assets[item.id + '_meta'] = { as_of: quoteAvailable ? quote.as_of : null, quote: quoteAvailable ? { value: quote.price, change_1d: quote.change_percent, unit: '元', as_of: quote.as_of } : null, source: `腾讯财经 · ${item.name}代理指标` };
      }
    }
    const reference = quotes.sh000001;
    return {
      snapshot: asOf ? { as_of: asOf, benchmarks, breadth: null, macro: null } : null,
      reference: Number.isFinite(reference?.price) ? { as_of: reference.as_of, quote: { value: reference.price, change_1d: reference.change_percent, unit: '点', as_of: reference.as_of }, source: '腾讯财经 · 上证指数' } : null,
      assets,
      watch: EQUITY_WATCH.flatMap((item) => {
        const quote = quotes[item.symbol];
        return Number.isFinite(quote?.price) ? [{ code: item.code, name: quote.name, data_as_of: quote.as_of, price: quote.price, change_1d: quote.change_percent }] : [];
      }),
      sources: asOf || Object.values(quotes).some((quote) => Number.isFinite(quote.price)) ? LIVE_SOURCES.filter((source) => source.name.includes("腾讯")) : [],
    };
  }

  async function liveInternational() {
    const [quoteResult, ...historyResults] = await Promise.allSettled([
      tencentQuotes(INTERNATIONAL_INDEXES.map((item) => item.symbol)),
      ...INTERNATIONAL_INDEXES.map((item) => tencentBars(item.symbol, 270)),
    ]);
    const quotes = quoteResult.value ?? {};
    const histories = new Map(INTERNATIONAL_INDEXES.map((item, index) => [item.symbol, historyResults[index].value?.rows ?? []]));
    const benchmarks = INTERNATIONAL_INDEXES.flatMap((item) => {
      const history = histories.get(item.symbol);
      return history.length >= 20 ? [{ name: item.name, code: item.code, trend_20d: trend(history, 20), trend_60d: trend(history, 60), as_of: history.at(-1).date }] : [];
    });
    const asOf = benchmarks.map((item) => item.as_of).sort().at(-1) ?? null;
    const reference = quotes.hkHSI;
    return {
      market: asOf ? { as_of: asOf, benchmarks, breadth: null, macro: null } : null,
      reference: Number.isFinite(reference?.price) ? { as_of: reference.as_of, quote: { value: reference.price, change_1d: reference.change_percent, unit: '点', as_of: reference.as_of }, source: '腾讯财经 · 恒生指数' } : null,
      indices: INTERNATIONAL_INDEXES.map((item) => {
        const history = histories.get(item.symbol);
        return { ...item, price: quotes[item.symbol]?.price, change_1d: quotes[item.symbol]?.change_percent, change_1m: trend(history, 22), ytd: yearToDate(history), valuation_percentile: null, data_as_of: quotes[item.symbol]?.as_of };
      }).filter((item) => Number.isFinite(item.price)),
      stocks: [], sources: asOf || Object.values(quotes).some((quote) => Number.isFinite(quote.price)) ? LIVE_SOURCES.filter((source) => source.name.includes("腾讯")) : [],
    };
  }

  async function referenceFx() {
    const payload = await requestJson('https://open.er-api.com/v6/latest/USD');
    const value = positive(payload?.rates?.CNY);
    if (value === null) return null;
    const asOf = isoDate(payload.time_last_update_utc ? new Date(payload.time_last_update_utc).toJSON() : null);
    return { as_of: asOf, quote: { value, unit: 'USD/CNY', as_of: asOf }, source: 'ExchangeRate-API · 美元兑人民币' };
  }

  async function getDashboardSeed() {
    if (dashboardCache.value && dashboardCache.expiresAt > Date.now()) return dashboardCache.value;
    if (dashboardRequest) return dashboardRequest;
    dashboardRequest = (async () => {
      const localSource = fixture?.portfolio?.source === "user_screenshot" ? "user_snapshot" : fixture ? "local_file" : "unconfigured";
      const base = { source: token && fixture ? `tushare+${localSource}` : token ? "tushare" : localSource, funds: fixtureCandidates("funds"), market: fixture?.market ?? null, stocks: fixtureCandidates("stocks"), international: fixture?.international ?? null, asset_markets: { ...fixture?.asset_markets }, portfolio: fixture?.portfolio ?? null, sources: [], missing: [] };
      if (!live) { if (token && !base.funds.length) base.funds = await funds(); return base; }
      const [marketResult, internationalResult, fundsResult, fxResult] = await Promise.allSettled([
        liveMarket(), base.international ? null : liveInternational(), base.funds.length ? null : funds(), base.asset_markets.fx_meta ? null : referenceFx(),
      ]);
      if (marketResult.value) {
        base.market ??= marketResult.value.snapshot;
        base.market_reference = marketResult.value.reference;
        base.asset_markets = { ...marketResult.value.assets, ...base.asset_markets };
        if (!base.stocks.length) base.stock_watch = marketResult.value.watch;
        base.sources.push(...marketResult.value.sources);
      }
      if (internationalResult.value) {
        base.international = internationalResult.value;
        base.sources.push(...internationalResult.value.sources);
      }
      if (fxResult.value) {
        base.asset_markets.fx_meta = fxResult.value;
        base.sources.push(LIVE_SOURCES.find((source) => source.name === 'ExchangeRate-API'));
      }
      if (fundsResult.value?.length) {
        base.funds = fundsResult.value;
        if (base.funds.some((item) => item.source === 'eastmoney_fund_profile')) base.sources.push(...LIVE_SOURCES.filter((source) => source.name.includes("天天")));
        if (base.funds.some((item) => item.source === 'tushare')) base.sources.push({ name: 'Tushare', url: 'https://tushare.pro/', scope: '基金单位净值和复权历史' });
        base.sources.push(...Object.values(bondEvidence.funds ?? {}).map((item) => ({ name: `${item.name}定期报告`, url: item.source_url, scope: "基金资产构成、久期与流动性证据" })));
      }
      if (!base.market) base.missing.push('国内权益市场趋势');
      if (!base.international?.market) base.missing.push('海外权益市场趋势');
      if (!base.funds.length) base.missing.push('基金净值');
      if (!base.asset_markets.fx_meta && !base.asset_markets.fx) base.missing.push('参考汇率');
      base.source = base.sources.length ? "live:public" : localSource;
      base.sources = [...new Map(base.sources.map((source) => [source.name, source])).values()];
      dashboardCache.value = base; dashboardCache.expiresAt = Date.now() + DASHBOARD_CACHE_MS;
      return base;
    })();
    try {
      return await dashboardRequest;
    } finally {
      dashboardRequest = null;
    }
  }

  function stockSymbol(symbol) {
    return researchSymbol('stock', symbol);
  }

  async function quoteHoldings(holdings = []) {
    if (!live) return [];
    const quotes = [];
    const stockHoldings = holdings.filter((holding) => {
      if (!['domestic_equity', 'international_equity'].includes(holding.asset_type)) return false;
      const symbol = stockSymbol(holding.symbol);
      return symbol && matchesCurrency(holding, tencentCurrency(symbol));
    });
    if (stockHoldings.length) {
      try {
        const symbols = [...new Set(stockHoldings.map((holding) => stockSymbol(holding.symbol)))];
        const parsed = await tencentQuotes(symbols);
        for (const holding of stockHoldings) {
          const quote = parsed[stockSymbol(holding.symbol)];
          if (Number.isFinite(quote?.price)) quotes.push({ id: holding.id, current_price: quote.price, previous_close: quote.previous_close, price_as_of: quote.as_of, source: 'tencent' });
        }
      } catch {
        // Keep manual values when a public quote source is unavailable.
      }
    }
    for (const holding of holdings.filter((item) => item.asset_type === 'fund' && item.symbol && matchesCurrency(item, 'CNY'))) {
      try {
        const candidate = (await funds([holding.symbol]))[0];
        // NAV data lacks a settlement-currency field. Exclude named foreign share classes from the CNY path.
        if (/(?:美元|港币|港元)(?:现汇|现钞|份额|类)?(?=[A-Z]?[)）]?$)/i.test(candidate?.name ?? '')) continue;
        if (positive(candidate?.current_price) !== null && candidate.source !== 'fixture') quotes.push({ id: holding.id, current_price: candidate.current_price, previous_close: candidate.previous_price, price_as_of: candidate.data_as_of ? `${candidate.data_as_of}T00:00:00.000Z` : null, source: candidate.source === 'tushare' ? 'tushare' : 'eastmoney' });
      } catch {
        // Keep manual values when a fund profile is temporarily unavailable.
      }
    }
    const preciousSymbol = (holding) => ['hf_XAU', 'hf_GC'].includes(holding.symbol) ? holding.symbol : stockSymbol(holding.symbol);
    const precious = holdings.filter((holding) => {
      if (holding.asset_type !== 'gold') return false;
      const symbol = preciousSymbol(holding);
      return ['hf_XAU', 'hf_GC', 'sh518880', 'sz159934', 'sz159937'].includes(symbol) && matchesCurrency(holding, tencentCurrency(symbol));
    });
    if (precious.length) {
      try {
        const parsed = await tencentQuotes(precious.map(preciousSymbol));
        for (const holding of precious) {
          const quote = parsed[preciousSymbol(holding)];
          if (Number.isFinite(quote?.price)) quotes.push({ id: holding.id, current_price: quote.price, previous_close: quote.previous_close, price_as_of: quote.as_of, source: 'tencent' });
        }
      } catch {
        // Keep manual values when a precious-metal quote is unavailable.
      }
    }
    const fxHoldings = holdings.filter((holding) => holding.asset_type === 'fx' && /^[A-Z]{3}$/.test(holding.symbol) && matchesCurrency(holding, 'CNY'));
    for (const holding of fxHoldings) {
      try {
        const payload = await requestJson(`https://open.er-api.com/v6/latest/${holding.symbol}`);
        const rate = positive(payload?.rates?.CNY);
        const updated = positive(payload?.time_last_update_unix);
        if (rate !== null) quotes.push({ id: holding.id, current_price: rate, price_as_of: updated === null ? null : new Date(updated * 1000).toJSON(), source: 'open.er-api' });
      } catch {
        // Keep manual values when the FX source is unavailable.
      }
    }
    return quotes;
  }

  return { query, getDashboardSeed, funds, quoteHoldings, assetResearch };
}

export { ALLOWED_DATASETS, DEFAULT_FUND_CODES, DOMESTIC_INDEXES, INTERNATIONAL_INDEXES, LIVE_SOURCES, parseTencentQuotes, parseTencentHistory, parseFundProfile };
