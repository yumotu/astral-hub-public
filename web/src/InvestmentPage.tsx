import './InvestmentPage.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Activity, AlertTriangle, BarChart3, BookOpen, ChevronRight, ExternalLink, FileText, LineChart, LoaderCircle, MessageSquareText, Plus, Radar, RefreshCw, ShieldCheck, SlidersHorizontal, Sparkles, Trash2, TrendingUp, Wallet, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { analyzeInvestmentMarketArea } from '../../shared/investment-market-analysis.mjs';
import { api } from './data';
import type { Settings } from './types';
import { investmentDemoDashboard, investmentDemoHoldings, isInvestmentDemo, isInvestmentMobileDemo } from './investment-demo';
import { InvestmentDphSearch, useInvestmentDphResearch } from './InvestmentDphSearch';
import type { InvestmentResearchFinding } from './InvestmentDphSearch';
import { useOptionalMobilePanels } from './MobilePanels';
import { PageSectionPanel } from './PageSectionPanel';

type RiskProfile = 'conservative' | 'balanced' | 'growth';
type AssetType =
  | 'domestic_equity'
  | 'international_equity'
  | 'fund'
  | 'gold'
  | 'fx'
  | 'bond'
  | 'cash'
  | 'cash_management'
  | 'other';
type HistorySeries = {
  period: string;
  unit?: string;
  granularity?: string;
  points: number[];
  labels?: string[];
  change_percent?: number | null;
};
type ResearchMetric = {
  label: string;
  value: string;
  detail?: string;
  tone?: 'positive' | 'negative' | 'neutral';
};
type AssetResearch = {
  name?: string | null;
  as_of?: string | null;
  sources?: string[];
  missing?: string[];
  history?: HistorySeries[];
  valuation?: {
    status?: string | null;
    percentile?: number | null;
    metrics?: ResearchMetric[];
    note?: string | null;
  } | null;
  risk?: {
    level?: string | null;
    volatility_1y?: number | null;
    max_drawdown_3y?: number | null;
    sharpe_1y?: number | null;
    beta?: number | null;
    liquidity?: string | null;
    metrics?: ResearchMetric[];
    note?: string | null;
  } | null;
  dividends?: {
    yield_1y?: number | null;
    frequency?: string | null;
    last_amount?: number | null;
    last_date?: string | null;
    next_date?: string | null;
    trailing_3y?: number | null;
    metrics?: ResearchMetric[];
    note?: string | null;
  } | null;
};
type Holding = {
  id: string;
  asset_type: AssetType;
  symbol: string;
  name: string;
  quantity: number;
  cost_basis: number | null;
  current_price: number | null;
  previous_close?: number | null;
  day_gain?: number | null;
  day_gain_percent?: number | null;
  currency: string;
  price_as_of: string | null;
  source: string;
  value: number | null;
  research?: AssetResearch;
};
type ParsedTransaction = {
  name: string;
  symbol: string;
  type: string;
  amount: number | null;
  quantity: number | null;
  confidence: string;
  needs_clarification?: boolean;
  suggestions?: { name: string; symbol: string; asset_type: AssetType; similarity: number }[];
};
type Ranking = {
  code?: string;
  name?: string;
  score?: number | null;
  confidence?: number | null;
  metrics?: Record<string, unknown>;
  band?: string;
  flags?: string[];
  research?: AssetResearch;
};
type RankingKind = 'fund' | 'stock';
type AssetSelection =
  | { kind: 'holding'; item: Holding }
  | { kind: RankingKind; item: Ranking };
type Market = {
  as_of?: string | null;
  regime?: string;
  score?: number | null;
  confidence?: number | null;
  missing?: string[];
  observations?: { benchmark_count?: number };
};
type MarketArea = {
  id: string;
  title: string;
  market: Market;
  quote?: { value?: number | null; unit?: string; change_1d?: number | null; as_of?: string | null } | null;
  source?: string | null;
  status?: string;
  analysis?: ReturnType<typeof analyzeInvestmentMarketArea>;
};
type Dashboard = {
  generated_at: string;
  source: string;
  data_sources: { name: string; url: string; scope: string }[];
  data_missing: string[];
  risk_profile: RiskProfile;
  funds: { count: number; rankings: Ranking[] };
  market: Market;
  market_areas?: MarketArea[];
  stocks: { count: number; rankings: Ranking[] };
  international: { market: Market; indices: Record<string, unknown>[]; stocks: { count: number; rankings: Ranking[] } };
  portfolio: { summary?: Record<string, unknown>; holdings?: Holding[]; data_as_of?: string | null };
  daily_actions?: { actions?: { title?: string; reason?: string; operation?: string; detail?: string }[] };
};

const assetTypeLabels: Record<AssetType, string> = {
  domestic_equity: '国内股票',
  international_equity: '国际股票',
  fund: '基金',
  gold: '黄金',
  fx: '货币',
  bond: '债券与固收',
  cash: '现金',
  cash_management: '货币基金',
  other: '其他',
};

const views = [
  ['portfolio', '资产总览'],
  ['funds', '基金筛选'],
  ['market', '市场态势'],
  ['stocks', '长期股票'],
] as const;
type InvestmentView = (typeof views)[number][0];

// 投资研究的栏目。手机上从右侧栏目面板切换，不再在页面顶部占一行。
const INVESTMENT_SECTIONS: ReadonlyArray<{
  id: InvestmentView;
  label: string;
  description: string;
  icon: LucideIcon;
}> = [
  { id: 'portfolio', label: '资产总览', description: '总资产、配置与持仓', icon: Wallet },
  { id: 'funds', label: '基金筛选', description: '候选基金与快速估值', icon: SlidersHorizontal },
  { id: 'market', label: '市场态势', description: '指数、行业与资金', icon: Activity },
  { id: 'stocks', label: '长期股票', description: '候选股票与长期研究', icon: TrendingUp },
];

function selectedDemoAsset(link: string | null): Extract<AssetSelection, { kind: RankingKind }> | null {
  const [kind, code] = link?.split(':') ?? [];
  if (kind !== 'fund' && kind !== 'stock') return null;
  const candidates = kind === 'fund' ? investmentDemoDashboard.funds.rankings : investmentDemoDashboard.stocks.rankings;
  const item = candidates.find((candidate) => candidate.code === code);
  return item ? { kind, item } : null;
}

const regimeLabel: Record<string, string> = {
  risk_on: '风险偏好',
  neutral: '中性',
  mixed: '分化',
  risk_off: '风险收缩',
  insufficient_data: '数据不足',
};

