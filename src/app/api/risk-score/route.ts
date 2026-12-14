export const dynamic = 'force-dynamic';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import YahooFinance from 'yahoo-finance2';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import { getUsdRates, normCurrency } from '@/lib/live-quotes';
import {
  assetDisplayName,
  classifyStockSubClass,
  inferCurrency,
  normalizeAssetClass,
  normalizeDividendYieldPct,
  pickCanonicalAssetRow,
} from '@/lib/asset-utils';

const yf = new YahooFinance({ suppressNotices: ['yahooSurvey', 'ripHistorical'] });


const supabase = createClient(
  getSupabaseUrl(),
  getSupabaseServiceKey()
);

/** Yahoo can stall on a cold start; after this the stored snapshot is scored instead. */
const YAHOO_TIMEOUT_MS = 6000;
function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Yahoo timed out')), YAHOO_TIMEOUT_MS);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

function clamp(val: number, min: number, max: number) {
  return Math.max(min, Math.min(max, val));
}

function toGrade(total: number): string {
  if (total >= 88) return 'A+';
  if (total >= 80) return 'A';
  if (total >= 75) return 'A-';
  if (total >= 70) return 'B+';
  if (total >= 65) return 'B';
  if (total >= 60) return 'B-';
  if (total >= 55) return 'C+';
  if (total >= 50) return 'C';
  if (total >= 45) return 'C-';
  if (total >= 35) return 'D';
  return 'F';
}

const MAJOR_BENCHMARK_INDICES = new Set([
  '^GSPC', '^DJI', '^IXIC', '^NDX', '^RUT', '^FTSE', '^GDAXI',
  '^FCHI', '^N225', '^HSI', '^NSEI', '^BSESN', '^STOXX50E', '^AXJO', '^GSPTSE',
]);

const VOLATILITY_INDICES = new Set(['^VIX', '^VVIX', '^VXN', '^VXO', '^RVX']);

const G10_FOREX_MAJORS = new Set([
  'EURUSD=X', 'JPY=X', 'GBPUSD=X', 'AUDUSD=X', 'NZDUSD=X',
  'EURGBP=X', 'EURJPY=X', 'GBPJPY=X', 'USDCAD=X', 'USDCHF=X',
]);

