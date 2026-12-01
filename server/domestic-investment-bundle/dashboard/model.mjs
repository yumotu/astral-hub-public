import { analyzeMarketRegime, rankFunds, scoreLongTermStock } from "../core/scoring.mjs";
import { EMPTY_PORTFOLIO, recommendDailyActions, summarizePortfolio } from "../core/recommendation.mjs";
import { analyzeInvestmentMarketArea } from "../../../shared/investment-market-analysis.mjs";

function rankWithMetrics(candidates, riskProfile) {
  const rankings = rankFunds(candidates, riskProfile);
  return rankings.map((ranking) => ({
    ...ranking,
    metrics: candidates.find((candidate) => candidate.code === ranking.code) ?? {},
  }));
}

function emptyMarket() {
  return {
    as_of: null,
    regime: "insufficient_data",
    score: null,
    confidence: 0,
    observations: { components: { trend: null, breadth: null, valuation: null, macro: null }, component_spread: 0, benchmark_count: 0 },
    missing: ["market_snapshot"],
  };
}

function marketArea(id, title, input, extra = {}) {
  const market = input ? analyzeMarketRegime(input) : { ...emptyMarket(), as_of: extra.as_of ?? null };
  const area = {
    id,
    title,
    market,
    quote: extra.quote ?? null,
    source: extra.source ?? null,
    status: Number.isFinite(market.score) ? 'ready' : extra.quote ? 'quote_only' : 'pending',
  };
  return { ...area, analysis: analyzeInvestmentMarketArea(area) };
}

export async function buildDashboardModel(provider, { riskProfile = "balanced" } = {}) {
  const seed = await provider.getDashboardSeed();
  const candidates = seed.funds?.length ? seed.funds : [];
  const stocks = Array.isArray(seed.stocks) ? seed.stocks : [];
  const market = seed.market ? analyzeMarketRegime(seed.market) : emptyMarket();
  const internationalSeed = seed.international ?? {};
  const internationalMarket = internationalSeed.market ? analyzeMarketRegime(internationalSeed.market) : emptyMarket();
  const internationalStocks = Array.isArray(internationalSeed.stocks) ? internationalSeed.stocks : [];
  const internationalIndices = Array.isArray(internationalSeed.indices) ? internationalSeed.indices : [];
  const assetMarkets = seed.asset_markets ?? {};
  const portfolio = { ...EMPTY_PORTFOLIO, ...(seed.portfolio ?? {}) };

  return {
    generated_at: new Date().toISOString(),
    source: seed.source,
    data_sources: seed.sources ?? [],
    data_missing: seed.missing ?? [],
    risk_profile: riskProfile,
    views: ["portfolio", "funds", "market", "stocks"],
    funds: {
      count: candidates.length,
      rankings: rankWithMetrics(candidates, riskProfile),
    },
    market,
    market_areas: [
      marketArea('domestic_equity', '国内权益', seed.market, seed.market_reference ?? undefined),
      marketArea('international_equity', '海外权益', internationalSeed.market, internationalSeed.reference ?? undefined),
      marketArea('bond', '债券与固收', assetMarkets.bond, assetMarkets.bond_meta),
      marketArea('gold', '黄金与大宗', assetMarkets.gold, assetMarkets.gold_meta),
      marketArea('fx', '汇率与现金', assetMarkets.fx, assetMarkets.fx_meta),
    ],
    stocks: {
      count: stocks.length || seed.stock_watch?.length || 0,
      rankings: stocks.length ? stocks.map((candidate) => ({
        ...scoreLongTermStock(candidate),
        metrics: candidate,
      })).sort((left, right) => (right.score ?? -1) - (left.score ?? -1)) :
        (seed.stock_watch ?? []).map((item) => ({ code: item.code, name: item.name, score: null, band: '行情观察', metrics: item })),
    },
    international: {
      market: internationalMarket,
      indices: internationalIndices,
      stocks: {
        count: internationalStocks.length,
        rankings: internationalStocks.map((candidate) => ({
          ...scoreLongTermStock(candidate),
          metrics: candidate,
        })).sort((left, right) => (right.score ?? -1) - (left.score ?? -1)),
      },
    },
    portfolio: {
      ...portfolio,
      summary: summarizePortfolio(portfolio),
    },
    daily_actions: recommendDailyActions({
      portfolio,
      domesticMarket: market,
      internationalMarket,
      riskProfile,
      asOf: internationalMarket.as_of ?? market.as_of ?? new Date().toISOString().slice(0, 10),
    }),
  };
}