function percent(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(2)}%` : '—';
}

function signedPercent(value: number | null) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? `+${percent(value)}` : percent(value);
}

function score(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(1) : '—';
}

const periodLabels: Record<string, string> = { '1M': '近1月', '3M': '近3月', '1Y': '近1年', '3Y': '近3年' };
const missingAfterReadError = ['每日走势', '估值及口径', '分红公告'];
const noMissingFields: string[] = [];
const updatedTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hour12: false,
});
const findingLabels: Record<InvestmentResearchFinding['field'], string> = {
  history: '日线资料', valuation: '估值资料', risk: '风险资料', dividends: '分红资料', profile: '基本资料',
  evaluation: 'Agent 评价', watch: '观察建议',
};

function metric(metrics: Record<string, unknown> | undefined, key: string) {
  return metrics && typeof metrics[key] === 'number' ? metrics[key] : null;
}

function money(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : '—';
}

/** 净值与成本价保留四位小数；金额仍用 money()。 */
function nav(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(4) : '—';
}

function holdingGain(holding: Holding) {
  if (holding.current_price === null || holding.cost_basis === null) return null;
  return Number(((holding.current_price - holding.cost_basis) * holding.quantity).toFixed(2));
}

function holdingGainPercent(holding: Holding) {
  if (holding.current_price === null || holding.cost_basis === null || holding.cost_basis <= 0) return null;
  return ((holding.current_price / holding.cost_basis - 1) * 100).toFixed(2);
}

function holdingDayGain(holding: Holding) {
  if (holding.previous_close === 0) return null;
  if (typeof holding.day_gain === 'number' && Number.isFinite(holding.day_gain)) return holding.day_gain;
  if (holding.current_price === null || typeof holding.previous_close !== 'number') return null;
  return Number(((holding.current_price - holding.previous_close) * holding.quantity).toFixed(2));
}

function holdingDayGainPercent(holding: Holding) {
  if (holding.previous_close === 0) return null;
  if (typeof holding.day_gain_percent === 'number' && Number.isFinite(holding.day_gain_percent)) return holding.day_gain_percent;
  if (holding.current_price === null || typeof holding.previous_close !== 'number' || holding.previous_close <= 0) return null;
  return Number(((holding.current_price / holding.previous_close - 1) * 100).toFixed(2));
}

function observedDayGain(holdings: Holding[]) {
  const known = holdings.map(holdingDayGain).filter((value): value is number => value !== null);
  return {
    value: known.length ? known.reduce((sum, value) => sum + value, 0) : null,
    label: known.length && known.length < holdings.length ? `已覆盖 ${known.length}/${holdings.length} 项` : '较上一交易日',
  };
}

function signedMoney(value: number | null) {
  return value === null ? '—' : `${value > 0 ? '+' : ''}${money(value)}`;
}

function gainTone(value: number | null) {
  return value ? (value > 0 ? 'investment-gain-positive' : 'investment-gain-negative') : undefined;
}

function holdingStatus(holding: Holding): { label: string; tone: 'success' | 'warning' } {
  if (holding.current_price === null || holding.value === null) return { label: '待补价格', tone: 'warning' };
  if (!holding.price_as_of) return { label: '待刷新', tone: 'warning' };
  return { label: '正常', tone: 'success' };
}

function shareOf(value: number | null, total: number) {
  return total > 0 && value !== null ? (value / total) * 100 : 0;
}

function shareStyle(share: number): CSSProperties {
  return { '--progress': Math.min(1, share / 100) } as CSSProperties;
}

function openOnActivate(event: React.KeyboardEvent, open: () => void) {
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
}

function assetResearchUrl(kind: AssetSelection['kind'], name: string, symbol: string, assetType?: AssetType) {
  const code = symbol.trim();
  if ((kind === 'fund' || assetType === 'fund') && /^\d{6}$/.test(code)) return `https://fund.eastmoney.com/${code}.html`;
  if (/^\d{6}$/.test(code)) {
    const market = /^(5|6)/.test(code) ? 'sh' : /^(0|3)/.test(code) ? 'sz' : /^(4|8)/.test(code) ? 'bj' : '';
    if (market) return `https://quote.eastmoney.com/${market}${code}.html`;
  }
  const query = code || name.trim();
  return query ? `https://so.eastmoney.com/web/s?keyword=${encodeURIComponent(query)}` : null;
}

function dateLabel(value: unknown) {
  if (typeof value !== 'string' || !value) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('zh-CN');
}

function DetailMetricGrid({ metrics }: { metrics: ResearchMetric[] }) {
  if (!metrics.length) return <div className="investment-detail-empty">暂无可用数据，连接数据源后显示。</div>;
  return <div className="investment-research-metrics">{metrics.map((item) => <div key={`${item.label}-${item.value}`}><small>{item.label}</small><strong className={item.tone ? `investment-metric-${item.tone}` : undefined}>{item.value}</strong>{item.detail && <span>{item.detail}</span>}</div>)}</div>;
}

function sourceLink(value: string) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* The backend validates sources before they are stored. */ }
  return null;
}

function ResearchFindings({ entries, demo, showLabel = true }: { entries: InvestmentResearchFinding[]; demo: boolean; showLabel?: boolean }) {
  return <ul className="investment-research-findings" aria-label="DPH 补充资料">{entries.map((item) => {
    const url = sourceLink(item.sourceUrl);
    const updated = new Date(item.updatedAt);
    return <li key={JSON.stringify([item.field, item.label, item.sourceUrl, item.value])}>
      {(showLabel || item.stale) && <div className="investment-finding-heading">
        {showLabel && <strong>{item.label || findingLabels[item.field]}</strong>}
        {item.stale ? <span>待刷新</span> : showLabel && <span>{demo ? '演示补充' : 'DPH 补充'}</span>}
      </div>}
      <p>{item.value}</p>
      {url ? <a href={url} target="_blank" rel="noopener noreferrer">{item.sourceTitle} <ExternalLink size={12} aria-hidden="true" /></a> : <span>{item.sourceTitle}</span>}
      <div className="investment-finding-dates">
        <span>资料日期 {item.asOf ? <time dateTime={item.asOf}>{dateLabel(item.asOf)}</time> : '未披露'}</span>
        {Number.isFinite(updated.getTime()) && <span>更新于 <time dateTime={item.updatedAt}>{updatedTime.format(updated)}</time></span>}
      </div>
    </li>;
  })}</ul>;
}

function ResearchBrief({ title, icon: Icon, entries, pending, empty, demo, wide = false }: {
  title: string;
  icon: LucideIcon;
  entries: InvestmentResearchFinding[];
  pending: boolean;
  empty: string;
  demo: boolean;
  wide?: boolean;
}) {
  return <section className={`investment-detail-window investment-research-brief${wide ? ' investment-detail-window-wide' : ''}`} aria-label={title}>
    <h3><Icon size={17} aria-hidden="true" />{title}</h3>
    {entries.length > 0
      ? <ResearchFindings entries={entries} demo={demo} showLabel={entries.length > 1} />
      : <p className="investment-detail-note">{pending ? '正在查证公开资料…' : empty}</p>}
  </section>;
}

function TrendChart({ name, series }: { name: string; series: HistorySeries | null }) {
  const [cursor, setCursor] = useState<number | null>(null);
  if (!series || series.points.length < 2) return <div className="investment-detail-empty">暂无历史走势，刷新数据源后显示。</div>;
  const points = series.points.filter((point) => Number.isFinite(point));
  if (points.length < 2) return <div className="investment-detail-empty">暂无历史走势，刷新数据源后显示。</div>;
  const width = 560;
  const height = 190;
  const padding = 18;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || Math.max(Math.abs(max) * 0.02, 1);
  const low = min - span * 0.14;
  const high = max + span * 0.14;
  const coordinates = points.map((point, index) => ({
    x: padding + ((width - padding * 2) * index) / Math.max(points.length - 1, 1),
    y: height - padding - ((point - low) / (high - low)) * (height - padding * 2),
  }));
  const linePath = coordinates.map((point, index) => `${index ? 'L' : 'M'} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(' ');
  const first = coordinates[0];
  const last = coordinates.at(-1) as (typeof coordinates)[number];
  const areaPath = `${linePath} L ${last.x.toFixed(2)} ${(height - padding).toFixed(2)} L ${first.x.toFixed(2)} ${(height - padding).toFixed(2)} Z`;
  const labels = series.labels || [];
  const hasDailyDates = labels.length === points.length;
  const activePoint = cursor === null ? last : coordinates[cursor] ?? last;
  const value = points[cursor ?? points.length - 1];
  const change = series.change_percent;
  return (
    <div className="investment-trend-wrap">
      <div className="investment-trend-meta"><span>{series.unit || '指数化走势'} · {series.granularity === 'day' ? '每日' : series.period}</span><strong className={gainTone(typeof change === 'number' ? change : null)}>{typeof change === 'number' ? `${change >= 0 ? '+' : ''}${change.toFixed(2)}%` : '区间涨跌 —'}</strong></div>
      <svg className="investment-trend-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${name} ${series.period}历史走势`} preserveAspectRatio="none"
        onPointerMove={(event) => {
          if (!hasDailyDates) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          const x = (event.clientX - bounds.left) / bounds.width * width;
          setCursor(Math.max(0, Math.min(points.length - 1, Math.round((x - padding) / (width - 2 * padding) * (points.length - 1)))));
        }}
        onPointerLeave={() => setCursor(null)}
      >
        <line className="investment-trend-gridline" x1={padding} x2={width - padding} y1={height * 0.25} y2={height * 0.25} />
        <line className="investment-trend-gridline" x1={padding} x2={width - padding} y1={height * 0.5} y2={height * 0.5} />
        <line className="investment-trend-gridline" x1={padding} x2={width - padding} y1={height * 0.75} y2={height * 0.75} />
        <path className="investment-trend-area" d={areaPath} />
        <path className="investment-trend-line" d={linePath} />
        {cursor !== null && <line className="investment-trend-gridline" x1={activePoint.x} x2={activePoint.x} y1={padding} y2={height - padding} />}
        <circle className="investment-trend-point" cx={activePoint.x} cy={activePoint.y} r="4" />
      </svg>
      <div className="investment-trend-axis"><span>{labels[0] || series.period}</span><span>{labels[Math.floor(labels.length / 2)] || ''}</span><span>{labels.at(-1) || '最新'}</span></div>
      {hasDailyDates && <p className="investment-trend-reading">{labels[cursor ?? points.length - 1]} · {series.unit} {value.toLocaleString('zh-CN', { maximumFractionDigits: 4 })}</p>}
    </div>
  );
}