function scoreAsset(r: any) {
  const assetClass = normalizeAssetClass(r.asset_class);
  const normDy = normalizeDividendYieldPct(r.dividend_yield, r.dividend_rate, r.price);
  const tickerUpper = String(r.ticker || '').toUpperCase();
  const price = Number(r.price) || 0;
  const hi52 = Number(r.high_52_week) || 0;
  const lo52 = Number(r.low_52_week) || 0;
  const ma50 = Number(r.ma_50_day) || 0;
  const ma200 = Number(r.ma_200_day) || 0;
  const rangePos = (hi52 > lo52 && price > 0) ? clamp((price - lo52) / (hi52 - lo52), 0, 1) : 0.5;
  const rangeSpread = (hi52 > 0 && lo52 > 0 && hi52 > lo52) ? (hi52 - lo52) / hi52 : 0.25;
  const maMomentum =
    (ma50 > 0 && price > 0 ? (price >= ma50 ? 3 : -2) : 0) +
    (ma200 > 0 && price > 0 ? (price >= ma200 ? 4 : -2) : 0) +
    (ma50 > 0 && ma200 > 0 ? (ma50 > ma200 ? 2 : -1) : 0);

  // --- 1. SPECIAL CASE: INDEX BENCHMARKS ---
  if (assetClass === 'Index' || tickerUpper.startsWith('^')) {
    const isVolatility = VOLATILITY_INDICES.has(tickerUpper);
    const isMajor = MAJOR_BENCHMARK_INDICES.has(tickerUpper);

    if (isVolatility) {
      const earn_score = Math.round(clamp(8 + rangePos * 6, 4, 16));
      const lose_score = Math.round(clamp(10 - rangeSpread * 6, 3, 12));
      const exit_score = 22;
      const value_score = 8;
      const total = Math.round(clamp(earn_score + lose_score + exit_score + value_score, 0, 100));
      return {
        total_score: total,
        grade: toGrade(total),
        breakdown: { earn_score, lose_score, exit_score, value_score },
        earn_label: 'Mean-Reverting Convexity',
        lose_label: 'Extreme Tail Volatility',
        exit_label: 'Deep Options Liquidity',
        value_label: 'Portfolio Tail Hedge',
        risks: [
          'Volatility indices mean-revert sharply after macro panics',
          `52-week range dispersion (${(rangeSpread * 100).toFixed(0)}%) creates extreme timing risk`,
          'Non-productive benchmark with negative roll carry in futures proxies',
        ],
        opportunities: [
          'Inversely correlated to equity selloffs — effective systemic tail-risk gauge',
          'Deep institutional hedging derivatives liquidity',
        ],
      };
    }

    const earn_score = Math.round(clamp(11 + rangePos * 8 + maMomentum * 0.6, 5, 25));
    const lose_score = Math.round(clamp((isMajor ? 22 : 18) - rangeSpread * 12, 8, 25));
    const exit_score = isMajor ? 25 : tickerUpper.startsWith('^') ? 20 : 14;
    const value_score = Math.round(clamp(14 + (ma200 > 0 && price >= ma200 ? 4 : 0) + (rangePos < 0.7 ? 2 : 0), 8, 25));
    const total = Math.round(clamp(earn_score + lose_score + exit_score + value_score, 0, 100));

    return {
      total_score: total,
      grade: toGrade(total),
      breakdown: { earn_score, lose_score, exit_score, value_score },
      earn_label: rangePos >= 0.6 ? 'Uptrend Momentum' : 'Cyclical Index Drift',
      lose_label: lose_score >= 19 ? 'Diversified Benchmark' : 'Elevated Index Swing',
      exit_label: exit_score >= 24 ? 'Tier-1 Global Benchmark' : 'Regional Index Coverage',
      value_label: ma200 > 0 && price >= ma200 ? 'Above 200D Trend' : 'Mean-Reversion Zone',
      risks: [
        'Exposed to systemic macroeconomic cycles and central bank monetary policy',
        ...(rangeSpread > 0.3 ? [`Wide 52-week drawdown band (${(rangeSpread * 100).toFixed(0)}% spread)`] : []),
        ...(!isMajor ? ['Narrower regional or sector concentration than flagship global indices'] : []),
      ],
      opportunities: [
        'Eliminates single-company bankruptcy or idiosyncratic corporate fraud risk',
        ...(ma50 > ma200 && ma200 > 0 ? ['50-day moving average trading above 200-day trend (constructive structure)'] : []),
        ...(isMajor ? ['Highest global institutional benchmark liquidity via futures & ETFs'] : ['Trackable via regional ETFs and structured index products']),
      ],
    };
  }

  // --- 2. SPECIAL CASE: COMMODITIES ---
  if (assetClass === 'Commodity') {
    const isPrecious = ['GC=F', 'SI=F', 'PL=F', 'PA=F', 'MGC=F', 'SIL=F'].includes(tickerUpper);
    const isEnergy = ['CL=F', 'BZ=F', 'NG=F', 'HO=F', 'RB=F'].includes(tickerUpper);
    const earn_score = Math.round(clamp(10 + rangePos * 8 + maMomentum * 0.7, 5, 25));
    const lose_score = Math.round(clamp((isPrecious ? 19 : 15) - rangeSpread * 12, 5, 24));
    const exit_score = tickerUpper.endsWith('=F') ? 21 : 16;
    const value_score = Math.round(clamp(14 + (isPrecious ? 4 : 1) + (rangePos < 0.65 ? 3 : 0), 8, 25));
    const total = Math.round(clamp(earn_score + lose_score + exit_score + value_score, 0, 100));

    return {
      total_score: total,
      grade: toGrade(total),
      breakdown: { earn_score, lose_score, exit_score, value_score },
      earn_label: maMomentum > 2 ? 'Constructive Spot Trend' : 'Cyclical Spot Drift',
      lose_label: lose_score >= 16 ? 'Moderate Commodity Vol' : 'High Supply-Shock Risk',
      exit_label: exit_score >= 20 ? 'Benchmark Futures Liquidity' : 'Specialty Contract',
      value_label: isPrecious ? 'Monetary & Reserve Hedge' : 'Real Physical Supply',
      risks: [
        'Zero operational cash flow or recurring corporate earnings/dividends',
        ...(isEnergy ? ['Acute geopolitical, OPEC+, and seasonal inventory volatility'] : ['Sensitive to real interest rates and US Dollar strength']),
        ...(rangeSpread > 0.35 ? [`Elevated 52-week price swing (${(rangeSpread * 100).toFixed(0)}% band)`] : []),
      ],
      opportunities: [
        'Historically effective hedge against inflation spikes and fiat debasement',
        ...(isPrecious ? ['Strong central-bank and store-of-value reserve demand'] : ['Direct exposure to real global industrial demand']),
        ...(ma50 > 0 && price > ma50 ? ['Trading above 50-day moving average momentum'] : []),
      ],
    };
  }

  // --- 3. SPECIAL CASE: FOREX ---
  if (assetClass === 'Forex') {
    const isMajorPair = G10_FOREX_MAJORS.has(tickerUpper);
    const earn_score = Math.round(clamp(10 + rangePos * 6 + maMomentum * 0.5, 6, 22));
    const lose_score = Math.round(clamp((isMajorPair ? 23 : 17) - rangeSpread * 25, 6, 25));
    const exit_score = isMajorPair ? 25 : 19;
    const value_score = Math.round(clamp(14 + (rangePos > 0.2 && rangePos < 0.8 ? 4 : 1), 8, 22));
    const total = Math.round(clamp(earn_score + lose_score + exit_score + value_score, 0, 100));

    return {
      total_score: total,
      grade: toGrade(total),
      breakdown: { earn_score, lose_score, exit_score, value_score },
      earn_label: 'Rate-Differential Carry',
      lose_label: lose_score >= 19 ? 'Low FX Volatility' : 'Macro / Policy Swing',
      exit_label: isMajorPair ? 'G10 Interbank Liquidity' : 'Regional FX Liquidity',
      value_label: 'Purchasing Power Band',
      risks: [
        'Driven by diverging central bank interest-rate surprises and inflation prints',
        ...(!isMajorPair ? ['Emerging-market capital flow and wider spread volatility'] : ['Narrow fundamental drift requires leverage that amplifies drawdowns']),
        ...(rangeSpread > 0.15 ? [`Elevated 52-week FX volatility (${(rangeSpread * 100).toFixed(1)}% range)`] : []),
      ],
      opportunities: [
        'Zero corporate default risk with continuous global interbank execution',
        ...(isMajorPair ? ['Deepest daily FX market depth globally'] : ['High interest-rate carry dispersion relative to G10 peers']),
      ],
    };
  }

  // --- 4. SPECIAL CASE: BONDS & FIXED INCOME ---
  if (assetClass === 'Bond') {
    const cap = Number(r.market_cap) || 0;
    const beta = r.beta != null ? Math.abs(Number(r.beta)) : 0.35;
    const yieldPct = normDy ?? 4.0;
    const isLongDuration = ['TLT', 'VGLT', 'BLV', 'ZROZ', 'EDV'].includes(tickerUpper);
    const isHighYield = ['HYG', 'JNK', 'SJNK', 'ANGL', 'FALN'].includes(tickerUpper);
    const earn_score = Math.round(clamp(10 + yieldPct * 2.2 + maMomentum * 0.4, 8, 24));
    const lose_score = Math.round(clamp((isLongDuration ? 15 : isHighYield ? 17 : 23) - rangeSpread * 15 - beta * 3, 6, 25));
    const exit_score = cap > 1e10 ? 23 : cap > 1e9 ? 19 : 16;
    const value_score = Math.round(clamp(14 + (yieldPct >= 4 ? 5 : 2) + (rangePos < 0.6 ? 2 : 0), 10, 24));
    const total = Math.round(clamp(earn_score + lose_score + exit_score + value_score, 0, 100));

    return {
      total_score: total,
      grade: toGrade(total),
      breakdown: { earn_score, lose_score, exit_score, value_score },
      earn_label: yieldPct >= 4.5 ? `Strong ${yieldPct.toFixed(1)}% Income` : 'Contractual Coupon Yield',
      lose_label: isLongDuration ? 'High Rate-Duration Sensitivity' : isHighYield ? 'Credit Spread Risk' : 'Low Capital Volatility',
      exit_label: exit_score >= 20 ? 'Institutional ETF Liquidity' : 'Fixed-Income Liquidity',
      value_label: yieldPct >= 4 ? 'Attractive Real Yield' : 'Capital Preservation',
      risks: [
        ...(isLongDuration ? ['Long-duration sensitivity — steep losses if long-end Treasury yields spike'] : ['Interest-rate shifts and real inflation erode fixed coupon purchasing power']),
        ...(isHighYield ? ['Sub-investment-grade credit spreads widen sharply in recessions'] : []),
      ],
      opportunities: [
        ...(normDy != null && normDy > 0 ? [`Recurring fixed-income distribution yield of ${normDy.toFixed(2)}%`] : ['Senior capital-structure claim with predictable coupon priority']),
        ...(!isHighYield ? ['Flight-to-safety diversification during equity market drawdowns'] : ['Higher yield buffer against gradual rate plateaus']),
      ],
    };
  }

  // --- 4B. SPECIAL CASE: CRYPTOCURRENCIES ---
  if (assetClass === 'Crypto') {
    const cap = Number(r.market_cap) || 0;
    const earn_score = Math.round(8 + rangePos * 17);
    const lose_score = cap > 1e11 ? 14 : cap > 1e10 ? 11 : cap > 1e9 ? 8 : 5;
    const exit_score = cap > 1e11 ? 25 : cap > 1e10 ? 22 : cap > 1e9 ? 16 : cap > 1e8 ? 10 : 5;
    const value_score = cap > 5e10 ? 18 : cap > 5e9 ? 14 : cap > 5e8 ? 10 : 6;
    const total = Math.max(0, Math.min(100, earn_score + lose_score + exit_score + value_score));
    const grade = toGrade(total);

    const risks = [
      '24/7 digital asset trading carries elevated drawdown and regulatory volatility',
      ...(cap < 1e9 ? ['Lower market capitalization leads to thinner order-book depth'] : []),
    ];
    const opportunities = [
      ...(cap > 1e10 ? ['Large-cap network adoption and deep exchange liquidity'] : ['High asymmetric beta to broader digital-asset cycle']),
      ...(rangePos >= 0.7 && hi52 > 0 ? ['Trading in upper 30% of its 52-week range'] : []),
    ];

    return {
      total_score: total,
      grade,
      breakdown: { earn_score, lose_score, exit_score, value_score },
      earn_label: rangePos >= 0.6 ? 'Positive 52W Trend' : 'Range-Bound Drift',
      lose_label: lose_score >= 12 ? 'Moderate Crypto Risk' : 'High Crypto Risk',
      exit_label: exit_score >= 20 ? 'Deep Exchange Liquidity' : 'Moderate Liquidity',
      value_label: 'Network Scale',
      risks,
      opportunities,
    };
  }

  // --- 4C. SPECIAL CASE: REITs ---
  if (assetClass === 'REIT') {
    const cap = Number(r.market_cap) || 0;
    const beta = Number(r.beta) || 1;
    const earn_score = Math.round(Math.min(25, Math.max(5, (normDy ?? 3) * 2.5 + Math.max(0, (r.revenue_growth || 0) * 40))));
    const lose_score = Math.round(Math.max(4, Math.min(25, 25 - beta * 10)));
    const exit_score = cap > 1e10 ? 22 : cap > 1e9 ? 15 : 8;
    const margin_score = r.profit_margins && r.profit_margins > 0.15 ? 16 : r.profit_margins && r.profit_margins > 0 ? 12 : 8;
    const value_score = Math.min(25, margin_score + (normDy && normDy >= 4 ? 6 : 2));
    const total = Math.max(0, Math.min(100, earn_score + lose_score + exit_score + value_score));
    const grade = toGrade(total);

    const risks = [
      'Real estate cap rates and refinancing costs remain sensitive to interest rates',
      ...(beta > 1.3 ? ['Above-average share price sensitivity to property cycle shifts'] : []),
    ];
    const opportunities = [
      ...(normDy && normDy > 3 ? [`Real estate income yield of ${normDy.toFixed(1)}%`] : []),
      'Inflation-linked lease cash flows and tangible property backing',
    ];

    return {
      total_score: total,
      grade,
      breakdown: { earn_score, lose_score, exit_score, value_score },
      earn_label: normDy && normDy >= 4 ? 'Income + Property Cash Flow' : 'Moderate REIT Cash Flow',
      lose_label: lose_score >= 16 ? 'Moderate Rate Risk' : 'Higher Leverage Risk',
      exit_label: exit_score >= 15 ? 'Liquid REIT' : 'Mid/Small REIT',
      value_label: 'Income & Asset Backing',
      risks,
      opportunities,
    };
  }

  // --- 4D. Funds (ETFs and mutual funds): a fund has no revenue or earnings growth
  // of its own, so it is scored on price trend, income, volatility and fund size instead. ---
  if (assetClass === 'Funds') {
    const name = String(r.short_name || r.long_name || '').toLowerCase();
    const leveraged = /(2x|3x|-2x|-3x|ultra|ultrapro|leveraged|inverse|bear|short)/.test(name);
    const etfBeta = Number(r.beta) > 0 ? Number(r.beta) : 1;
    const dy = normDy ?? 0;
    const cap = Number(r.market_cap) || 0;
    const earn_score = Math.round(clamp(8 + rangePos * 8 + maMomentum * 0.6 + Math.min(dy, 6) * 0.8, 3, 25));
    const lose_score = Math.round(clamp(24 - etfBeta * 8 - rangeSpread * 10 - (leveraged ? 8 : 0), 2, 25));
    const exit_score = cap > 5e10 ? 25 : cap > 1e10 ? 22 : cap > 1e9 ? 17 : cap > 1e8 ? 12 : 7;
    const value_score = leveraged ? 6 : Math.round(clamp(15 + (dy >= 2 ? 3 : 0) + (cap > 1e10 ? 2 : 0), 0, 25));
    const total = Math.round(clamp(earn_score + lose_score + exit_score + value_score, 0, 100));

    const risks = [
      ...(leveraged ? ['Leveraged or inverse fund: daily resets make long holding periods drift from the index'] : []),
      ...(etfBeta > 1.3 ? [`Beta of ${etfBeta.toFixed(2)}: moves more than the broad market`] : []),
      ...(rangeSpread > 0.35 ? [`Wide 52-week range (${(rangeSpread * 100).toFixed(0)}% of the high)`] : []),
      ...(cap > 0 && cap < 1e8 ? ['Small fund: wider spreads and a higher chance of closure'] : []),
    ];
    const opportunities = [
      ...(dy >= 2 ? [`Distribution yield of ${dy.toFixed(1)}%`] : []),
      ...(ma200 > 0 && price >= ma200 ? ['Trading above its 200-day average'] : []),
      ...(cap > 1e10 ? ['Large, heavily traded fund'] : []),
    ];
    return {
      total_score: total,
      grade: toGrade(total),
      breakdown: { earn_score, lose_score, exit_score, value_score },
      earn_label: earn_score >= 18 ? 'Positive Trend' : earn_score >= 11 ? 'Mixed Trend' : 'Weak Trend',
      lose_label: lose_score >= 16 ? 'Lower Volatility' : lose_score >= 10 ? 'Market-Level Volatility' : 'High Volatility',
      exit_label: exit_score >= 22 ? 'Very Liquid' : exit_score >= 17 ? 'Liquid' : exit_score >= 12 ? 'Moderate' : 'Illiquid',
      value_label: leveraged ? 'Trading Instrument' : 'Diversified Fund',
      risks,
      opportunities,
    };
  }

  // --- 5. CORPORATE EQUITIES (Default Fundamental Model) ---
  const rev = Math.min(Math.max((r.revenue_growth || 0) * 100, 0), 15);
  const eps = Math.min(Math.max((r.earnings_growth || 0) * 100, 0), 10);
  const earn_score = Math.max(0, Math.min(25, Math.round(rev + eps)));

  // LOSE score (0-25): low beta = safer
  const beta = r.beta || 1;
  const lose_score = Math.round(Math.max(0, Math.min(25, 25 - beta * 12)));

  // EXIT score (0-25): market cap liquidity
  const cap = r.market_cap || 0;
  const exit_score = cap > 1e12 ? 25 : cap > 1e11 ? 20 : cap > 1e10 ? 15 : cap > 1e9 ? 10 : 5;

  // VALUE score (0-25): P/E, profit margins, ROE
  const pe_score = r.pe_ratio && r.pe_ratio > 0 && r.pe_ratio < 15 ? 10 : r.pe_ratio && r.pe_ratio > 0 && r.pe_ratio < 25 ? 7 : r.pe_ratio && r.pe_ratio > 0 && r.pe_ratio < 40 ? 4 : 0;
  const margin_score = r.profit_margins > 0.2 ? 8 : r.profit_margins > 0.1 ? 5 : r.profit_margins > 0 ? 2 : 0;
  const roe_score = r.return_on_equity > 0.2 ? 7 : r.return_on_equity > 0.1 ? 4 : 2;
  const value_score = Math.min(pe_score + margin_score + roe_score, 25);

  const total = Math.max(0, Math.min(100, earn_score + lose_score + exit_score + value_score));
  const grade = toGrade(total);

  const risks = [];
  if (beta > 1.5) risks.push('High volatility — price swings significantly with market');
  if (r.pe_ratio > 40) risks.push('Expensive valuation — high P/E means limited margin of safety');
  if (r.total_debt > r.total_revenue && r.total_revenue > 0) risks.push('High debt load relative to annual revenue');
  if (r.profit_margins != null && r.profit_margins < 0) risks.push('Negative profit margins — company is operating at a loss');
  if (r.revenue_growth != null && r.revenue_growth < 0) risks.push('Declining revenue — business momentum is contracting');
  if (r.free_cashflow != null && r.free_cashflow < 0) risks.push('Negative free cash flow — net operational cash burn');
  if (cap > 0 && cap < 1e9) risks.push('Small cap profile — lower liquidity, higher bid-ask spreads');

  const opportunities = [];
  if (r.revenue_growth > 0.2) opportunities.push(`Strong top-line revenue growth at ${(Math.min(r.revenue_growth, 5) * 100).toFixed(1)}%`);
  if (normDy != null && normDy > 3) opportunities.push(`Attractive dividend cash yield of ${normDy.toFixed(1)}%`);
  if (r.return_on_equity > 0.2) opportunities.push(`High ROE of ${(Math.min(r.return_on_equity, 5) * 100).toFixed(1)}% — efficient management capital allocation`);
  if (r.pe_ratio && r.pe_ratio > 0 && r.pe_ratio < 15 && r.revenue_growth > 0.05) opportunities.push('Potentially undervalued relative to ongoing business growth');
  // Only cite the consensus when the average target is not below the price.
  const targetOk = !(r.target_mean_price > 0 && r.price > 0) || r.target_mean_price >= r.price;
  if (r.recommendation_mean && r.recommendation_mean < 2 && targetOk) opportunities.push('Analyst consensus rating is Buy or better');
  if (r.target_mean_price && r.price && r.target_mean_price > r.price * 1.15) opportunities.push(`Wall Street consensus price target ${((r.target_mean_price / r.price - 1) * 100).toFixed(0)}% above current market price`);

  return {
    total_score: total,
    grade,
    breakdown: { earn_score, lose_score, exit_score, value_score },
    earn_label: earn_score >= 18 ? 'High Growth' : earn_score >= 10 ? 'Moderate Growth' : 'Low Growth',
    lose_label: lose_score >= 20 ? 'Low Risk' : lose_score >= 12 ? 'Medium Risk' : 'High Risk',
    exit_label: exit_score >= 20 ? 'Very Liquid' : exit_score >= 15 ? 'Liquid' : exit_score >= 10 ? 'Moderate' : 'Illiquid',
    value_label: value_score >= 20 ? 'Strong Value' : value_score >= 12 ? 'Fair Value' : 'Expensive',
    risks,
    opportunities,
  };
}

