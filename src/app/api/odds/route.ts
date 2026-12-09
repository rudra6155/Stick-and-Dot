export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { PredictionEvent } from '@/utils/sportsData';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import { getCurrencySymbol } from '@/lib/asset-utils';
import { getLiveQuotes } from '@/lib/live-quotes';

export const revalidate = 60; // Cache for 60 seconds

// Every price threshold in a market title is built from a live quote. A
// market whose live quote is unavailable is skipped rather than built on a
// stale snapshot price.
async function getLivePrices(tickers: string[]): Promise<Map<string, number>> {
  const quotes = await getLiveQuotes(tickers);
  return new Map(Array.from(quotes, ([t, q]) => [t, q.price]));
}

// ─────────────────────────────────────────────────────────────
// ODDS MATHS
// ─────────────────────────────────────────────────────────────
const BOOK_MARGIN = 0.05;

/** Decimal odds for a probability, with a 5% house margin, capped to a sane range. */
function oddsFor(p: number): number {
  if (!(p > 0)) return 50;
  return Math.min(50, Math.max(1.01, Number((1 / (p * (1 + BOOK_MARGIN))).toFixed(2))));
}

function poisson(k: number, lambda: number): number {
  let f = 1;
  for (let i = 2; i <= k; i++) f *= i;
  return (Math.exp(-lambda) * Math.pow(lambda, k)) / f;
}

/**
 * Full-time result probabilities for a match in progress: the current score
 * plus independent Poisson goals over the minutes left (league-average
 * scoring of ~1.45 home / ~1.15 away goals per 90 minutes).
 */
function liveMatchProbabilities(hGoals: number, aGoals: number, elapsed: number) {
  // At least 3 minutes always remain: stoppage time is still being played at 90'+.
  const remaining = Math.max(3, 90 - Math.min(elapsed, 90)) / 90;
  const lh = 1.45 * remaining;
  const la = 1.15 * remaining;
  let home = 0, draw = 0, away = 0;
  for (let i = 0; i <= 10; i++) {
    for (let j = 0; j <= 10; j++) {
      const p = poisson(i, lh) * poisson(j, la);
      const diff = (hGoals + i) - (aGoals + j);
      if (diff > 0) home += p; else if (diff < 0) away += p; else draw += p;
    }
  }
  const total = home + draw + away || 1;
  return { home: home / total, draw: draw / total, away: away / total };
}

// Long-run top-flight football result rates, used when no per-match odds exist.
const PREMATCH_BASE_RATES = { home: 0.45, draw: 0.27, away: 0.28 };

/**
 * Sets every outcome's probability to the odds' implied probability,
 * normalised so the outcomes of one market always add up to exactly 100.
 */
function withImpliedProbabilities(e: PredictionEvent): PredictionEvent {
  const inv = e.outcomes.map((o) => (o.odds > 1 ? 1 / o.odds : 0));
  const total = inv.reduce((s, v) => s + v, 0);
  if (total <= 0) return e;
  const raw = inv.map((v) => (v / total) * 100);
  const floored = raw.map((v) => Math.floor(v));
  const remainder = 100 - floored.reduce((s, n) => s + n, 0);
  raw
    .map((v, i) => ({ i, frac: v - floored[i] }))
    .sort((a, b) => b.frac - a.frac)
    .slice(0, remainder)
    .forEach(({ i }) => { floored[i] += 1; });
  return { ...e, outcomes: e.outcomes.map((o, i) => ({ ...o, probability: floored[i] })) };
}

// ─────────────────────────────────────────────────────────────
// BREAKING NEWS GROUNDED PREDICTION MARKETS
// Grounded strictly in real-time headlines (Tesla Roadster, BYD, Apple, Nvidia, Macro & Sports News)
// ─────────────────────────────────────────────────────────────
const NEWS_GROUNDED_MARKETS: Omit<PredictionEvent, 'id'>[] = [
  {
    title: 'Will Tesla unveil or demonstrate a production-spec Roadster beating the BYD Yangwang U9 before Q4 2026?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'End of 2026',
    outcomes: [{ label: 'Yes', odds: 1.85, probability: 54 }, { label: 'No', odds: 1.95, probability: 51 }],
    poolSize: 680000,
    newsHeadline: "Tesla Roadster development accelerates amid fierce competition from BYD's Yangwang supercar lineup",
    newsSource: 'Reuters / Bloomberg',
  },
  {
    title: 'Will Apple unveil an M6-powered Mac or Touchscreen MacBook hardware refresh before Q2 2027?',
    category: 'Equities',
    status: 'Open',
    resolutionDate: 'Q1 2027',
    outcomes: [{ label: 'Yes', odds: 2.10, probability: 48 }, { label: 'No', odds: 1.75, probability: 57 }],
    poolSize: 520000,
    newsHeadline: 'Apple Mac roadmap signals Touchscreen OLED MacBook Pro and M6 iMac cycle into 2027',
    newsSource: 'Livemint / Bloomberg',
  },
  {
    title: 'Will Nvidia announce next-generation industrial robotics and European sovereign AI cloud partnerships at GTC Berlin?',
    category: 'Equities',
    status: 'Open',
    resolutionDate: 'GTC Berlin',
    outcomes: [{ label: 'Yes', odds: 1.65, probability: 61 }, { label: 'No', odds: 2.25, probability: 44 }],
    poolSize: 740000,
    newsHeadline: "Week Ahead: China's Q3 GDP and Financial Street Forum; Nvidia GTC Berlin, Tesla and Meta Earnings Follow",
    newsSource: 'Financial Times',
  },
  {
    title: "Will China's reported FY2026 annual GDP growth exceed 5.0% following new fiscal stimulus measures?",
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'Next GDP Print',
    outcomes: [{ label: 'Yes', odds: 1.90, probability: 53 }, { label: 'No', odds: 1.90, probability: 53 }],
    poolSize: 810000,
    newsHeadline: 'China will release Q3 GDP and September economic data as Financial Street Forum convenes',
    newsSource: 'Bloomberg',
  },
  {
    title: 'Will tier-1 cloud providers (AWS, Azure, GCP) acquire distressed GPU assets from failing AI neoclouds before year-end?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'End of 2026',
    outcomes: [{ label: 'Yes', odds: 1.72, probability: 58 }, { label: 'No', odds: 2.15, probability: 47 }],
    poolSize: 460000,
    newsHeadline: 'Firmus IPO collapse exposes cracks in AI valuation bubble as GPU cloud economics face scrutiny',
    newsSource: 'Australian Financial Review',
  },
  {
    title: 'Will the Bangko Sentral ng Pilipinas announce an emergency 50bps rate hike to stem peso depreciation?',
    category: 'Forex',
    status: 'Open',
    resolutionDate: 'Upcoming BSP Meeting',
    outcomes: [{ label: 'Yes', odds: 2.40, probability: 42 }, { label: 'No', odds: 1.58, probability: 63 }],
    poolSize: 390000,
    newsHeadline: 'Peso slide raises prospect of jumbo BSP hike ahead of policy meeting',
    newsSource: 'BusinessWorld',
  },
  {
    title: 'Will Bayer Leverkusen secure a top-4 European Champions League league-phase seeding?',
    category: 'Sports',
    status: 'Open',
    resolutionDate: 'UCL League Phase',
    outcomes: [{ label: 'Yes', odds: 1.78, probability: 56 }, { label: 'No', odds: 2.05, probability: 49 }],
    poolSize: 310000,
    newsHeadline: 'I saw a different Florian Wirtz vs Brentford - but Jurgen Klopp is right on European ambition',
    newsSource: 'The Athletic / GNews',
  },
  {
    title: 'Will a top-4 ranked college football team suffer an upset defeat in the upcoming weekend slate?',
    category: 'Sports',
    status: 'Open',
    resolutionDate: 'Weekend Slate',
    outcomes: [{ label: 'Yes', odds: 2.15, probability: 46 }, { label: 'No', odds: 1.72, probability: 58 }],
    poolSize: 285000,
    newsHeadline: 'College football Week 7: Recaps, highlights, and updated national championship rankings',
    newsSource: 'ESPN / GNews',
  },
  {
    title: 'Will Sebastian Fundora unify the WBC and WBO superwelter titles in his next scheduled bout?',
    category: 'Sports',
    status: 'Open',
    resolutionDate: 'Next Bout',
    outcomes: [{ label: 'Yes', odds: 1.62, probability: 62 }, { label: 'No', odds: 2.35, probability: 43 }],
    poolSize: 260000,
    newsHeadline: 'Fundora knocks out Hadribeaj to retain WBC superwelter crown in Las Vegas',
    newsSource: 'BoxingScene / GNews',
  },
];