const allocationColors: Record<AssetType, string> = {
  domestic_equity: '#5b7cfa',
  international_equity: '#8e7dff',
  fund: '#35a88b',
  gold: '#d9a441',
  fx: '#d1779c',
  bond: '#6b9acb',
  cash: '#9b9b9b',
  cash_management: '#53b6c7',
  other: '#b58c6a',
};

function PortfolioOverview({
  summary,
  holdings,
  dataAsOf,
  onCategorySelect,
}: {
  summary?: Record<string, unknown>;
  holdings: Holding[];
  dataAsOf?: string | null;
  onCategorySelect: (assetType: AssetType) => void;
}) {
  const total = summary?.total_capital;
  const cash = summary?.cash_balance;
  const risk = summary?.risk_assets;
  const buckets = (summary?.buckets || {}) as Record<string, number>;
  const categories = Object.entries(assetTypeLabels)
    .map(([type, label]) => ({ type: type as AssetType, label, value: buckets[type] || 0 }))
    .filter((item) => item.value > 0);
  const dayGain = observedDayGain(holdings);
  const allocationTotal = categories.reduce((total, item) => total + item.value, 0);
  const donutRadius = 58;
  const donutCircumference = 2 * Math.PI * donutRadius;
  let donutOffset = 0;
  const donutSegments = categories.map((item) => {
    const length = allocationTotal ? (item.value / allocationTotal) * donutCircumference : 0;
    const segment = { ...item, length, offset: donutOffset };
    donutOffset += length;
    return segment;
  });
  return (
    <section className="investment-overview" aria-label="资产总览">
      <div className="investment-overview-hero">
        <div>
          <span className="investment-eyebrow">我的资产</span>
          <strong>{money(total)} <small>元</small></strong>
          <p>持仓 {holdings.length} 项 · 数据更新于 {dataAsOf ? new Date(dataAsOf).toLocaleString('zh-CN') : '待补充'}</p>
        </div>
        <div className="investment-overview-hero-stats">
          <div><small>现金及固收</small><b>{money(cash)}</b></div>
          <div><small>风险资产</small><b>{money(risk)}</b></div>
          <div><small>{dayGain.label}</small><b className={gainTone(dayGain.value)}>{signedMoney(dayGain.value)}{dayGain.value !== null ? ' 元' : ''}</b></div>
        </div>
      </div>
      <div className="investment-allocation">
        <div className="investment-donut" role="img" aria-label="持仓比例环形图">
          <svg className="investment-donut-svg" viewBox="0 0 160 160" aria-hidden="true">
            <circle className="investment-donut-track" cx="80" cy="80" r={donutRadius} />
            {donutSegments.map((segment) => <circle className="investment-donut-segment" key={segment.type} cx="80" cy="80" r={donutRadius} stroke={allocationColors[segment.type]} strokeDasharray={`${Math.max(0, segment.length - 2)} ${donutCircumference}`} strokeDashoffset={-segment.offset} />)}
          </svg>
          <div className="investment-donut-center"><strong>{money(total)}</strong><span>总资产</span></div>
        </div>
        <div className="investment-allocation-legend">
          {categories.length ? categories.map((item) => (
            <button type="button" key={item.type} className="investment-allocation-item" onClick={() => onCategorySelect(item.type)}>
              <span><i style={{ background: allocationColors[item.type] }} />{item.label}</span><div className="investment-allocation-values"><strong>{money(item.value)} 元</strong><small>{allocationTotal ? ((item.value / allocationTotal) * 100).toFixed(1) : '0.0'}%</small></div><ChevronRight size={14} />
            </button>
          )) : <div className="investment-overview-empty">添加持仓后，这里会显示资产分类和收益分布。</div>}
        </div>
      </div>
    </section>
  );
}

function CategoryDetail({ assetType, holdings, onClose, onSelectHolding }: { assetType: AssetType; holdings: Holding[]; onClose: () => void; onSelectHolding: (holding: Holding) => void }) {
  const matching = holdings.filter((holding) => holding.asset_type === assetType);
  const total = matching.reduce((sum, holding) => sum + (holding.value || 0), 0);
  const dayGain = observedDayGain(matching);
  return (
    <section className="investment-card investment-category-detail" aria-label={`${assetTypeLabels[assetType]}详情`}>
      <div className="investment-card-heading">
        <div><span className="investment-eyebrow">分类详情</span><h2>{assetTypeLabels[assetType]}</h2></div>
        <button className="icon-button" type="button" aria-label="关闭分类详情" onClick={onClose}><X size={17} /></button>
      </div>
      <div className="investment-category-summary"><span>合计市值 <b>{money(total)} 元</b></span><span className={gainTone(dayGain.value)}>{dayGain.label} <b>{signedMoney(dayGain.value)}{dayGain.value !== null ? ' 元' : ''}</b></span></div>
      <div className="investment-holding-list">
        {matching.map((holding) => {
          const gain = holdingDayGain(holding);
          const ratio = holdingDayGainPercent(holding);
          return <button className="investment-holding-row investment-holding-row-button" type="button" key={holding.id} onClick={() => onSelectHolding(holding)}><div className="investment-holding-main"><strong>{holding.name}</strong><small>{holding.symbol || '无代码'} · 份额 {holding.quantity}</small><small>成本 {money(holding.cost_basis)} · 现价 {money(holding.current_price)} · 来源 {holding.source}</small></div><div className="investment-holding-value"><strong>{money(holding.value)} {holding.currency}</strong><small className={gainTone(gain)}>较上一交易日 {signedMoney(gain)}{ratio === null ? '' : ` (${signedPercent(ratio)})`}</small></div><ChevronRight size={16} aria-hidden="true" /></button>;
        })}
      </div>
    </section>
  );
}

