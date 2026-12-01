import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDataProvider, parseTencentHistory } from '../server/domestic-investment-bundle/core/provider.mjs';
import { buildDashboardModel } from '../server/domestic-investment-bundle/dashboard/model.mjs';

test('Tencent adjusted day bars and Eastmoney net values feed per-asset research', async () => {
  const dates = ['2026-10-19', '2026-11-16', '2026-11-17', '2026-11-18'];
  const prices = [1.02, 1.05, 1.01, 1.08];
  const points = dates.map((date, i) => ({ x: Date.parse(date + 'T00:00:00+08:00'), y: prices[i], unitMoney: i === 2 ? '分红：每份派现金0.03元' : '' }));
  const payload = { data: { sh510300: { qfqday: dates.map((date, i) => [date, '1', String(prices[i]), '2', '1', '5']) } } };
  assert.deepEqual(parseTencentHistory(payload, 'sh510300').map((row) => row.close), prices);
  let requests = 0;
  const provider = await createDataProvider({ live: true, token: '', fetchImpl: async (url) => {
    requests++;
    const body = url.includes('pingzhongdata')
      ? `var fS_code = "110022";var fS_name = "测试基金";var fund_Rate="0.15";var Data_netWorthTrend = ${JSON.stringify(points)};`
      : url.includes('fqkline') ? JSON.stringify(payload) : '';
    return new Response(body);
  } });
  const [fund, same] = await Promise.all([provider.assetResearch('fund', '110022'), provider.assetResearch('fund', '110022')]);
  assert.deepEqual(fund, same);
  assert.equal(requests, 1);
  assert.equal(fund.as_of, '2026-11-18');
  assert.equal(fund.history[0].granularity, 'day');
  assert.equal(fund.history[0].labels.at(-1), '2026-11-18');
  assert.equal(fund.dividends.last_amount, 0.03);
  assert.equal(fund.risk.volatility_1y, undefined);
  const stock = await provider.assetResearch('stock', '510300');
  assert.equal(stock.history[0].points.at(-1), 1.08);
  assert.ok(stock.history[0].unit.includes('复权'));
  assert.ok(stock.missing.includes('分红公告'));
  await assert.rejects(provider.assetResearch('stock', 'sh510300,day'), { status: 400 });
});

test('allowlisted holding quote refresh supports stocks, gold and FX', async () => {
  const provider = await createDataProvider({
    live: true,
    fetchImpl: async (url) => {
      if (String(url).includes('open.er-api.com'))
        return { ok: true, status: 200, text: async () => JSON.stringify({ rates: { CNY: 7.2 } }) };
      return {
        ok: true,
        status: 200,
        text: async () =>
          'v_sh600000="0~浦发银行~600000~12.50~12.30~12.40~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~2026-11-21";v_hf_XAU="0~伦敦金~hf_XAU~2600.5~0~0~0~0~0~0~0~0~0~0~2026-11-21";',
      };
    },
  });
  const quotes = await provider.quoteHoldings([
    { id: 'stock', asset_type: 'domestic_equity', symbol: '600000' },
    { id: 'stock-wrong-currency', asset_type: 'domestic_equity', symbol: '600000', currency: 'USD' },
    { id: 'gold', asset_type: 'gold', symbol: 'hf_XAU', currency: 'USD' },
    { id: 'gold-wrong-currency', asset_type: 'gold', symbol: 'hf_XAU', currency: 'CNY' },
    { id: 'fx', asset_type: 'fx', symbol: 'USD' },
    { id: 'fx-wrong-currency', asset_type: 'fx', symbol: 'USD', currency: 'HKD' },
  ]);
  assert.deepEqual(
    quotes.map((quote) => [quote.id, quote.current_price]),
    [['stock', 12.5], ['gold', 2600.5], ['fx', 7.2]],
  );
});

test('invalid quote values and incomplete history do not become market signals', async () => {
  const provider = await createDataProvider({
    live: true,
    token: '',
    fetchImpl: async (url) => {
      if (url.includes('qt.gtimg.cn')) {
        const values = new URL(url).pathname.slice(3).split(',').map((symbol) => {
          const fields = Array(37).fill('');
          fields[1] = symbol;
          fields[3] = symbol === 'sh600000' ? '0' : '10';
          fields[4] = '0';
          fields[30] = '20261128150000';
          fields[32] = '0';
          return `v_${symbol}="${fields.join('~')}";`;
        });
        return new Response(values.join(''));
      }
      if (url.includes('fqkline')) {
        const symbol = new URL(url).searchParams.get('param').split(',')[0];
        return Response.json({ data: { [symbol]: { day: [['2026-11-25', '10', '10'], ['2026-11-26', '12', '12']] } } });
      }
      if (url.includes('open.er-api.com')) return Response.json({ rates: { CNY: false } });
      return new Response('', { status: 503 });
    },
  });
  const quotes = await provider.quoteHoldings([
    { id: 'valid', asset_type: 'domestic_equity', symbol: '510300' },
    { id: 'zero', asset_type: 'domestic_equity', symbol: '600000' },
    { id: 'invalid-fx', asset_type: 'fx', symbol: 'USD' },
  ]);
  assert.deepEqual(quotes.map((quote) => [quote.id, quote.current_price, quote.previous_close]), [['valid', 10, null]]);
  const dashboard = await buildDashboardModel(provider);
  assert.deepEqual(dashboard.views, ['portfolio', 'funds', 'market', 'stocks']);
  assert.equal(dashboard.market_areas.length, 5);
  assert.match(dashboard.market_areas[0].analysis.summary, /综合态势仍待更多数据/);
  assert.ok(dashboard.international.indices.length > 0);
  assert.equal(dashboard.market.score, null);
  assert.equal(dashboard.market.observations.benchmark_count, 0);
  assert.equal(dashboard.market_areas[0].quote.change_1d, 0);
  assert.equal(dashboard.market_areas[0].status, 'quote_only');
  assert.equal(dashboard.market_areas.at(-1).quote, null);
  const stock = await provider.assetResearch('stock', '510300');
  assert.deepEqual(stock.history.map(({ period, points }) => [period, points.length]), [['可用区间', 2]]);
});

test('asset research retains licensed and fixture provenance when public data is disabled', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'astral-investment-provenance-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'investment.json');
  await writeFile(file, JSON.stringify({ datasets: { daily_basic: [
    { ts_code: '600519.SH', trade_date: '20261125', pe_ttm: 13, pb: false, dv_ttm: 0 },
  ] } }));
  const requests = [];
  const provider = await createDataProvider({
    dataFile: file,
    live: false,
    token: 'synthetic-only',
    fetchImpl: async (url, options) => {
      requests.push(url);
      assert.equal(url, 'https://api.tushare.pro');
      assert.equal(JSON.parse(options.body).api_name, 'dividend');
      return Response.json({ code: 0, data: { fields: ['ts_code', 'ex_date', 'cash_div_tax'], items: [['600519.SH', '20261110', 0.0016]] } });
    },
  });
  const stock = await provider.assetResearch('stock', '600519');
  assert.equal(requests.length, 1);
  assert.deepEqual(stock.sources, ['本地数据快照', 'Tushare']);
  assert.deepEqual(stock.valuation.metrics.map(({ label, value }) => [label, value]), [['市盈率 TTM', '13 倍'], ['股息率 TTM', '0%']]);
  assert.ok(stock.valuation.metrics[0].detail.startsWith('本地数据快照'));
  assert.ok(stock.missing.includes('市净率'));
  assert.equal(stock.dividends.last_amount, 0.0016);
});