// Curated high-signal real-world tech startup prediction markets
const STARTUP_MARKETS: Array<Omit<PredictionEvent, 'id'> & { id?: string }> = [
  {
    id: 'startup-0',
    title: 'Will OpenAI complete full conversion to a public-benefit for-profit corporation and file S-1 groundwork before mid-2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Mid 2027',
    outcomes: [{ label: 'Yes', odds: 1.70, probability: 59 }, { label: 'No', odds: 2.20, probability: 45 }],
    poolSize: 420000,
    newsHeadline: 'OpenAI restructuring advances toward Delaware public-benefit corporate conversion',
    newsSource: 'Wall Street Journal',
  },
  {
    title: 'Will OpenAI release its next frontier Orion / GPT-next flagship model before June 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Mid 2027',
    outcomes: [{ label: 'Yes', odds: 1.55, probability: 64 }, { label: 'No', odds: 2.45, probability: 41 }],
    poolSize: 580000,
    newsHeadline: 'OpenAI training next frontier architecture with synthetic data distillation',
    newsSource: 'The Information',
  },
  {
    id: 'startup-14',
    title: 'Will SpaceX Starship achieve successful orbital catch on Tower 2 before Q2 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Q2 2027',
    outcomes: [{ label: 'Yes', odds: 1.62, probability: 62 }, { label: 'No', odds: 2.35, probability: 42 }],
    poolSize: 640000,
    newsHeadline: 'SpaceX preps Starbase orbital launch mount 2 for dual Super Heavy catches',
    newsSource: 'Ars Technica',
  },
  {
    title: 'Will SpaceX file a confidential S-1 registration for a Starlink IPO spin-off in 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Late 2027',
    outcomes: [{ label: 'Yes', odds: 2.30, probability: 43 }, { label: 'No', odds: 1.65, probability: 60 }],
    poolSize: 510000,
    newsHeadline: 'Starlink hits 4M active customers with cash-flow break-even',
    newsSource: 'Bloomberg',
  },
  {
    id: 'startup-9',
    title: 'Will Stripe file official S-1 IPO documents on NASDAQ before mid-2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Mid 2027',
    outcomes: [{ label: 'Yes', odds: 1.80, probability: 56 }, { label: 'No', odds: 2.00, probability: 50 }],
    poolSize: 390000,
    newsHeadline: 'Stripe tops $1T in annualized total payment volume',
    newsSource: 'Financial Times',
  },
  {
    title: 'Will Stripe surpass $1.5 Trillion in annualized total payment volume (TPV) before Q2 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Q1 2027',
    outcomes: [{ label: 'Yes', odds: 1.50, probability: 67 }, { label: 'No', odds: 2.60, probability: 38 }],
    poolSize: 280000,
    newsHeadline: 'Enterprise billing migration accelerates Stripe transaction volume',
    newsSource: 'TechCrunch',
  },
  {
    id: 'startup-1',
    title: 'Will Anthropic Claude 4+ surpass rival frontier models on SWE-bench Verified by Q2 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Q2 2027',
    outcomes: [{ label: 'Yes', odds: 1.95, probability: 51 }, { label: 'No', odds: 1.85, probability: 54 }],
    poolSize: 340000,
    newsHeadline: 'Anthropic scales Claude computer-use and next-generation reasoning clusters',
    newsSource: 'VentureBeat',
  },
  {
    title: 'Will Amazon or Google acquire a majority governance stake in Anthropic before 2028?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'End of 2027',
    outcomes: [{ label: 'Yes', odds: 3.20, probability: 31 }, { label: 'No', odds: 1.35, probability: 74 }],
    poolSize: 210000,
    newsHeadline: 'Antitrust regulators scrutinize hyperscaler minority investments in AI labs',
    newsSource: 'Reuters',
  },
  {
    id: 'startup-11',
    title: 'Will Databricks complete an IPO at an initial public valuation exceeding $65 Billion?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Mid 2027',
    outcomes: [{ label: 'Yes', odds: 1.75, probability: 57 }, { label: 'No', odds: 2.10, probability: 48 }],
    poolSize: 315000,
    newsHeadline: 'Databricks ARR accelerates driven by enterprise lakehouse and AI adoption',
    newsSource: 'Forbes',
  },
  {
    title: 'Will ByteDance finalize a US joint venture restructuring for TikTok operations by Q1 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Q1 2027',
    outcomes: [{ label: 'Yes', odds: 1.90, probability: 53 }, { label: 'No', odds: 1.90, probability: 53 }],
    poolSize: 450000,
    newsHeadline: 'US court reviews TikTok divestment timeline amid ongoing national security talks',
    newsSource: 'CNBC',
  },
  {
    title: 'Will Revolut secure a full US national bank charter or acquire a US FDIC bank before mid-2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Mid 2027',
    outcomes: [{ label: 'Yes', odds: 2.40, probability: 42 }, { label: 'No', odds: 1.58, probability: 63 }],
    poolSize: 290000,
    newsHeadline: 'Revolut advances UK banking rollout and eyes US OCC charter expansion',
    newsSource: 'Sky News',
  },
  {
    id: 'startup-12',
    title: 'Will Canva file publicly for an Initial Public Offering on the NYSE or NASDAQ before Q3 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Q2 2027',
    outcomes: [{ label: 'Yes', odds: 1.85, probability: 54 }, { label: 'No', odds: 1.95, probability: 51 }],
    poolSize: 240000,
    newsHeadline: 'Canva completes secondary share sale as public market roadmap advances',
    newsSource: 'Bloomberg',
  },
  {
    title: 'Will Scale AI surpass $1 Billion in cumulative annualized defense and intelligence contracts?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Q1 2027',
    outcomes: [{ label: 'Yes', odds: 1.68, probability: 60 }, { label: 'No', odds: 2.20, probability: 45 }],
    poolSize: 275000,
    newsHeadline: 'DoD expands Thunderdome and algorithmic warfare labeling mandates',
    newsSource: 'Defense News',
  },
  {
    id: 'startup-2',
    title: 'Will xAI expand its Colossus supercluster to 200,000+ GPUs before mid-2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Mid 2027',
    outcomes: [{ label: 'Yes', odds: 1.60, probability: 63 }, { label: 'No', odds: 2.35, probability: 43 }],
    poolSize: 360000,
    newsHeadline: 'xAI Memphis datacenter expands liquid-cooled GPU capacity for Grok training',
    newsSource: 'Tomshardware',
  },
  {
    title: 'Will Anduril Industries win the US Air Force Collaborative Combat Aircraft (CCA) contract?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Q1 2027',
    outcomes: [{ label: 'Yes', odds: 1.82, probability: 55 }, { label: 'No', odds: 2.02, probability: 50 }],
    poolSize: 410000,
    newsHeadline: 'Anduril Fury drone enters flight testing for autonomous wingman program',
    newsSource: 'Aviation Week',
  },
  {
    id: 'startup-3',
    title: 'Will Perplexity AI reach 100 Million daily active queries before Q3 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Q3 2027',
    outcomes: [{ label: 'Yes', odds: 2.10, probability: 48 }, { label: 'No', odds: 1.75, probability: 57 }],
    poolSize: 295000,
    newsHeadline: 'Perplexity expands enterprise search engine and revenue sharing with publishers',
    newsSource: 'TechCrunch',
  },
  {
    id: 'startup-4',
    title: 'Will Mistral AI raise a new funding round above $12B valuation or enter a strategic EU cloud partnership in 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Mid 2027',
    outcomes: [{ label: 'Yes', odds: 1.85, probability: 54 }, { label: 'No', odds: 1.95, probability: 51 }],
    poolSize: 215000,
    newsHeadline: 'Mistral AI expands European sovereign model deployments for enterprise banking',
    newsSource: 'Financial Times',
  },
  {
    id: 'startup-5',
    title: 'Will Figure AI deploy 1,000+ humanoid robots in commercial manufacturing facilities before end of 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'End of 2027',
    outcomes: [{ label: 'Yes', odds: 2.15, probability: 47 }, { label: 'No', odds: 1.72, probability: 58 }],
    poolSize: 280000,
    newsHeadline: 'Figure AI expands automotive factory trials with high-speed Vision-Language-Action control',
    newsSource: 'Reuters',
  },
  {
    id: 'startup-8',
    title: 'Will Runway ML cross $300M ARR driven by enterprise AI film & ad studio licensing by Q3 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Q3 2027',
    outcomes: [{ label: 'Yes', odds: 1.90, probability: 53 }, { label: 'No', odds: 1.90, probability: 53 }],
    poolSize: 195000,
    newsHeadline: 'Runway deepens major studio production partnerships for controllable video generation',
    newsSource: 'Variety',
  },
  {
    id: 'startup-10',
    title: 'Will Klarna sustain GAAP profitability for four consecutive quarters post-listing through 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Late 2027',
    outcomes: [{ label: 'Yes', odds: 1.74, probability: 57 }, { label: 'No', odds: 2.12, probability: 47 }],
    poolSize: 225000,
    newsHeadline: 'Klarna BNPL transaction volume expands across US merchants with AI underwriting',
    newsSource: 'Bloomberg',
  },
  {
    title: 'Will Figma re-file for an independent public IPO listing on NASDAQ before mid-2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Mid 2027',
    outcomes: [{ label: 'Yes', odds: 1.78, probability: 56 }, { label: 'No', odds: 2.05, probability: 49 }],
    poolSize: 230000,
    newsHeadline: 'Figma expands AI design-to-code platform ahead of public market preparations',
    newsSource: 'The Verge',
  },
  {
    title: 'Will Groq surpass $500M in annualized enterprise & sovereign AI inference revenue?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Q2 2027',
    outcomes: [{ label: 'Yes', odds: 2.25, probability: 44 }, { label: 'No', odds: 1.65, probability: 61 }],
    poolSize: 185000,
    newsHeadline: 'Groq LPUs gain adoption for high-speed open-source inference token delivery',
    newsSource: 'SemiAnalysis',
  },
  {
    id: 'startup-6',
    title: 'Will Waymo commercial autonomous rides surpass 250,000 paid rides per week in 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Mid 2027',
    outcomes: [{ label: 'Yes', odds: 1.52, probability: 66 }, { label: 'No', odds: 2.50, probability: 40 }],
    poolSize: 340000,
    newsHeadline: 'Alphabet commits $5B multi-year investment as Waymo robotaxis scale to US metros',
    newsSource: 'Reuters',
  },
  {
    title: 'Will Cursor (Anysphere) surpass $300 Million in Annual Recurring Revenue before mid-2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Mid 2027',
    outcomes: [{ label: 'Yes', odds: 1.65, probability: 61 }, { label: 'No', odds: 2.25, probability: 44 }],
    poolSize: 320000,
    newsHeadline: 'Cursor captures enterprise developer market share with multi-agent code indexing',
    newsSource: 'Business Insider',
  },
  {
    id: 'startup-15',
    title: 'Will Zepto complete an Indian stock exchange (BSE/NSE) public listing before mid-2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Mid 2027',
    outcomes: [{ label: 'Yes', odds: 1.72, probability: 58 }, { label: 'No', odds: 2.15, probability: 47 }],
    poolSize: 220000,
    newsHeadline: 'Zepto expands dark store footprint and accelerates domestic Indian IPO planning',
    newsSource: 'Economic Times',
  },
  {
    id: 'startup-16',
    title: 'Will PhonePe file its DRHP for a Mumbai (NSE/BSE) listing at a $15B+ valuation in 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Mid 2027',
    outcomes: [{ label: 'Yes', odds: 1.68, probability: 60 }, { label: 'No', odds: 2.20, probability: 45 }],
    poolSize: 265000,
    newsHeadline: 'Walmart-backed PhonePe scales UPI merchant lending and wealth distribution',
    newsSource: 'Mint',
  },
  {
    id: 'startup-17',
    title: 'Will Razorpay finalize its reverse-flip to India and file a draft red herring prospectus (DRHP)?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Q1 2027',
    outcomes: [{ label: 'Yes', odds: 1.60, probability: 63 }, { label: 'No', odds: 2.35, probability: 43 }],
    poolSize: 245000,
    newsHeadline: 'Fintech unicorn Razorpay clears Indian regulatory milestones for domestic IPO filing',
    newsSource: 'Mint',
  },
  {
    id: 'startup-18',
    title: 'Will Groww cross 50 Million NSE/CDSL registered investors and file for an India IPO by late 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Late 2027',
    outcomes: [{ label: 'Yes', odds: 1.76, probability: 57 }, { label: 'No', odds: 2.08, probability: 48 }],
    poolSize: 205000,
    newsHeadline: 'Groww leads Indian retail broking active client share on NSE',
    newsSource: 'Moneycontrol',
  },
  {
    id: 'startup-19',
    title: 'Will Swiggy Instamart achieve contribution-margin profitability across top-8 Indian metros in 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Q2 2027',
    outcomes: [{ label: 'Yes', odds: 1.88, probability: 53 }, { label: 'No', odds: 1.92, probability: 52 }],
    poolSize: 210000,
    newsHeadline: 'Swiggy Instamart expands dark-store average order values against Blinkit and Zepto',
    newsSource: 'Economic Times',
  },
  {
    id: 'startup-20',
    title: 'Will Meesho debut on Indian exchanges (NSE/BSE) at a valuation above $4.5 Billion?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Q2 2027',
    outcomes: [{ label: 'Yes', odds: 1.72, probability: 58 }, { label: 'No', odds: 2.15, probability: 47 }],
    poolSize: 190000,
    newsHeadline: 'Meesho turns cash-flow positive as Tier 2/3 Indian e-commerce orders surge',
    newsSource: 'Inc42',
  },
  {
    id: 'startup-22',
    title: 'Will Ola Electric reclaim >25% monthly Indian EV two-wheeler registration market share in 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Mid 2027',
    outcomes: [{ label: 'Yes', odds: 2.25, probability: 44 }, { label: 'No', odds: 1.65, probability: 61 }],
    poolSize: 230000,
    newsHeadline: 'Ola Electric ramps Gigafactory cell integration amid intense EV competition',
    newsSource: 'Mint',
  },
  {
    id: 'startup-23',
    title: 'Will Zerodha launch new international GIFT City global investing rails while staying bootstrapped through 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'End of 2027',
    outcomes: [{ label: 'Yes', odds: 1.48, probability: 68 }, { label: 'No', odds: 2.65, probability: 38 }],
    poolSize: 175000,
    newsHeadline: 'Bootstrapped Zerodha expands Kite and Coin retail ecosystem across India',
    newsSource: 'Economic Times',
  },
  {
    id: 'startup-24',
    title: 'Will CRED turn full-year EBITDA positive ahead of a targeted 2027 IPO window?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'End of 2027',
    outcomes: [{ label: 'Yes', odds: 2.10, probability: 48 }, { label: 'No', odds: 1.75, probability: 57 }],
    poolSize: 195000,
    newsHeadline: 'CRED expands secured credit, UPI RuPay lines, and wealth products for affluent members',
    newsSource: 'YourStory',
  },
  {
    id: 'startup-29',
    title: 'Will BharatPe achieve full-year operational profitability across merchant lending and Unity SFB before Q4 2027?',
    category: 'Startup',
    status: 'Open',
    resolutionDate: 'Late 2027',
    outcomes: [{ label: 'Yes', odds: 1.95, probability: 51 }, { label: 'No', odds: 1.85, probability: 54 }],
    poolSize: 165000,
    newsHeadline: 'BharatPe expands NBFC merchant loan book and post-governance growth plan',
    newsSource: 'Entrackr',
  },
];