function AssetDetailPanel({ selection, holdings, settings, demo, onOpenResearch, onClose }: {
  selection: AssetSelection;
  holdings: Holding[];
  settings: Settings;
  demo: boolean;
  onOpenResearch?: (id: string) => void;
  onClose: () => void;
}) {
  const isHolding = selection.kind === 'holding';
  const selectedHolding = isHolding ? selection.item : null;
  const holding = selectedHolding ? holdings.find((item) => item.id === selectedHolding.id) ?? selectedHolding : null;
  const ranking = isHolding ? null : selection.item;
  const selectionName = holding?.name || ranking?.name || ranking?.code || '未命名标的';
  const symbol = holding?.symbol || ranking?.code || '';
  const assetType = holding?.asset_type || (selection.kind === 'fund' ? 'fund' : 'domestic_equity');
  const researchKind = assetType === 'fund' || assetType === 'cash_management' ? 'fund' : 'stock';
  const marketCode = researchKind === 'fund' ? /^\d{6}$/ : /^(?:\d{6}(?:\.(?:sh|sz))?|(?:sh|sz)\d{6}|hk\d{5}|us[A-Z][A-Z.]{0,9})$/i;
  const canResearch = marketCode.test(symbol) && ['fund', 'cash_management', 'domestic_equity', 'international_equity', 'gold', 'bond'].includes(assetType);
  const [live, setLive] = useState<AssetResearch | null>(null);
  const [lookupError, setLookupError] = useState('');
  const [leaving, setLeaving] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  // 打开详情时焦点所在的持仓行或卡片；关闭后把焦点还给它。
  const opener = useRef<HTMLElement | null>(null);
  const requestClose = () => {
    if (leaving) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { onClose(); return; }
    setLeaving(true);
    closeTimer.current = window.setTimeout(onClose, 150);
  };
  useEffect(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
  }, []);
  useEffect(
    () => () => {
      window.clearTimeout(closeTimer.current);
      opener.current?.focus();
    },
    [],
  );
  useEffect(() => {
    if (demo || !canResearch) return;
    const stop = new AbortController();
    const path = '/investment/asset-research?' + new URLSearchParams({ kind: researchKind, code: symbol });
    api<AssetResearch>(settings, path, undefined, 'GET', false, { signal: stop.signal, fresh: true })
      .then((value) => { if (!stop.signal.aborted) setLive(value); })
      .catch((error) => { if (!stop.signal.aborted) setLookupError((error as Error).message); });
    return () => stop.abort();
  }, [canResearch, demo, researchKind, settings, symbol]);
  const research = live ?? holding?.research ?? ranking?.research ?? {};
  const name = holding?.name || research.name || selectionName;
  const waitingForResearch = canResearch && !demo && !live && !lookupError;
  const missingFields = research.missing ?? (lookupError ? missingAfterReadError : noMissingFields);
  const dph = useInvestmentDphResearch({
    settings, demo, kind: researchKind, code: symbol, enabled: canResearch,
    allowAutomatic: !waitingForResearch && !lookupError, fields: missingFields,
  });
  const historyFindings = dph.record.findings.filter((item) => item.field === 'history');
  const valuationFindings = dph.record.findings.filter((item) => item.field === 'valuation');
  const riskFindings = dph.record.findings.filter((item) => item.field === 'risk');
  const dividendFindings = dph.record.findings.filter((item) => item.field === 'dividends');
  const profileFindings = dph.record.findings.filter((item) => item.field === 'profile');
  const evaluationFindings = dph.record.findings.filter((item) => item.field === 'evaluation');
  const watchFindings = dph.record.findings.filter((item) => item.field === 'watch');
  const waitingForDph = !dph.ready || dph.pending || dph.submitting;
  const history = research.history || [];
  const defaultHistoryPeriod = history.find((item) => item.period === '1Y')?.period || history[0]?.period || '1Y';
  const [historyPeriod, setHistoryPeriod] = useState(defaultHistoryPeriod);
  useEffect(() => { setHistoryPeriod(defaultHistoryPeriod); }, [defaultHistoryPeriod, name, symbol]);
  const historySeries = history.find((item) => item.period === historyPeriod) || history[0] || null;
  const valuation = research.valuation;
  const valuationMetrics = [...(valuation?.metrics || [])];
  const hasValuationPercentile = valuationMetrics.some((item) => item.label.includes('分位'));
  if (typeof valuation?.percentile === 'number' && !hasValuationPercentile) valuationMetrics.unshift({ label: '估值分位', value: `${valuation.percentile.toFixed(0)}%`, detail: '历史区间' });
  const risk = research.risk;
  const riskMetrics: ResearchMetric[] = [];
  if (typeof risk?.volatility_1y === 'number') riskMetrics.push({ label: '近 1 年波动', value: percent(risk.volatility_1y) });
  const maxDrawdown = typeof risk?.max_drawdown_3y === 'number' ? risk.max_drawdown_3y : metric(ranking?.metrics, 'max_drawdown_3y');
  if (typeof maxDrawdown === 'number') riskMetrics.push({ label: '近 3 年最大回撤', value: percent(maxDrawdown), tone: 'negative' });
  if (typeof risk?.sharpe_1y === 'number') riskMetrics.push({ label: '近 1 年夏普', value: risk.sharpe_1y.toFixed(2) });
  if (typeof risk?.beta === 'number') riskMetrics.push({ label: 'Beta', value: risk.beta.toFixed(2) });
  if (risk?.liquidity) riskMetrics.push({ label: '流动性', value: risk.liquidity });
  riskMetrics.push(...(risk?.metrics || []));
  const dividends = research.dividends;
  const dividendMetrics: ResearchMetric[] = [];
  if (typeof dividends?.yield_1y === 'number') dividendMetrics.push({ label: '近 1 年分红率', value: percent(dividends.yield_1y), tone: dividends.yield_1y > 0 ? 'positive' : 'neutral' });
  if (dividends?.frequency) dividendMetrics.push({ label: '分配频率', value: dividends.frequency });
  if (typeof dividends?.last_amount === 'number') dividendMetrics.push({ label: '最近每份分配', value: money(dividends.last_amount) });
  if (dividends?.last_date) dividendMetrics.push({ label: '最近分配日期', value: dateLabel(dividends.last_date) });
  if (dividends?.next_date) dividendMetrics.push({ label: '下次观察日', value: dateLabel(dividends.next_date) });
  if (typeof dividends?.trailing_3y === 'number') dividendMetrics.push({ label: '近 3 年累计分配', value: money(dividends.trailing_3y) });
  dividendMetrics.push(...(dividends?.metrics || []));
  const value = holding?.value ?? null;
  const dayGain = holding ? holdingDayGain(holding) : null;
  const dayGainPercent = holding ? holdingDayGainPercent(holding) : null;
  const totalGain = holding ? holdingGain(holding) : null;
  const totalGainPercent = holding ? holdingGainPercent(holding) : null;
  const total = holdings.reduce((sum, item) => sum + (item.value || 0), 0);
  const source = research.sources?.join(' · ') || (demo ? '演示快照' : holding?.source || '待查证');
  const asOf = research.as_of || holding?.price_as_of || null;
  const url = assetResearchUrl(selection.kind, name, symbol, holding?.asset_type);
  const details: { label: string; content: string; tone?: string }[] = holding
    ? [
        { label: '市值', content: value === null ? '待补价格' : `${money(value)} ${holding.currency}` },
        { label: '较上一交易日', content: dayGain === null ? '待补充' : `${signedMoney(dayGain)}${dayGainPercent === null ? '' : ` (${signedPercent(dayGainPercent)})`}`, tone: gainTone(dayGain) },
        { label: '累计盈亏', content: totalGain === null ? '待补充' : `${totalGain >= 0 ? '+' : ''}${money(totalGain)} (${totalGainPercent ?? '—'}%)`, tone: gainTone(totalGain) },
        { label: '组合占比', content: total > 0 && value !== null ? `${((value / total) * 100).toFixed(1)}%` : '—' },
        { label: '数量', content: String(holding.quantity) },
        { label: '成本价 / 现价', content: `${nav(holding.cost_basis)} / ${nav(holding.current_price)}` },
      ]
    : ranking?.band === '行情观察' ? [
        { label: '现价', content: money(metric(ranking.metrics, 'price')) },
        { label: '相对前收盘', content: signedPercent(metric(ranking.metrics, 'change_1d')), tone: gainTone(metric(ranking.metrics, 'change_1d')) },
        { label: '行情日期', content: String(ranking.metrics?.data_as_of || '—') },
      ] : [
        { label: '研究评分', content: score(ranking?.score) },
        { label: '近 3 年年化', content: signedPercent(metric(ranking?.metrics, 'annualized_return_3y')), tone: gainTone(metric(ranking?.metrics, 'annualized_return_3y')) },
        { label: '近 3 年最大回撤', content: signedPercent(metric(ranking?.metrics, 'max_drawdown_3y')), tone: gainTone(metric(ranking?.metrics, 'max_drawdown_3y')) },
        { label: '研究区间', content: ranking?.band || '—' },
        { label: '置信度', content: percent(ranking?.confidence) },
        { label: '标的类型', content: assetTypeLabels[assetType] || '股票' },
      ];
  return (
    <div className={`investment-detail-root${leaving ? ' is-leaving' : ''}`} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); requestClose(); } }}>
      <div className="investment-detail-backdrop" aria-hidden="true" onClick={requestClose} />
      <aside ref={panel} tabIndex={-1} className="investment-detail-drawer" role="dialog" aria-modal="true" aria-label={`${name}详情`}>
    <section className="investment-card investment-asset-detail" aria-busy={waitingForResearch}>
      <div className="investment-card-heading">
        <div><span className="investment-eyebrow">{isHolding ? '持仓详情' : '研究详情'}</span><h2>{name}</h2><p className="investment-detail-symbol">{assetTypeLabels[assetType] || '股票'} · {symbol || '无代码'}</p></div>
        <button className="icon-button" type="button" aria-label="关闭资产详情" onClick={requestClose}><X size={17} /></button>
      </div>
      <div className="investment-detail-grid">{details.map((item) => <div key={item.label}><small>{item.label}</small><strong className={item.tone}>{item.content}</strong></div>)}</div>
      {canResearch && !waitingForResearch && <InvestmentDphSearch control={dph} demo={demo} onOpen={onOpenResearch} />}
      {waitingForResearch ? <div className="investment-loading" role="status"><LoaderCircle className="spin" />正在读取标的日线和公开资料…</div> : <div className="investment-research-windows">
        {canResearch && <>
          <ResearchBrief title="标的背景" icon={FileText} entries={profileFindings} pending={waitingForDph} demo={demo} wide
            empty={researchKind === 'fund' ? '查证后显示基金策略、主要投向和管理资料。' : '查证后显示公司主营业务、收入来源和行业背景。'} />
          <ResearchBrief title="Agent 评价" icon={Sparkles} entries={evaluationFindings} pending={waitingForDph} demo={demo}
            empty="暂无带来源的评价。查证后会说明主要优势、风险和判断依据。" />
          <ResearchBrief title="观察建议" icon={Radar} entries={watchFindings} pending={waitingForDph} demo={demo}
            empty="暂无带来源的观察建议。查证后会列出值得跟踪的指标和披露事件。" />
        </>}
        <section className="investment-detail-window investment-detail-window-wide" aria-label="历史走势">
          <div className="investment-detail-window-heading"><div><span className="investment-eyebrow">历史走势</span><h3>{historySeries ? `${periodLabels[historySeries.period] ?? historySeries.period}走势` : '历史走势'}</h3></div>{history.length > 0 && <div className="investment-period-tabs" role="tablist" aria-label="历史走势区间">{history.map((item) => <button type="button" role="tab" aria-selected={item.period === historySeries?.period} className={item.period === historySeries?.period ? 'active' : ''} key={item.period} onClick={() => setHistoryPeriod(item.period)}>{periodLabels[item.period] ?? item.period}</button>)}</div>}</div>
          <TrendChart key={historySeries?.period ?? 'empty'} name={name} series={historySeries} />
          {historyFindings.length > 0 && <ResearchFindings entries={historyFindings} demo={demo} />}
        </section>
        <section className="investment-detail-window" aria-label="估值信息">
          <div className="investment-detail-window-heading"><div><span className="investment-eyebrow">估值</span><h3>估值水平</h3></div><span className="investment-detail-status">{valuation?.status || (valuationFindings.length ? '资料已补充' : '待同步')}</span></div>
          {(valuationMetrics.length > 0 || !valuationFindings.length) && <DetailMetricGrid metrics={valuationMetrics} />}
          {valuation?.note && <p className="investment-detail-note">{valuation.note}</p>}
          {valuationFindings.length > 0 && <ResearchFindings entries={valuationFindings} demo={demo} />}
        </section>
        <section className="investment-detail-window" aria-label="风险信息">
          <div className="investment-detail-window-heading"><div><span className="investment-eyebrow">风险</span><h3>风险画像</h3></div><span className="investment-detail-status">{risk?.level || (riskMetrics.length ? '日线计算' : riskFindings.length ? '资料已补充' : '待同步')}</span></div>
          {(riskMetrics.length > 0 || !riskFindings.length) && <DetailMetricGrid metrics={riskMetrics} />}
          {risk?.note && <p className="investment-detail-note">{risk.note}</p>}
          {riskFindings.length > 0 && <ResearchFindings entries={riskFindings} demo={demo} />}
        </section>
        <section className="investment-detail-window" aria-label="分红信息">
          <div className="investment-detail-window-heading"><div><span className="investment-eyebrow">分红</span><h3>分红与收益分配</h3></div><span className="investment-detail-status">{dividends?.frequency || (dividendMetrics.length ? '已披露' : dividendFindings.length ? '资料已补充' : '待查证')}</span></div>
          {(dividendMetrics.length > 0 || !dividendFindings.length) && <DetailMetricGrid metrics={dividendMetrics} />}
          {dividends?.note && <p className="investment-detail-note">{dividends.note}</p>}
          {dividendFindings.length > 0 && <ResearchFindings entries={dividendFindings} demo={demo} />}
        </section>
      </div>}
      {lookupError && <p className="investment-muted" role="status">公开资料读取失败。{lookupError}</p>}
      <div className="investment-detail-footer"><span>{source}{asOf ? ` · ${dateLabel(asOf)}` : ''}</span>{url && <a className="secondary investment-detail-link" href={url} target="_blank" rel="noreferrer"><ExternalLink size={14} />查看公开资料</a>}</div>
      <p className="investment-muted">走势、估值、风险和分红信息用于研究参考，公开网页用于补充资料，净值和成交状态以对应官方披露或交易所数据为准。</p>
    </section>
      </aside>
    </div>
  );
}