export async function POST(req: NextRequest) {
  let body;
  try {
    body = await req.json();
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }
  const { ticker } = body;
  if (!ticker || typeof ticker !== 'string' || !ticker.trim()) {
    return NextResponse.json({ error: 'Valid ticker required' }, { status: 400 });
  }

  // Tickers are stored in upper case. An exact match uses the ticker index; a
  // case-insensitive one scans the whole table.
  const exactTicker = ticker.trim().toUpperCase();

  const { data: rows, error } = await supabase
    .from('asset_snapshots')
    .select('*')
    .eq('ticker', exactTicker)
    .eq('is_hidden', false)
    .not('ticker', 'like', 'BOND-%')
    .not('ticker', 'like', 'REIT-%')
    .not('ticker', 'like', 'COMM-%')
    .limit(10);

  const canonical = pickCanonicalAssetRow(rows);
  if (error || !canonical) return NextResponse.json({ error: 'Asset not found' }, { status: 404 });

  const normCls = normalizeAssetClass(canonical.asset_class);
  // market_cap in the table is in the listing's own currency; use the USD value.
  let enriched: Record<string, any> = { ...canonical, market_cap: canonical.market_cap_usd ?? null };

  // Enrich stocks/ETFs/REITs whose DB snapshot lacks fundamentals (e.g. Indian/global stocks),
  // AND refresh live price for non-bond assets so risk headers match live market quotes.
  const needsFundamentalEnrichment =
    (normCls === 'Stocks' || normCls === 'Funds' || normCls === 'REIT') &&
    (enriched.market_cap == null || (enriched.revenue_growth == null && enriched.pe_ratio == null));

  if (needsFundamentalEnrichment || normCls !== 'Bond') {
    try {
      const [quoteRes, summaryRes] = await Promise.allSettled([
        withTimeout(yf.quote(canonical.ticker)),
        needsFundamentalEnrichment
          ? withTimeout(yf.quoteSummary(canonical.ticker, { modules: ['price', 'assetProfile', 'financialData', 'defaultKeyStatistics', 'summaryDetail'] })
              .catch(() => yf.quoteSummary(canonical.ticker, { modules: ['financialData', 'defaultKeyStatistics', 'summaryDetail'] })))
          : Promise.resolve(null),
      ]);
      const rawQ: any = quoteRes.status === 'fulfilled' ? quoteRes.value : null;
      const q: any = Array.isArray(rawQ) ? rawQ[0] : rawQ;
      const qs: any = summaryRes.status === 'fulfilled' ? summaryRes.value : null;
      const priceMod = qs?.price;
      const profileMod = qs?.assetProfile;
      const fin = qs?.financialData;
      const stats = qs?.defaultKeyStatistics;
      const detail = qs?.summaryDetail;

      if (q || qs) {
        let livePrice = q?.regularMarketPrice ?? priceMod?.regularMarketPrice ?? enriched.price;
        const rawCurr = q?.currency || priceMod?.currency || fin?.financialCurrency || inferCurrency(canonical.ticker, canonical.asset_class);
        // Minor units (GBp, ILA, ZAc, USX) and live USD rates from the shared quote layer.
        const { currency: upperCurr, divisor } = normCurrency(rawCurr);
        const isMinor = divisor !== 1;
        const usdPerUnit = (await getUsdRates([upperCurr])).get(upperCurr) ?? null;

        if (isMinor && livePrice) {
          livePrice = livePrice / divisor;
        }
        const scalePenceQuote = (v: number | null | undefined) =>
          v != null && Number.isFinite(v) ? v / divisor : null;
        const dbWasPence =
          isMinor && enriched.price > 0 && livePrice > 0 && enriched.price / livePrice > 20;
        const scaleDbPrice = (v: number | null | undefined) =>
          v != null && Number.isFinite(v) ? (dbWasPence ? v / divisor : v) : null;

        const qHi52 = scalePenceQuote(q?.fiftyTwoWeekHigh ?? detail?.fiftyTwoWeekHigh);
        const qLo52 = scalePenceQuote(q?.fiftyTwoWeekLow ?? detail?.fiftyTwoWeekLow);
        const qMa50 = scalePenceQuote(q?.fiftyDayAverage);
        const qMa200 = scalePenceQuote(q?.twoHundredDayAverage);
        const qTargetMean = scalePenceQuote(fin?.targetMeanPrice);

        const revImpliedShares =
          fin?.totalRevenue > 0 && fin?.revenuePerShare > 0
            ? fin.totalRevenue / fin.revenuePerShare
            : null;
        const sharesOut =
          stats?.sharesOutstanding ??
          stats?.impliedSharesOutstanding ??
          q?.sharesOutstanding ??
          revImpliedShares;
        const evImpliedCap =
          stats?.enterpriseValue && stats.enterpriseValue > 0
            ? Math.max(0, stats.enterpriseValue - (fin?.totalDebt || 0) + (fin?.totalCash || 0))
            : null;
        // Yahoo returns marketCap in major units (GBP for London GBp quotes), while sharesOut * livePrice uses scaled GBP
        const rawCap =
          q?.marketCap ??
          priceMod?.marketCap ??
          detail?.marketCap ??
          (sharesOut && livePrice ? sharesOut * livePrice : null) ??
          evImpliedCap;

        // No live rate: keep the stored USD cap rather than guess a conversion.
        const usdCap = rawCap && rawCap > 0 && usdPerUnit ? Math.round(rawCap * usdPerUnit) : enriched.market_cap;

        enriched = {
          ...enriched,
          price: livePrice,
          sector: enriched.sector ?? profileMod?.sector ?? null,
          industry: enriched.industry ?? profileMod?.industry ?? null,
          market_cap: usdCap && usdCap > 0 ? usdCap : enriched.market_cap,
          pe_ratio: enriched.pe_ratio ?? q?.trailingPE ?? detail?.trailingPE ?? null,
          forward_pe: enriched.forward_pe ?? q?.forwardPE ?? detail?.forwardPE ?? null,
          beta: enriched.beta ?? q?.beta ?? stats?.beta ?? detail?.beta ?? null,
          dividend_yield: enriched.dividend_yield ?? (q?.trailingAnnualDividendYield != null ? q.trailingAnnualDividendYield * 100 : null),
          high_52_week: qHi52 && livePrice
            ? Math.max(qHi52, livePrice)
            : (scaleDbPrice(enriched.high_52_week) ?? qHi52 ?? null),
          low_52_week: qLo52 && qLo52 > 0 && livePrice > 0
            ? Math.min(qLo52, livePrice)
            : (scaleDbPrice(enriched.low_52_week) ?? qLo52 ?? null),
          ma_50_day: qMa50 ?? scaleDbPrice(enriched.ma_50_day) ?? null,
          ma_200_day: qMa200 ?? scaleDbPrice(enriched.ma_200_day) ?? null,
          revenue_growth: enriched.revenue_growth ?? fin?.revenueGrowth ?? null,
          earnings_growth: enriched.earnings_growth ?? fin?.earningsGrowth ?? null,
          profit_margins: enriched.profit_margins ?? fin?.profitMargins ?? null,
          return_on_equity: enriched.return_on_equity ?? fin?.returnOnEquity ?? null,
          total_revenue: enriched.total_revenue ?? fin?.totalRevenue ?? null,
          total_debt: enriched.total_debt ?? fin?.totalDebt ?? null,
          free_cashflow: enriched.free_cashflow ?? fin?.freeCashflow ?? null,
          recommendation_mean: enriched.recommendation_mean ?? fin?.recommendationMean ?? null,
          target_mean_price: qTargetMean ?? scaleDbPrice(enriched.target_mean_price) ?? null,
        };
      }
    } catch {
      // Keep snapshot data on Yahoo transient failure
    }
  }

  const normalizedAsset = {
    ...enriched,
    short_name: assetDisplayName(canonical),
    asset_class: normCls,
    sub_class: normCls === 'Stocks' ? classifyStockSubClass(canonical.asset_class, canonical.ticker) : undefined,
    dividend_yield: normalizeDividendYieldPct(enriched.dividend_yield, enriched.dividend_rate, enriched.price),
  };

  const score = scoreAsset(normalizedAsset);

  return NextResponse.json({ asset: normalizedAsset, score });
}