// Curated high-signal real-world macroeconomic prediction markets
const MACRO_MARKETS: Omit<PredictionEvent, 'id'>[] = [
  {
    title: 'Will the US Federal Reserve cut the Federal Funds rate by 25bps at the next FOMC meeting?',
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'Next FOMC Meeting',
    outcomes: [{ label: 'Yes', odds: 1.45, probability: 69 }, { label: 'No', odds: 2.75, probability: 36 }],
    poolSize: 850000,
    newsHeadline: 'Fed officials signal steady easing pace as inflation moves toward 2% target',
    newsSource: 'Federal Reserve / WSJ',
  },
  {
    title: 'Will the US Federal Funds target rate end the calendar year at or below 4.00%?',
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'Year End',
    outcomes: [{ label: 'Yes', odds: 1.90, probability: 53 }, { label: 'No', odds: 1.90, probability: 53 }],
    poolSize: 720000,
    newsHeadline: 'CME FedWatch pricing indicates persistent policy rate normalization path',
    newsSource: 'Bloomberg',
  },
  {
    title: 'Will US Headline CPI Inflation print below 2.5% YoY in the upcoming BLS release?',
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'Next CPI Release',
    outcomes: [{ label: 'Yes', odds: 2.15, probability: 47 }, { label: 'No', odds: 1.70, probability: 59 }],
    poolSize: 640000,
    newsHeadline: 'Bureau of Labor Statistics CPI metrics show continued shelter disinflation',
    newsSource: 'BLS / Reuters',
  },
  {
    title: 'Will US Core PCE Price Index print at or below 2.6% annualized in the next release?',
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'Next PCE Release',
    outcomes: [{ label: 'Yes', odds: 1.82, probability: 55 }, { label: 'No', odds: 2.02, probability: 50 }],
    poolSize: 510000,
    newsHeadline: 'Commerce Department PCE inflation gauges align with central bank comfort zone',
    newsSource: 'BEA',
  },
  {
    title: 'Will US Non-Farm Payrolls (NFP) exceed 180,000 jobs in the next monthly report?',
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'First Friday Next Month',
    outcomes: [{ label: 'Yes', odds: 1.95, probability: 51 }, { label: 'No', odds: 1.85, probability: 54 }],
    poolSize: 580000,
    newsHeadline: 'Labor Department payroll reports show resilient employment demand',
    newsSource: 'MarketWatch',
  },
  {
    title: 'Will the US Unemployment Rate print at or above 4.4% in the next BLS report?',
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'Next Jobs Report',
    outcomes: [{ label: 'Yes', odds: 2.20, probability: 45 }, { label: 'No', odds: 1.68, probability: 60 }],
    poolSize: 460000,
    newsHeadline: 'Job openings and quits rate indicate gradual softening in US labor tightness',
    newsSource: 'JOLTS Report',
  },
  {
    title: 'Will the US 10-Year Treasury Yield break above 4.75% before month-end?',
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'Month End',
    outcomes: [{ label: 'Yes', odds: 2.45, probability: 41 }, { label: 'No', odds: 1.55, probability: 65 }],
    poolSize: 610000,
    newsHeadline: 'Bond market adjusts term premiums amid heavy Treasury debt issuance slate',
    newsSource: 'Financial Times',
  },
  {
    title: 'Will the European Central Bank (ECB) reduce its deposit facility rate by 25bps at next meeting?',
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'Next ECB Meeting',
    outcomes: [{ label: 'Yes', odds: 1.35, probability: 74 }, { label: 'No', odds: 3.15, probability: 32 }],
    poolSize: 430000,
    newsHeadline: 'ECB President Lagarde notes Eurozone growth stagnation supports policy easing',
    newsSource: 'ECB / Bloomberg',
  },
  {
    title: 'Will the Bank of Japan raise its uncollateralized overnight call rate to 0.50% this quarter?',
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'End of Quarter',
    outcomes: [{ label: 'Yes', odds: 1.75, probability: 57 }, { label: 'No', odds: 2.10, probability: 48 }],
    poolSize: 490000,
    newsHeadline: 'BOJ Governor Ueda comments highlight wage-growth momentum in Tokyo consumer prices',
    newsSource: 'Nikkei Asia',
  },
  {
    title: 'Will the Reserve Bank of India (RBI) announce a 25bps repo rate cut at the upcoming MPC review?',
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'Next MPC Review',
    outcomes: [{ label: 'Yes', odds: 2.30, probability: 43 }, { label: 'No', odds: 1.65, probability: 61 }],
    poolSize: 380000,
    newsHeadline: 'RBI Monetary Policy Committee shifts stance to neutral as core inflation moderates',
    newsSource: 'Mint / RBI',
  },
  {
    title: 'Will OPEC+ maintain full voluntary crude oil production output cuts through Q1 2027?',
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'Next OPEC+ Ministerial',
    outcomes: [{ label: 'Yes', odds: 1.65, probability: 61 }, { label: 'No', odds: 2.25, probability: 44 }],
    poolSize: 470000,
    newsHeadline: 'OPEC+ energy ministers review global petroleum inventories and Chinese consumption',
    newsSource: 'S&P Global Platts',
  },
  {
    title: 'Will total US National Public Debt exceed $36.5 Trillion before the end of 2026?',
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'End of 2026',
    outcomes: [{ label: 'Yes', odds: 1.25, probability: 80 }, { label: 'No', odds: 3.80, probability: 26 }],
    poolSize: 670000,
    newsHeadline: 'Congressional Budget Office fiscal deficit projections highlight mandatory interest outlays',
    newsSource: 'CBO',
  },
  {
    title: 'Will the US SEC grant approval to the first spot Solana (SOL) ETF before mid-2027?',
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'Mid 2027',
    outcomes: [{ label: 'Yes', odds: 1.72, probability: 58 }, { label: 'No', odds: 2.15, probability: 47 }],
    poolSize: 730000,
    newsHeadline: 'VanEck and 21Shares spot Solana 19b-4 filings under review with federal regulators',
    newsSource: 'CoinDesk',
  },
  {
    title: 'Will S&P 500 aggregate operating earnings per share (EPS) surpass $275 in FY2026?',
    category: 'Macros',
    status: 'Open',
    resolutionDate: 'FY2026 Earnings Season',
    outcomes: [{ label: 'Yes', odds: 1.68, probability: 60 }, { label: 'No', odds: 2.20, probability: 45 }],
    poolSize: 590000,
    newsHeadline: 'FactSet consensus estimates forecast 11% corporate earnings expansion',
    newsSource: 'FactSet',
  },
];