function TransactionAssistant({ settings, onChanged, demo = false }: { settings: Settings; onChanged: () => void; demo?: boolean }) {
  const [text, setText] = useState('');
  const [otherText, setOtherText] = useState('');
  const [draft, setDraft] = useState<{ id: string; parsed: ParsedTransaction; rawText: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function previewText(value: string) {
    setBusy(true); setError('');
    try {
      const result = await api<{ transaction: { id: string }; parsed: ParsedTransaction }>(settings, '/investment/transactions/preview', { text: value });
      setText(value);
      setDraft({ id: result.transaction.id, parsed: result.parsed, rawText: value });
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function preview(event: React.FormEvent) {
    event.preventDefault();
    await previewText(text);
  }
  async function chooseSuggestion(candidate: NonNullable<ParsedTransaction['suggestions']>[number]) {
    if (!draft) return;
    await previewText(`${draft.rawText}，标的为${candidate.name}（${candidate.symbol}）`);
  }
  async function useOther(event: React.FormEvent) {
    event.preventDefault();
    if (!draft || !otherText.trim()) return;
    await previewText(`${draft.rawText}，标的为${otherText.trim()}`);
    setOtherText('');
  }
  async function commit() {
    if (!draft) return;
    setBusy(true); setError('');
    try { await api(settings, `/investment/transactions/${draft.id}/commit`, {}, 'POST'); setText(''); setDraft(null); onChanged(); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  const demoText = '我买了 2 份黄金ETF，代码 518880，金额 1000 元';
  return (
    <section className="investment-card investment-transaction-assistant">
      <div className="investment-card-heading"><div><span className="investment-eyebrow">自然语言记账</span><h2>告诉 AI 你买了什么</h2></div><MessageSquareText size={20} /></div>
      <form onSubmit={preview} className="investment-transaction-form">
        <input value={demo ? demoText : text} onChange={(event) => setText(event.target.value)} placeholder="例如：我买了 1000 元招商中证白酒基金" required disabled={demo} />
        <button className="primary" disabled={busy || demo}><MessageSquareText size={15} />{demo ? '演示预览' : '解析'}</button>
      </form>
      {(draft || demo) && <div className="investment-transaction-preview"><div><strong>{demo ? '黄金ETF · 518880' : (draft?.parsed.name || '待补充名称')}</strong><small>{demo ? '买入/申购 · 1,000 元 · 2 份 · 演示草稿' : `${draft?.parsed.symbol || '未识别代码'} · ${draft?.parsed.type === 'sell' ? '卖出/赎回' : '买入/申购'} · ${draft?.parsed.amount ?? '—'} 元 · ${draft?.parsed.quantity ?? '待确认'} 份`}</small></div><button className="secondary" type="button" onClick={() => void commit()} disabled={busy || demo}>{demo ? '演示模式不写入' : '确认记账'}</button></div>}
      {!demo && draft?.parsed.needs_clarification && <div className="investment-transaction-choices"><p>标的名称不够明确，请选择最接近的候选：</p><div className="investment-choice-buttons">{(draft.parsed.suggestions || []).map((candidate) => <button type="button" className="secondary" key={candidate.symbol} onClick={() => void chooseSuggestion(candidate)} disabled={busy}><span>{candidate.name}</span><small>{candidate.symbol} · 相似度 {Math.round(candidate.similarity * 100)}%</small></button>)}</div><form className="investment-other-choice" onSubmit={useOther}><input value={otherText} onChange={(event) => setOtherText(event.target.value)} placeholder="其他答案：输入基金/股票名称或代码" /><button className="secondary" type="submit" disabled={busy || !otherText.trim()}>使用填写内容</button></form></div>}
      {error && <p className="error investment-error" role="alert">{error}</p>}
      <p className="investment-muted">{demo ? '演示数据不会写入真实账号，刷新页面即可恢复。' : '这里只更新持仓账本，真实买入和卖出需要单独确认。'}</p>
    </section>
  );
}

function MarketAreaCard({ area, overseasIndices }: { area: MarketArea; overseasIndices?: Dashboard['international']['indices'] }) {
  const status = area.status === 'quote_only' ? '仅参考报价' : regimeLabel[area.market.regime || ''] || '待数据';
  const analysis = area.analysis ?? analyzeInvestmentMarketArea(area);
  return (
    <article className="investment-card investment-market-area-card">
      <div className="investment-card-heading">
        <div><span className="investment-eyebrow">领域态势</span><h2>{area.title}</h2></div>
        <span className="investment-regime">{status}</span>
      </div>
      <div className="investment-stat-grid">
        <div><small>综合分数</small><strong>{score(area.market.score)}</strong></div>
        <div><small>置信度</small><strong>{percent(area.market.score == null ? null : area.market.confidence)}</strong></div>
        <div><small>领域报价</small><strong>{area.quote?.value == null ? '—' : area.quote.unit === 'USD/CNY' ? `${area.quote.value.toFixed(4)} USD/CNY` : `${money(area.quote.value)} ${area.quote.unit || ''}`}</strong></div>
        <div><small>数据日期</small><strong>{area.market.as_of || '—'}</strong></div>
      </div>
      <p className="investment-market-area-foot">{area.quote?.change_1d == null ? '暂无同口径前值' : <>较{area.id === 'fx' ? '前次报价' : '前收盘'} <b className={gainTone(area.quote.change_1d)}>{`${area.quote.change_1d >= 0 ? '+' : ''}${area.quote.change_1d.toFixed(2)}%`}</b></>} · {area.source || '等待数据源'}</p>
      <section className="investment-market-analysis" aria-label={`${area.title}分析`}>
        <h3><BarChart3 size={15} aria-hidden="true" />市场分析</h3>
        <p className="investment-market-analysis-summary">{analysis.summary}</p>
        <p className="investment-market-analysis-watch"><strong>观察重点</strong> {analysis.watch}</p>
      </section>
      <details className="investment-market-details">
        <summary>查看分析详情</summary>
        <div className="investment-market-details-body">
          <div>
            <h4>分析依据</h4>
            {analysis.evidence.length ? <ul>{analysis.evidence.map((item) => <li key={item}>{item}</li>)}</ul> :
              <p className="investment-muted">暂无可列出的分析依据。</p>}
          </div>
          <div>
            <h4>数据边界</h4>
            <p className="investment-muted">{analysis.limitation}</p>
          </div>
          {overseasIndices && <div>
            <h4>海外指数</h4>
            {overseasIndices.length ? <div className="investment-index-grid">
              {overseasIndices.map((item, index) => <div key={`${String(item.code || item.symbol || 'index')}-${index}`}>
                <strong>{String(item.name || item.code || '指数')}</strong>
                <span className={gainTone(typeof item.change_1d === 'number' ? item.change_1d : null)}>{typeof item.change_1d === 'number' && item.change_1d > 0 ? '+' : ''}{percent(item.change_1d)}</span>
                <small>{[item.region || item.currency, item.data_as_of].filter(Boolean).map(String).join(' · ')}</small>
              </div>)}
            </div> : <p className="investment-muted">当前数据源尚未返回海外指数。</p>}
          </div>}
        </div>
      </details>
    </article>
  );
}

function MarketOverview({ dashboard }: { dashboard: Dashboard }) {
  const areas = dashboard.market_areas?.length ? dashboard.market_areas : [
    { id: 'domestic_equity', title: '国内权益', market: dashboard.market },
    { id: 'international_equity', title: '海外权益', market: dashboard.international.market },
    { id: 'bond', title: '债券与固收', market: {} },
    { id: 'gold', title: '黄金与大宗', market: {} },
    { id: 'fx', title: '汇率与现金', market: {} },
  ];
  return <div className="investment-market-area-grid">{areas.map((area) => <MarketAreaCard key={area.id} area={area}
    overseasIndices={area.id === 'international_equity' ? dashboard.international.indices : undefined} />)}</div>;
}

function HoldingsPanel({
  settings,
  holdings,
  onChanged,
  onSelectHolding,
  demo = false,
}: {
  settings: Settings;
  holdings: Holding[];
  onChanged: () => void;
  onSelectHolding: (holding: Holding) => void;
  demo?: boolean;
}) {
  const [assetType, setAssetType] = useState<AssetType>('fund');
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('');
  const [quantity, setQuantity] = useState('');
  const [currentPrice, setCurrentPrice] = useState('');
  const [costBasis, setCostBasis] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const nameInput = useRef<HTMLInputElement>(null);
  const total = holdings.reduce((sum, item) => sum + (item.value || 0), 0);
  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    if (demo) return;
    setBusy(true);
    setError('');
    try {
      await api(settings, '/investment/holdings', {
        asset_type: assetType,
        name: name.trim(),
        symbol: symbol.trim(),
        quantity: Number(quantity),
        current_price: currentPrice.trim() ? Number(currentPrice) : null,
        cost_basis: costBasis.trim() ? Number(costBasis) : null,
        currency: 'CNY',
        price_as_of: currentPrice.trim() ? new Date().toISOString() : null,
        source: 'manual',
      });
      setName('');
      setSymbol('');
      setQuantity('');
      setCurrentPrice('');
      setCostBasis('');
      onChanged();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string) => {
    if (demo) return;
    setBusy(true);
    setError('');
    try {
      await api(settings, `/investment/holdings/${id}`, undefined, 'DELETE');
      onChanged();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const refresh = async () => {
    if (demo) return;
    setBusy(true);
    setError('');
    try {
      await api(settings, '/investment/holdings/refresh', {}, 'POST');
      onChanged();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <section className="investment-card investment-holdings-card">
        <div className="investment-card-heading">
          <div><span className="investment-eyebrow">{demo ? '演示数据' : '账户数据'}</span><h2>{demo ? '演示持仓' : '真实持仓'}</h2></div>
          <div className="investment-holding-actions"><button className="secondary" type="button" onClick={() => void refresh()} disabled={busy}><RefreshCw size={14} className={busy ? 'spin' : ''} />{demo ? '重新展示' : '刷新行情'}</button><BookOpen size={20} /></div>
        </div>
        <p className="investment-muted">{demo ? '这是完整合成数据，用于展示桌面端和手机端布局，不会写入真实账号。' : '只保存到当前账号，用于组合分析和推荐。不会自动读取邮箱、文件或第三方账户。'}</p>
        <form className="investment-holding-form" onSubmit={add}>
          <label>资产类别<select value={assetType} onChange={(event) => setAssetType(event.target.value as AssetType)} disabled={demo}>{Object.entries(assetTypeLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
          <label>名称<input ref={nameInput} value={demo ? '演示持仓仅供查看' : name} onChange={(event) => setName(event.target.value)} placeholder="例如：沪深300ETF" required disabled={demo} /></label>
          <label>代码或符号<input value={demo ? '—' : symbol} onChange={(event) => setSymbol(event.target.value)} placeholder="可选" disabled={demo} /></label>
          <label>数量<input value={demo ? '—' : quantity} onChange={(event) => setQuantity(event.target.value)} inputMode="decimal" type="number" min="0" step="any" required disabled={demo} /></label>
          <label>当前价格<input value={demo ? '—' : currentPrice} onChange={(event) => setCurrentPrice(event.target.value)} inputMode="decimal" type="number" min="0" step="any" placeholder="可选" disabled={demo} /></label>
          <label>成本价<input value={demo ? '—' : costBasis} onChange={(event) => setCostBasis(event.target.value)} inputMode="decimal" type="number" min="0" step="any" placeholder="可选" disabled={demo} /></label>
          <button className="primary investment-add-holding" disabled={busy || demo}><Plus size={15} />{demo ? '演示模式不可写入' : '添加持仓'}</button>
        </form>
        {error && <p className="error investment-error" role="alert">{error}</p>}
        {holdings.length ? <>
          <div className="investment-table-wrap">
            <table className="investment-table">
              <thead><tr>
                <th className="investment-col-name">名称 / 代码</th>
                <th className="investment-col-num">净值</th>
                <th className="investment-col-num">涨跌幅</th>
                <th className="investment-col-num">持有金额</th>
                <th className="investment-col-share">占比</th>
                <th className="investment-col-status">状态</th>
                {!demo && <th className="investment-col-actions"><span className="sr-only">操作</span></th>}
              </tr></thead>
              <tbody>{holdings.map((holding) => {
                const dayPercent = holdingDayGainPercent(holding);
                const share = shareOf(holding.value, total);
                const status = holdingStatus(holding);
                return <tr key={holding.id} role="button" tabIndex={0} aria-label={`查看 ${holding.name} 详情`} onClick={() => onSelectHolding(holding)} onKeyDown={(event) => openOnActivate(event, () => onSelectHolding(holding))}>
                  <td className="investment-col-name"><b>{holding.name}</b><small>{assetTypeLabels[holding.asset_type]} · {holding.symbol || '无代码'}</small></td>
                  <td className="investment-col-num">{nav(holding.current_price)}</td>
                  <td className={`investment-col-num ${gainTone(dayPercent) ?? ''}`}>{signedPercent(dayPercent)}</td>
                  <td className="investment-col-num">{holding.value === null ? '待补价格' : `${money(holding.value)} ${holding.currency}`}</td>
                  <td className="investment-col-share"><span className="investment-share-bar"><span style={shareStyle(share)} /></span><b>{share.toFixed(1)}%</b></td>
                  <td className="investment-col-status"><span className="investment-status-pill" data-tone={status.tone}>{status.label}</span></td>
                  {!demo && <td className="investment-col-actions"><button className="icon-button" type="button" aria-label={`删除${holding.name}`} onClick={(event) => { event.stopPropagation(); void remove(holding.id); }} disabled={busy}><Trash2 size={15} /></button></td>}
                </tr>;
              })}</tbody>
            </table>
          </div>
          <div className="investment-holding-cards">{holdings.map((holding) => {
            const gain = holdingGain(holding);
            const gainPercent = holdingGainPercent(holding);
            const dayPercent = holdingDayGainPercent(holding);
            const share = shareOf(holding.value, total);
            const status = holdingStatus(holding);
            return <div className="investment-holding-card" role="button" tabIndex={0} key={holding.id} aria-label={`查看 ${holding.name} 详情`} onClick={() => onSelectHolding(holding)} onKeyDown={(event) => openOnActivate(event, () => onSelectHolding(holding))}>
              <div className="investment-holding-card-head"><b>{holding.name}</b><span className="investment-status-pill" data-tone={status.tone}>{status.label}</span>{!demo && <button className="icon-button" type="button" aria-label={`删除${holding.name}`} onClick={(event) => { event.stopPropagation(); void remove(holding.id); }} disabled={busy}><Trash2 size={15} /></button>}</div>
              <small>{assetTypeLabels[holding.asset_type]} · {holding.symbol || '无代码'} · 份额 {holding.quantity}</small>
              <div className="investment-holding-card-nums">
                <span><small>净值</small><b>{nav(holding.current_price)}</b></span>
                <span><small>涨跌幅</small><b className={gainTone(dayPercent)}>{signedPercent(dayPercent)}</b></span>
                <span><small>持有金额</small><b>{holding.value === null ? '待补' : money(holding.value)}</b></span>
              </div>
              <div className="investment-holding-card-share"><span className="investment-share-bar"><span style={shareStyle(share)} /></span><b>{share.toFixed(1)}%</b></div>
              <small className={`investment-holding-card-gain ${gainTone(gain) ?? ''}`}>{gain === null ? '盈亏待补充' : `盈亏 ${signedMoney(gain)} (${gainPercent}%)`}</small>
            </div>;
          })}</div>
        </> : <div className="investment-empty investment-portfolio-empty"><span className="investment-empty-icon"><BookOpen size={22} aria-hidden="true" /></span><p>还没有保存的持仓。</p><small>添加股票、基金、黄金、货币、债券或现金后，系统才会生成组合级操作建议。</small>{!demo && <button className="secondary" type="button" onClick={() => nameInput.current?.focus()}><Plus size={14} />添加第一笔持仓</button>}</div>}
      </section>
    </>
  );
}

function RankingList({ items, kind, onSelectItem }: { items: Ranking[]; kind: RankingKind; onSelectItem: (item: Ranking) => void }) {
  if (!items.length) return <p className="investment-empty">当前没有可用候选。请刷新或配置更完整的数据源。</p>;
  return (
    <div className="investment-ranking-list">
      {items.slice(0, 12).map((item, index) => (
        <article className="investment-ranking investment-ranking-button" role="button" tabIndex={0} key={`${item.code || item.name || 'item'}-${index}`} onClick={() => onSelectItem(item)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelectItem(item); } }}>
          <div className="investment-ranking-main">
            <span className="investment-rank">{String(index + 1).padStart(2, '0')}</span>
            <div>
              <strong>{item.name || item.code || '未命名标的'}</strong>
              <small>{item.code || item.band || (kind === 'fund' ? '基金候选' : '股票候选')}</small>
            </div>
          </div>
          <div className="investment-ranking-metrics">
            {item.band === '行情观察' ? <span>现价 <b>{money(metric(item.metrics, 'price'))}</b></span> : <span>评分 <b>{score(item.score)}</b></span>}
            {kind === 'fund' && <span>近3年 <b className={gainTone(metric(item.metrics, 'annualized_return_3y'))}>{signedPercent(metric(item.metrics, 'annualized_return_3y'))}</b></span>}
            {kind === 'fund' && <span>回撤 <b className={gainTone(metric(item.metrics, 'max_drawdown_3y'))}>{signedPercent(metric(item.metrics, 'max_drawdown_3y'))}</b></span>}
            {kind === 'stock' && <span>{item.band || '研究区间'}</span>}
          </div>
        </article>
      ))}
    </div>
  );
}

function AssetLookup({ kind, candidates, demo, onSelect }: { kind: RankingKind; candidates: Ranking[]; demo: boolean; onSelect: (item: Ranking) => void }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  return <form className="investment-lookup" onSubmit={(event) => {
    event.preventDefault();
    const value = code.trim().toUpperCase();
    const valid = kind === 'fund' ? /^\d{6}$/.test(value) : /^(?:[01356]\d{5}(?:\.(?:SH|SZ))?|(?:SH|SZ)\d{6}|HK\d{5}|US[A-Z][A-Z.]{0,9})$/.test(value);
    if (!valid) { setError(kind === 'fund' ? '请输入 6 位基金代码。' : '请输入股票代码，如 600519 或 usAAPL。'); return; }
    const found = candidates.find((item) => item.code?.toUpperCase() === value);
    if (demo && !found) { setError(`演示可查询 ${candidates.map((item) => item.code).join('、')}。`); return; }
    setError('');
    onSelect(found ?? { code: value, name: value, band: '代码查询' });
  }}>
    <label htmlFor={`investment-lookup-${kind}`}>{kind === 'fund' ? '基金代码' : '股票代码'}</label>
    <input id={`investment-lookup-${kind}`} value={code} maxLength={16} onChange={(event) => { setCode(event.target.value); setError(''); }} placeholder={kind === 'fund' ? '例如 016790' : '例如 600519'} />
    <button className="secondary" type="submit">查看资料</button>
    {error && <small role="alert">{error}</small>}
  </form>;
}

export function InvestmentPage({ settings, scope = 'demo', onOpenResearch, previewDevice, previewAsset }: {
  settings: Settings;
  scope?: string;
  onOpenResearch?: (id: string) => void;
  previewDevice?: 'desktop' | 'mobile';
  previewAsset?: string | null;
}) {
  const mobilePanels = useOptionalMobilePanels();
  const demoMode = !!previewDevice || isInvestmentDemo();
  const mobileDemoMode = previewDevice ? previewDevice === 'mobile' : isInvestmentMobileDemo();
  const [initialDemoAsset] = useState(() => demoMode ? selectedDemoAsset(previewAsset ?? null) : null);
  const [view, setView] = useState<InvestmentView>(() => {
    if (initialDemoAsset) return initialDemoAsset.kind === 'fund' ? 'funds' : 'stocks';
    return demoMode && previewAsset === 'market' ? 'market' : 'portfolio';
  });
  const [selectedAssetType, setSelectedAssetType] = useState<AssetType | null>(null);
  const [selectedAsset, setSelectedAsset] = useState<AssetSelection | null>(initialDemoAsset);
  const [riskProfile, setRiskProfile] = useState<RiskProfile>('balanced');
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);
  const load = useCallback(async () => {
    const generation = ++request.current;
    setBusy(true);
    setError('');
    if (demoMode) {
      setDashboard({ ...investmentDemoDashboard, risk_profile: riskProfile } as Dashboard);
      setHoldings(investmentDemoHoldings as Holding[]);
      setBusy(false);
      return;
    }
    try {
      const [result, account] = await Promise.all([
        api<Dashboard>(settings, `/investment/dashboard?risk_profile=${riskProfile}`),
        api<{ holdings: Holding[] }>(settings, '/investment/holdings'),
      ]);
      if (generation !== request.current) return;
      setDashboard(result);
      setHoldings(account.holdings);
    } catch (e) {
      if (generation === request.current) setError((e as Error).message);
    } finally {
      if (generation === request.current) setBusy(false);
    }
  }, [demoMode, riskProfile, settings]);
  useEffect(() => {
    void load();
    const timer = demoMode ? undefined : window.setInterval(() => { if (!document.hidden) void load(); }, 30 * 60_000);
    return () => { request.current++; window.clearInterval(timer); };
  }, [demoMode, load]);
  const selectView = (id: InvestmentView) => {
    setView(id);
    setSelectedAsset(null);
    setSelectedAssetType(null);
  };
  const sectionCounts: Partial<Record<InvestmentView, number>> = dashboard
    ? {
        portfolio: holdings.length,
        funds: dashboard.funds.count,
        market: dashboard.market_areas?.length || undefined,
        stocks: dashboard.stocks.count,
      }
    : {};
  return (
    <section className={`investment-page${mobileDemoMode ? ' investment-demo-mobile' : ''}`} aria-label="投资研究">
      {mobilePanels && (
        <PageSectionPanel
          title="投资研究栏目"
          trigger={INVESTMENT_SECTIONS.find((item) => item.id === view)?.label ?? '资产总览'}
          sections={INVESTMENT_SECTIONS.map(({ id, label, description, icon: Icon }) => ({
            id,
            label,
            description,
            icon: <Icon size={19} aria-hidden="true" />,
            ...(sectionCounts[id] === undefined ? {} : { count: sectionCounts[id] }),
          }))}
          active={view}
          onSelect={(id) => selectView(id as InvestmentView)}
        />
      )}
      <header className="investment-heading">
        <div className="investment-title">
          <span className="investment-icon"><LineChart size={22} /></span>
          <div><span className="investment-eyebrow">独立研究插件</span><h1>投资研究</h1><p>基金、市场、股票和组合使用同一套可追溯数据与评分方法。</p></div>
        </div>
        <div className="investment-actions">
          <label>风险偏好<select value={riskProfile} onChange={(e) => setRiskProfile(e.target.value as RiskProfile)}><option value="conservative">保守</option><option value="balanced">均衡</option><option value="growth">成长</option></select></label>
          <button className="secondary" onClick={() => void load()} disabled={busy}><RefreshCw size={15} className={busy ? 'spin' : ''} />刷新</button>
        </div>
      </header>
      <nav className="investment-tabs" aria-label="投资研究视图">
        {views.map(([id, label]) => <button type="button" aria-pressed={view === id} key={id} className={view === id ? 'active' : ''} onClick={() => selectView(id)}>{label}</button>)}
      </nav>
      {demoMode && <div className="investment-demo-banner" role="status"><strong>演示数据</strong><span>合成持仓、行情与查证资料，不会读取或写入真实账号。</span></div>}
      {error && <div className="error investment-error investment-error-banner" role="alert"><AlertTriangle size={18} aria-hidden="true" /><div><strong>行情加载失败</strong><p>{error}</p></div><button className="secondary" type="button" onClick={() => void load()} disabled={busy}><RefreshCw size={14} className={busy ? 'spin' : ''} />重试</button></div>}
      {busy && !dashboard ? <div className="investment-loading" role="status"><LoaderCircle className="spin" aria-hidden="true" /><span>正在读取公开市场数据…</span></div> : dashboard && (
        <div className="investment-content">
          {(view === 'funds' || view === 'stocks') && <AssetLookup key={view} kind={view === 'funds' ? 'fund' : 'stock'} candidates={view === 'funds' ? dashboard.funds.rankings : dashboard.stocks.rankings} demo={demoMode} onSelect={(item) => setSelectedAsset({ kind: view === 'funds' ? 'fund' : 'stock', item })} />}
          {selectedAsset && <AssetDetailPanel key={`${scope}:${selectedAsset.kind}:${selectedAsset.kind === 'holding' ? selectedAsset.item.id : selectedAsset.item.code}`} selection={selectedAsset} holdings={holdings} settings={settings} demo={demoMode} onOpenResearch={onOpenResearch} onClose={() => setSelectedAsset(null)} />}
          {view === 'funds' && <><div className="investment-summary-grid"><div className="investment-summary"><small>候选基金</small><strong>{dashboard.funds.count}</strong></div><div className="investment-summary"><small>数据源</small><strong>{dashboard.source.startsWith('live:') ? '公开行情' : demoMode ? '演示行情' : dashboard.source}</strong></div><div className="investment-summary"><small>生成时间</small><strong>{new Date(dashboard.generated_at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</strong></div></div><section className="investment-card"><div className="investment-card-heading"><div><span className="investment-eyebrow">研究排序</span><h2>基金筛选</h2></div><BarChart3 size={20} /></div><RankingList items={dashboard.funds.rankings} kind="fund" onSelectItem={(item) => setSelectedAsset({ kind: 'fund', item })} /></section></>}
          {view === 'market' && <MarketOverview dashboard={dashboard} />}
          {view === 'stocks' && <section className="investment-card"><div className="investment-card-heading"><div><span className="investment-eyebrow">长期研究</span><h2>股票候选</h2></div><ShieldCheck size={20} /></div><RankingList items={dashboard.stocks.rankings} kind="stock" onSelectItem={(item) => setSelectedAsset({ kind: 'stock', item })} /></section>}
          {view === 'portfolio' && <><PortfolioOverview summary={dashboard.portfolio.summary} holdings={holdings} dataAsOf={dashboard.portfolio.data_as_of} onCategorySelect={setSelectedAssetType} />{selectedAssetType && <CategoryDetail assetType={selectedAssetType} holdings={holdings} onClose={() => setSelectedAssetType(null)} onSelectHolding={(holding) => setSelectedAsset({ kind: 'holding', item: holding })} />}<TransactionAssistant settings={settings} demo={demoMode} onChanged={() => void load()} /><HoldingsPanel settings={settings} demo={demoMode} holdings={holdings} onChanged={() => void load()} onSelectHolding={(holding) => setSelectedAsset({ kind: 'holding', item: holding })} />{dashboard.daily_actions?.actions?.length ? <section className="investment-card investment-actions-card"><div className="investment-card-heading"><div><span className="investment-eyebrow">AI 建议</span><h2>研究建议</h2></div><ShieldCheck size={20} /></div><div className="investment-action-list">{dashboard.daily_actions.actions.map((item, index) => <article key={`${item.title || item.operation}-${index}`}><strong>{item.title || item.operation || '研究动作'}</strong><p>{item.reason || item.detail || '请查看依据后决定是否执行。'}</p></article>)}</div></section> : null}</>}
          <footer className="investment-footer"><span>数据日期：中国 {dashboard.market.as_of || '—'} · 国际 {dashboard.international.market.as_of || '—'}</span><span>{dashboard.data_sources.length} 个来源</span></footer>
          {dashboard.data_missing.length > 0 && <p className="investment-muted">待补数据 · {dashboard.data_missing.join('、')}</p>}
        </div>
      )}
    </section>
  );
}

const demoSettings: Settings = {
  url: '', token: '', autoSync: false, remember: false, apiKey: '', model: '', rememberKey: false, aiMode: 'server',
};

export function InvestmentDemoPreview() {
  const [mobile, setMobile] = useState(isInvestmentMobileDemo);
  const [sample, setSample] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('view') === 'market' ? 'market' : params.get('asset');
  });
  return <main className={`investment-preview${mobile ? ' investment-preview-mobile' : ''}`}>
    <nav className="investment-preview-nav" aria-label="投资演示选项">
      <div role="group" aria-label="演示场景">
        <button className="secondary" type="button" aria-pressed={sample === 'fund:016790'} onClick={() => setSample('fund:016790')}>基金查证</button>
        <button className="secondary" type="button" aria-pressed={sample === 'stock:600519'} onClick={() => setSample('stock:600519')}>股票查证</button>
        <button className="secondary" type="button" aria-pressed={sample === 'market'} onClick={() => setSample('market')}>市场分析演示</button>
      </div>
      <div role="group" aria-label="演示设备">
        <button className="secondary" type="button" aria-pressed={!mobile} onClick={() => setMobile(false)}>桌面预览</button>
        <button className="secondary" type="button" aria-pressed={mobile} onClick={() => setMobile(true)}>手机预览</button>
      </div>
    </nav>
    <InvestmentPage key={sample ?? 'overview'} settings={demoSettings} previewDevice={mobile ? 'mobile' : 'desktop'} previewAsset={sample} />
  </main>;
}
