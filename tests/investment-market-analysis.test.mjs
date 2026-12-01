import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeInvestmentMarketArea } from '../shared/investment-market-analysis.mjs';

test('market analysis preserves the scored regime and distinguishes daily reference movement', () => {
  const analysis = analyzeInvestmentMarketArea({
    id: 'international_equity', status: 'ready',
    market: {
      score: 54.2, regime: 'mixed', confidence: 70, as_of: '2026-11-20',
      observations: { benchmark_count: 4, components: { trend: 65, breadth: 45, valuation: null } },
    },
    quote: { value: 18920.4, unit: '点', change_1d: -0.23, as_of: '2026-11-21T08:00:00Z' },
  });
  assert.match(analysis.summary, /分化/);
  assert.match(analysis.evidence.join(' '), /4 个基准.*趋势 65\.0、市场宽度 45\.0.*下跌 0\.23%/);
  assert.doesNotMatch(analysis.evidence.join(' '), /估值/);
  assert.match(analysis.limitation, /评分日期为 2026-11-20，报价日期为 2026-11-21/);
  assert.match(analysis.watch, /美国和亚洲/);
});

test('USD/CNY analysis interprets either sign as a relative currency move', () => {
  const area = { id: 'fx', status: 'quote_only', market: { as_of: '2026-11-21' }, quote: { value: 7.245, unit: 'USD/CNY' } };
  const strongerDollar = analyzeInvestmentMarketArea({ ...area, quote: { ...area.quote, change_1d: 0.08 } });
  assert.match(strongerDollar.evidence.join(' '), /美元兑人民币较前一报价上涨 0\.08%.*人民币相对美元走弱/);
  const strongerYuan = analyzeInvestmentMarketArea({ ...area, quote: { ...area.quote, change_1d: -0.08 } });
  assert.match(strongerYuan.evidence.join(' '), /美元兑人民币较前一报价下跌 0\.08%.*人民币相对美元走强/);
  assert.match(strongerYuan.limitation, /现金收益需查看短端利率或货币基金收益/);
  const otherPair = analyzeInvestmentMarketArea({ ...area, quote: { ...area.quote, unit: 'EUR/CNY', change_1d: -0.08 } });
  assert.doesNotMatch(otherPair.evidence.join(' '), /人民币相对美元/);
});

test('quote-only, missing, and limited-coverage states do not infer a broad market trend', () => {
  const quoteOnly = analyzeInvestmentMarketArea({
    id: 'gold', status: 'quote_only', market: { as_of: '2026-11-21', score: 68, regime: 'risk_on' },
    quote: { value: 518.6, unit: '元/克' },
  });
  assert.match(quoteOnly.summary, /黄金代理报价.*仍待更多数据/);
  assert.doesNotMatch(quoteOnly.summary, /偏强/);
  assert.deepEqual(quoteOnly.evidence, []);
  assert.match(quoteOnly.limitation, /黄金样本.*原油、工业金属.*暂无同口径的前值/);

  const pending = analyzeInvestmentMarketArea({
    id: 'bond', status: 'pending', market: { score: null }, quote: { value: null, change_1d: 0 },
  });
  assert.match(pending.summary, /缺少可用报价和综合指标/);
  assert.deepEqual(pending.evidence, []);
  assert.match(pending.watch, /国债收益率、信用利差和不同久期/);

  const sparse = analyzeInvestmentMarketArea({
    id: 'domestic_equity', status: 'ready',
    market: { score: 0, regime: 'risk_off', confidence: 30, observations: { benchmark_count: 1 }, missing: ['breadth', 'macro'] },
    quote: { value: 3410.25, change_1d: 0 },
  });
  assert.match(sparse.summary, /综合指标偏弱/);
  assert.match(sparse.evidence.join(' '), /1 个基准.*较前收盘持平/);
  assert.match(sparse.limitation, /覆盖较低.*市场宽度、宏观.*日期待确认/);
});