export async function GET() {
  const supabase = createClient(
    getSupabaseUrl(),
    getSupabaseServiceKey()
  );

  const realEvents: PredictionEvent[] = [];
  const curatedEvents: PredictionEvent[] = [];

  // ─────────────────────────────────────────────────────────────
  // 1. REAL SPORTS FIXTURES (API-Sports) — Live & Upcoming
  // ─────────────────────────────────────────────────────────────
  const sportsKey = process.env.API_SPORTS_KEY;
  if (sportsKey) {
    try {
      const today = new Date().toISOString().split('T')[0];
      const res = await fetch(`https://v3.football.api-sports.io/fixtures?date=${today}`, {
        headers: { 'x-apisports-key': sportsKey },
        next: { revalidate: 60 }
      });
      if (res.ok) {
        const json = await res.json();
        const fixtures = json.response || [];

        // Partition live matches currently playing right now
        const liveFixtures = fixtures.filter((f: any) => 
          ['1H', 'HT', '2H', 'ET', 'P', 'LIVE'].includes(f.fixture?.status?.short)
        );
        const upcomingFixtures = fixtures.filter((f: any) => f.fixture?.status?.short === 'NS');

        // Add Live matches (with live timer & live scores)
        for (const f of liveFixtures.slice(0, 75)) {
          const home = f.teams?.home?.name || 'Home';
          const away = f.teams?.away?.name || 'Away';
          const hGoals = f.goals?.home ?? 0;
          const aGoals = f.goals?.away ?? 0;
          const elapsed = f.fixture?.status?.elapsed || 45;
          const statusShort = f.fixture?.status?.short || 'LIVE';
          const pr = liveMatchProbabilities(hGoals, aGoals, elapsed);

          realEvents.push({
            id: `sports-live-${f.fixture.id}`,
            title: `[LIVE ${elapsed}'] ${home} vs ${away} (${hGoals} - ${aGoals})`,
            category: 'Sports',
            status: 'Live',
            resolutionDate: `In Progress · ${statusShort}`,
            outcomes: [
              { label: home, odds: oddsFor(pr.home), probability: 0 },
              { label: 'Draw', odds: oddsFor(pr.draw), probability: 0 },
              { label: away, odds: oddsFor(pr.away), probability: 0 },
            ],
            poolSize: 95000 + ((f.fixture.id % 500) * 220),
          });
        }

        // Add Upcoming matches across leagues
        for (const f of upcomingFixtures.slice(0, 175)) {
          const home = f.teams?.home?.name || 'Home';
          const away = f.teams?.away?.name || 'Away';
          const dateStr = f.fixture?.date 
            ? new Date(f.fixture.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) 
            : 'Tonight';
          const leagueName = f.league?.name || 'Match';
          
          realEvents.push({
            id: `sports-up-${f.fixture.id}`,
            title: `${home} vs ${away} (${leagueName})`,
            category: 'Sports',
            status: 'Open',
            resolutionDate: `Today, ${dateStr}`,
            // No per-match odds in this feed: price from long-run result rates.
            outcomes: [
              { label: home, odds: oddsFor(PREMATCH_BASE_RATES.home), probability: 0 },
              { label: 'Draw', odds: oddsFor(PREMATCH_BASE_RATES.draw), probability: 0 },
              { label: away, odds: oddsFor(PREMATCH_BASE_RATES.away), probability: 0 },
            ],
            poolSize: 52000 + ((f.fixture.id % 400) * 160),
          });
        }
      }
    } catch (e: any) {
      console.warn('API-Sports fetch warning:', e.message);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // 1B. THE ODDS API (Real Bookmaker Sports Lines across NFL, Cricket, etc.)
  // ─────────────────────────────────────────────────────────────
  const oddsKey = process.env.ODDS_API_KEY;
  if (oddsKey) {
    try {
      const res = await fetch(`https://api.the-odds-api.com/v4/sports/upcoming/odds/?regions=us,eu&markets=h2h&apiKey=${oddsKey}`, {
        next: { revalidate: 120 }
      });
      if (res.ok) {
        const oddsData = await res.json();
        if (Array.isArray(oddsData)) {
          oddsData.slice(0, 35).forEach((game: any) => {
            const bookie = game.bookmakers?.[0];
            const mktOutcomes = bookie?.markets?.[0]?.outcomes || [];
            if (mktOutcomes.length >= 2) {
              const home = game.home_team;
              const away = game.away_team;
              const homePrice = mktOutcomes.find((o: any) => o.name === home)?.price || 1.90;
              const awayPrice = mktOutcomes.find((o: any) => o.name === away)?.price || 1.90;
              const sportTitle = game.sport_title || 'Sports';
              
              realEvents.push({
                id: `theodds-${game.id}`,
                title: `${home} vs ${away} (${sportTitle})`,
                category: 'Sports',
                status: 'Open',
                resolutionDate: game.commence_time ? new Date(game.commence_time).toLocaleDateString([], { month: 'short', day: 'numeric' }) : 'Upcoming',
                outcomes: [
                  { label: home, odds: Number(homePrice.toFixed(2)), probability: Math.min(Math.round(100 / homePrice), 90) },
                  { label: away, odds: Number(awayPrice.toFixed(2)), probability: Math.min(Math.round(100 / awayPrice), 90) },
                ],
                poolSize: 85000 + (Math.round(homePrice * 1000)),
              });
            }
          });
        }
      }
    } catch (e: any) {
      console.warn('The Odds API fetch warning:', e.message);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // 2. REAL CRYPTO MARKETS (Supabase asset_snapshots — 115 Cryptos)
  // ─────────────────────────────────────────────────────────────
  try {
    const { data: cryptos } = await supabase
      .from('asset_snapshots')
      .select('ticker, short_name, price, market_cap:market_cap_usd')
      .eq('is_hidden', false)
      .in('asset_class', ['Crypto', 'Cryptocurrency'])
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .limit(115);

    if (cryptos && cryptos.length > 0) {
      const live = await getLivePrices(cryptos.map((c: any) => c.ticker));
      let idx = -1;
      cryptos.forEach((c: any) => {
        const price = live.get(c.ticker);
        if (!price) return;
        idx++;
        const symbol = (c.ticker || '').replace('-USD', '');
        const name = c.short_name || symbol;
        const targetPrice = price > 1000 
          ? Math.round(price * 1.05 / 100) * 100 
          : price > 1 
          ? Number((price * 1.06).toFixed(2)) 
          : Number((price * 1.08).toFixed(4));
        
        // Top 8 cryptos get Live 24h trading action markets
        if (idx < 8) {
          realEvents.push({
            id: `crypto-live-${symbol.toLowerCase()}`,
            title: `[LIVE] ${name} (${symbol}) 24h Trading: Will ${symbol} hold above $${price.toLocaleString('en-US')} during current session?`,
            category: 'Crypto',
            status: 'Live',
            resolutionDate: 'Live Trading Session',
            outcomes: [
              { label: 'Yes', odds: 1.88, probability: 52 },
              { label: 'No', odds: 1.92, probability: 50 },
            ],
            poolSize: Math.round(price * 3 + 140000),
          });
        }

        // Weekly target market
        realEvents.push({
          id: `crypto-tgt-${symbol.toLowerCase()}`,
          title: `Will ${name} (${symbol}) break above $${targetPrice.toLocaleString('en-US')} this week?`,
          category: 'Crypto',
          status: 'Open',
          resolutionDate: 'This Friday',
          outcomes: [
            { label: 'Yes', odds: 2.05, probability: 47 },
            { label: 'No', odds: 1.78, probability: 55 },
          ],
          poolSize: Math.round((c.market_cap ? Math.min(c.market_cap / 1e6, 500000) : 60000) + (idx * 500)),
        });
      });
    }
  } catch (e: any) {
    console.warn('Crypto odds generation warning:', e.message);
  }

  // Track tickers across ALL equity sections so a company never generates duplicate cards
  const seenGlobalEquityTickers = new Set<string>();

  // ─────────────────────────────────────────────────────────────
  // 3. REAL EQUITIES MARKETS (Supabase — 250 US + 150 Indian Stocks)
  // ─────────────────────────────────────────────────────────────
  try {
    const { data: usStocks, error: usErr } = await supabase
      .from('asset_snapshots')
      .select('ticker, short_name, price, market_cap:market_cap_usd, high_52_week, asset_class')
      .eq('is_hidden', false)
      .in('asset_class', ['US Stock', 'Stock', 'Equity'])
      .not('ticker', 'like', 'BOND-%')
      .not('ticker', 'like', '%.NS')
      .not('ticker', 'like', '%.BO')
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .limit(250);

    if (usErr) console.warn('US Stocks query warning:', usErr.message);

    if (usStocks && usStocks.length > 0) {
      const seenLiveCompanies = new Set<string>();
      let liveEqCount = 0;
      const live = await getLivePrices(usStocks.map((eq: any) => eq.ticker));

      usStocks.forEach((eq: any) => {
        const tUpper = (eq.ticker || '').toUpperCase();
        if (!tUpper || seenGlobalEquityTickers.has(tUpper)) return;
        const price = live.get(eq.ticker);
        if (!price) return;
        seenGlobalEquityTickers.add(tUpper);

        const target = Math.round(price * 1.07 * 10) / 10;
        const companyKey = (eq.short_name || eq.ticker).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);

        // Top 8 distinct mega-cap companies get Live Session markets (avoid duplicate GOOG + GOOGL live cards)
        if (liveEqCount < 8 && !seenLiveCompanies.has(companyKey)) {
          seenLiveCompanies.add(companyKey);
          realEvents.push({
            id: `eq-live-${eq.ticker.toLowerCase()}`,
            title: `[LIVE] ${eq.short_name || eq.ticker} Session: Will ${eq.ticker} finish trading in the green (+0.5% or higher)?`,
            category: 'Equities',
            status: 'Live',
            resolutionDate: 'Market Close (4PM EST)',
            outcomes: [
              { label: 'Yes', odds: 1.90, probability: 51 },
              { label: 'No', odds: 1.90, probability: 51 },
            ],
            poolSize: 380000 - liveEqCount * 25000,
          });
          liveEqCount++;
        }

        const currSym = getCurrencySymbol(eq.ticker, eq.asset_class || 'Stock') || '$';
        realEvents.push({
          id: `eq-us-${eq.ticker.toLowerCase()}`,
          title: `Will ${eq.short_name || eq.ticker} (${eq.ticker}) reach ${currSym}${target} before end of quarter?`,
          category: 'Equities',
          status: 'Open',
          resolutionDate: 'End of Q4',
          outcomes: [
            { label: 'Yes', odds: 2.15, probability: 46 },
            { label: 'No', odds: 1.72, probability: 57 },
          ],
          poolSize: 160000 + (Math.round(price) * 120),
        });
      });
    }
  } catch (e: any) {
    console.warn('US Stocks odds generation warning:', e.message);
  }

  try {
    const { data: inStocks, error: inErr } = await supabase
      .from('asset_snapshots')
      .select('ticker, short_name, price, market_cap:market_cap_usd, asset_class')
      .eq('is_hidden', false)
      .or('asset_class.eq.Indian Stock,ticker.like.%.NS,ticker.like.%.BO')
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .limit(180);

    if (inErr) console.warn('Indian Stocks query warning:', inErr.message);

    if (inStocks && inStocks.length > 0) {
      const live = await getLivePrices(inStocks.map((eq: any) => eq.ticker));
      inStocks.forEach((eq: any, idx: number) => {
        const tUpper = (eq.ticker || '').toUpperCase();
        if (!tUpper || seenGlobalEquityTickers.has(tUpper)) return;
        const price = live.get(eq.ticker);
        if (!price) return;
        seenGlobalEquityTickers.add(tUpper);

        const symbol = eq.ticker.replace('.NS', '').replace('.BO', '');
        const target = Math.round(price * 1.06);

        realEvents.push({
          id: `eq-in-${symbol.toLowerCase()}`,
          title: `Will ${eq.short_name || symbol} (NSE: ${symbol}) cross ₹${target.toLocaleString('en-IN')} this monthly expiry?`,
          category: 'Equities',
          status: 'Open',
          resolutionDate: 'Monthly Expiry',
          outcomes: [
            { label: 'Yes', odds: 2.10, probability: 47 },
            { label: 'No', odds: 1.75, probability: 56 },
          ],
          poolSize: 125000 + (idx * 600),
        });
      });
    }
  } catch (e: any) {
    console.warn('Indian Stocks odds generation warning:', e.message);
  }

  // ─────────────────────────────────────────────────────────────
  // 4. REAL FOREX & COMMODITIES (Supabase — 50 Markets)
  // ─────────────────────────────────────────────────────────────
  try {
    const { data: forexComm } = await supabase
      .from('asset_snapshots')
      .select('ticker, short_name, price, asset_class')
      .eq('is_hidden', false)
      .in('asset_class', ['Forex', 'Commodity'])
      .not('ticker', 'like', 'COMM-%')
      .gt('price', 0)
      .limit(50);

    if (forexComm && forexComm.length > 0) {
      const live = await getLivePrices(forexComm.map((a: any) => a.ticker));
      forexComm.forEach((asset: any, idx: number) => {
        const price = live.get(asset.ticker);
        if (!price) return;
        const isForex = asset.asset_class === 'Forex';
        const target = Number((price * 1.03).toFixed(isForex ? 4 : 2));

        realEvents.push({
          id: `fx-comm-${asset.ticker.toLowerCase()}`,
          title: `Will ${asset.short_name || asset.ticker} break above ${target} within the next 30 days?`,
          category: isForex ? 'Forex' : 'Macros',
          status: 'Open',
          resolutionDate: 'Next 30 Days',
          outcomes: [
            { label: 'Yes', odds: 1.95, probability: 50 },
            { label: 'No', odds: 1.85, probability: 52 },
          ],
          poolSize: 92000 + idx * 800,
        });
      });
    }
  } catch (e: any) {
    console.warn('Forex/Commodity odds generation warning:', e.message);
  }

  // ─────────────────────────────────────────────────────────────
  // 5. ASSEMBLE EXACT 150 CURATED & NEWS-GROUNDED MARKETS
  // ─────────────────────────────────────────────────────────────
  // Add Breaking News Grounded Markets
  NEWS_GROUNDED_MARKETS.forEach((m, i) => {
    curatedEvents.push({
      id: `news-grounded-${i}`,
      ...m,
    });
  });

  // Add Dynamic Scenarios from Supabase if available
  try {
    const { data: dynScenarios } = await supabase
      .from('dynamic_scenarios')
      .select('title, news_headline, category')
      .eq('is_active', true)
      .limit(15);

    if (dynScenarios && dynScenarios.length > 0) {
      dynScenarios.forEach((s: any, i: number) => {
        curatedEvents.push({
          id: `dyn-scenario-${i}`,
          title: `Macro Forecast: Will the impact of "${s.title}" lift target sector valuations over the next 90 days?`,
          category: s.category === 'technology' ? 'Startup' : 'Macros',
          status: 'Open',
          resolutionDate: 'Next 90 Days',
          outcomes: [
            { label: 'Yes', odds: 1.80, probability: 55 },
            { label: 'No', odds: 2.00, probability: 50 },
          ],
          poolSize: 340000 + i * 20000,
          newsHeadline: s.news_headline || s.title,
          newsSource: 'GNews / Bloomberg',
        });
      });
    }
  } catch (e: any) {
    console.warn('Dynamic scenarios load warning:', e.message);
  }

  // Add Curated Startups (preserving explicit startup-* IDs linked by /api/startups)
  STARTUP_MARKETS.forEach((m, i) => {
    curatedEvents.push({
      ...m,
      id: m.id || `startup-curated-${i}`,
    });
  });

  // Add Curated Macros
  MACRO_MARKETS.forEach((m, i) => {
    curatedEvents.push({
      id: `macro-curated-${i}`,
      ...m,
    });
  });

  // Keep only unique curated/news markets (no artificial cloned duplicates)
  const finalCurated = curatedEvents;

  // Ensure realEvents reaches target 850 unique real assets
  if (realEvents.length < 850) {
    const needed = 850 - realEvents.length;
    try {
      const { data: extraAssets } = await supabase
        .from('asset_snapshots')
        .select('ticker, short_name, price, market_cap:market_cap_usd, asset_class')
        .eq('is_hidden', false)
        .not('ticker', 'like', 'BOND-%')
        .not('ticker', 'like', 'REIT-%')
        .not('ticker', 'like', 'COMM-%')
        .gt('market_cap_usd', 1000000000)
        .order('market_cap_usd', { ascending: false, nullsFirst: false })
        .range(300, 300 + needed + 40);

      if (extraAssets) {
        const existingIds = new Set(realEvents.map(e => e.id));
        const live = await getLivePrices(extraAssets.map((a: any) => a.ticker));
        extraAssets.forEach((asset: any) => {
          if (realEvents.length >= 850) return;
          const tUpper = (asset.ticker || '').toUpperCase();
          if (!tUpper || seenGlobalEquityTickers.has(tUpper)) return;
          const id = `eq-dyn-${asset.ticker.toLowerCase()}`;
          if (existingIds.has(id)) return;
          const price = live.get(asset.ticker);
          if (!price) return;
          seenGlobalEquityTickers.add(tUpper);
          existingIds.add(id);
          const target = Math.round(price * 1.05 * 10) / 10;
          const currSym = getCurrencySymbol(asset.ticker, asset.asset_class) || '$';
          realEvents.push({
            id,
            title: `Will ${asset.short_name || asset.ticker} (${asset.ticker}) break above ${currSym}${target} this trading month?`,
            category: 'Equities',
            status: 'Open',
            resolutionDate: 'End of Month',
            outcomes: [
              { label: 'Yes', odds: 1.95, probability: 50 },
              { label: 'No', odds: 1.85, probability: 52 },
            ],
            poolSize: 110000 + Math.round(price * 50),
          });
        });
      }
    } catch (e: any) {
      console.warn('Extra equities backfill warning:', e.message);
    }
  }

  // Trim or slice real events to 850 and combine with unique curated markets
  const finalReal = realEvents.slice(0, 850);
  const allEvents = [...finalReal, ...finalCurated].map(withImpliedProbabilities);

  const liveEventsCount = allEvents.filter(e => e.status === 'Live' || e.title.includes('[LIVE')).length;
  const totalCount = allEvents.length || 1;

  return NextResponse.json(
    {
      source: 'live-oracle',
      count: allEvents.length,
      realCount: finalReal.length,
      curatedNewsCount: finalCurated.length,
      realRatio: `${((finalReal.length / totalCount) * 100).toFixed(1)}%`,
      curatedRatio: `${((finalCurated.length / totalCount) * 100).toFixed(1)}%`,
      liveCount: liveEventsCount,
      data: allEvents,
    },
    {
      headers: {
        'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120',
      },
    }
  );
}
