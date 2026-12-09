import { createClient } from '@supabase/supabase-js';
import Groq from 'groq-sdk';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import {
  classifyStockSubClass,
  deduplicateAssetRows,
  getCurrencySymbol,
  normalizeAssetClass,
} from '@/lib/asset-utils';

const SYNC_COOLDOWN_MS = 20 * 60 * 1000; // 20 minutes cooldown for user-triggered syncs
const MAX_ACTIVE_SCENARIOS = 18;

export interface SyncResult {
  synced: boolean;
  cooldown?: boolean;
  cooldownRemainingMin?: number;
  count: number;
  headlines_used: number;
  source?: string;
  scenarios?: any[];
  error?: string;
}

function getAdminClient() {
  return createClient(getSupabaseUrl(), getSupabaseServiceKey());
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchGoogleNewsHeadlines(): Promise<string[]> {
  const feeds = [
    { tag: 'BUSINESS', url: 'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-US&gl=US&ceid=US:en' },
    { tag: 'TECH', url: 'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=en-US&gl=US&ceid=US:en' },
    { tag: 'WORLD', url: 'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-US&gl=US&ceid=US:en' },
    { tag: 'INDIA_BIZ', url: 'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-IN&gl=IN&ceid=IN:en' },
  ];

  const settled = await Promise.allSettled(
    feeds.map(async (f) => {
      const res = await fetch(f.url, {
        signal: AbortSignal.timeout(4500),
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FinHubBot/1.0)' },
        cache: 'no-store',
      });
      if (!res.ok) return [] as string[];
      const xml = await res.text();
      const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
      return items.slice(0, 7).map((item) => {
        const titleMatch = item.match(/<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>|<title>([\s\S]*?)<\/title>/);
        const pubMatch = item.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
        const title = decodeXmlEntities(titleMatch?.[1] || titleMatch?.[2] || '');
        const pub = pubMatch?.[1] ? new Date(pubMatch[1]).toUTCString() : '';
        return title ? `[${f.tag}] ${title}${pub ? ` (${pub})` : ''}` : '';
      }).filter(Boolean);
    })
  );

  const out: string[] = [];
  for (const r of settled) {
    if (r.status === 'fulfilled') out.push(...r.value);
  }
  return out;
}

/**
 * Fetches live headlines via a single GNews top-headlines request (respecting
 * GNews's 1 req/s rate limit cleanly) IN PARALLEL with Google News RSS feeds.
 */
async function fetchHeadlines(): Promise<{ headlines: string[]; source: string }> {
  const apiKey = process.env.GNEWS_API_KEY;

  const gnewsPromise: Promise<string[]> = apiKey
    ? fetch(
        `https://gnews.io/api/v4/top-headlines?category=business&lang=en&max=10&apikey=${apiKey}`,
        { signal: AbortSignal.timeout(4500), cache: 'no-store' }
      )
        .then(async (res) => {
          if (!res.ok) return [] as string[];
          const data = await res.json();
          if (!Array.isArray(data.articles)) return [] as string[];
          return data.articles.map((a: any) => {
            const desc = a.description ? ` — ${String(a.description).slice(0, 140)}` : '';
            const pub = a.publishedAt ? ` (${String(a.publishedAt).slice(0, 16)} UTC)` : '';
            return `[GNEWS] ${a.title}${desc}${pub}`;
          });
        })
        .catch(() => [] as string[])
    : Promise.resolve([] as string[]);

  const [gnewsHeadlines, rssHeadlines] = await Promise.all([
    gnewsPromise,
    fetchGoogleNewsHeadlines(),
  ]);

  const seenTitle = new Set<string>();
  const combined: string[] = [];
  for (const h of [...gnewsHeadlines, ...rssHeadlines]) {
    const key = h.replace(/^\[[^\]]+\]\s*/, '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40);
    if (!key || seenTitle.has(key)) continue;
    seenTitle.add(key);
    combined.push(h);
  }

  return {
    headlines: combined.slice(0, 32),
    source:
      gnewsHeadlines.length > 0 && rssHeadlines.length > 0
        ? 'gnews+rss'
        : gnewsHeadlines.length > 0
        ? 'gnews'
        : 'google-news-rss',
  };
}

/** Loads a diverse, liquid global ticker universe for LLM scenario grounding. */
async function fetchAvailableTickers(supabase: ReturnType<typeof getAdminClient>): Promise<string> {
  const MARQUEE_GLOBAL = [
    'RELIANCE.NS', 'TCS.NS', 'HDFCBANK.NS', 'ICICIBANK.NS', 'INFY.NS', 'BHARTIARTL.NS', 'SBIN.NS',
    'TSM', '2330.TW', '7203.T', '6758.T', '005930.KS', 'ASML', 'SAP.DE', 'MC.PA',
    'GC=F', 'SI=F', 'CL=F', '^GSPC', '^IXIC', '^NSEI',
    'SPY', 'QQQ', 'SMH', 'GLD', 'TLT', 'SHY', 'INDA', 'XLE', 'ITA',
  ];
  const [usRes, marqueeRes, cryptoRes] = await Promise.all([
    supabase
      .from('asset_snapshots')
      .select('ticker, short_name, asset_class, sector, price, market_cap:market_cap_usd')
      .eq('is_hidden', false)
      .in('asset_class', ['US Stock', 'Stock'])
      .not('ticker', 'like', '%.%')
      .gt('price', 5)
      .gte('market_cap_usd', 15_000_000_000)
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .limit(35),
    supabase
      .from('asset_snapshots')
      .select('ticker, short_name, asset_class, sector, price, market_cap:market_cap_usd')
      .in('ticker', MARQUEE_GLOBAL)
      .gt('price', 0),
    supabase
      .from('asset_snapshots')
      .select('ticker, short_name, asset_class, sector, price, market_cap:market_cap_usd')
      .eq('is_hidden', false)
      .in('asset_class', ['Crypto', 'Cryptocurrency'])
      .gt('market_cap_usd', 0)
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .limit(8),
  ]);

  const combined = deduplicateAssetRows([
    ...(usRes.data || []),
    ...(marqueeRes.data || []),
    ...(cryptoRes.data || []),
  ]);

  if (combined.length === 0) return 'No tickers available';

  const grouped: Record<string, string[]> = {};
  combined.forEach((row: any) => {
    const cls = normalizeAssetClass(row.asset_class);
    const label = cls === 'Stocks' ? `${classifyStockSubClass(row.asset_class, row.ticker)} Stock` : cls;
    if (!grouped[label]) grouped[label] = [];
    const sym = getCurrencySymbol(row.ticker, row.asset_class);
    grouped[label].push(`${row.ticker} (${row.short_name || row.ticker}, ${sym}${(Number(row.price) || 0).toFixed(2)})`);
  });

  return Object.entries(grouped)
    .map(([cls, tickers]) => `${cls}: ${tickers.slice(0, 22).join(', ')}`)
    .join('\n');
}

async function generateScenarioBatch(
  headlines: string[],
  tickerList: string,
  focusLabel: string,
  count: number
) {
  const systemPrompt = `You are a senior macro-economic strategist at a top institutional investment desk. Analyze live real-time news headlines and turn them into concrete multi-asset scenario briefings.

CRITICAL RULES:
- Recommend ONLY tickers that appear EXACTLY in AVAILABLE TICKERS below. Never invent tickers.
- Ground every scenario in a distinct real headline from TODAY'S HEADLINES. Never repeat the same story with minor wording changes.
- Keep projected returns realistic (typically 3% to 18% over 3-6 months).
- Each preset_portfolio must have 5-6 distinct tickers whose weights sum to 1.0.
- Include concrete catalyst transmission, macro context, and risk factors.`;

  const userPrompt = `Analyze these live headlines focused on **${focusLabel}** and generate ${count} COMPLETELY DISTINCT investable macro/sector scenarios.

HEADLINES:
${headlines.map((h, i) => `${i + 1}. ${h}`).join('\n')}

AVAILABLE TICKERS (EXACT match required):
${tickerList}

Return JSON with this EXACT schema:
{
  "scenarios": [
    {
      "title": "Concise 5-8 word title",
      "emoji": "Single relevant emoji",
      "summary": "2-3 sentence market impact summary",
      "impact_analysis": "Detailed 4-5 sentence thesis: catalyst, transmission mechanism across sectors/currencies, key downside risk, and horizon",
      "news_headline": "Verbatim headline triggering this scenario",
      "category": "geopolitical|technology|monetary_policy|earnings|commodities|macro|energy|healthcare|defense|trade",
      "preset_portfolio": [
        {
          "ticker": "EXACT_TICKER",
          "name": "Company or asset name",
          "asset_class": "Stocks|ETF|Crypto|Commodity|Bond|REIT|Index",
          "weight": 0.20,
          "reason": "One sharp sentence tying this ticker to the catalyst"
        }
      ],
      "top_5_tickers": [
        { "ticker": "EXACT_TICKER", "name": "Name", "reason": "Brief catalyst link" }
      ],
      "watch_asset_classes": ["Stocks", "ETF"],
      "projected_return_pct": 8.5,
      "projected_return_1k": "$1,000 -> ~$1,085 (est. 3-6 month horizon)",
      "confidence": "High|Moderate|Speculative"
    }
  ]
}`;

  const groq = new Groq({ apiKey: process.env.GROQ_API_KEY || '' });
  const models = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'] as const;
  let lastErr: unknown;

  for (const model of models) {
    try {
      const completion = await groq.chat.completions.create({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.45,
        max_tokens: 8192,
        reasoning_effort: 'low',
      } as any);

      const raw = completion.choices[0]?.message?.content;
      if (!raw) throw new Error(`${model} returned empty response`);
      return JSON.parse(raw);
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Groq completion failed');
}

async function validateAndEnrichScenarios(
  supabase: ReturnType<typeof getAdminClient>,
  scenarios: any[]
) {
  const allTickers = new Set<string>();
  scenarios.forEach((s: any) => {
    s.preset_portfolio?.forEach((p: any) => {
      if (typeof p?.ticker === 'string') allTickers.add(p.ticker.trim());
    });
    s.top_5_tickers?.forEach((t: any) => {
      if (typeof t?.ticker === 'string') allTickers.add(t.ticker.trim());
    });
  });

  if (allTickers.size === 0) return [];

  const { data: realAssets } = await supabase
    .from('asset_snapshots')
    .select('ticker, short_name, asset_class, price, market_cap:market_cap_usd, sector')
    .in('ticker', Array.from(allTickers));

  const assetMap: Record<string, any> = {};
  (realAssets || []).forEach((a: any) => {
    if (!assetMap[a.ticker] || Number(a.market_cap) > Number(assetMap[a.ticker].market_cap || 0)) {
      assetMap[a.ticker] = a;
    }
  });

  return scenarios
    .map((s: any) => {
      const seenPreset = new Set<string>();
      const validPreset = (s.preset_portfolio || [])
        .filter((p: any) => {
          const sym = typeof p?.ticker === 'string' ? p.ticker.trim() : '';
          if (!sym || !assetMap[sym] || seenPreset.has(sym)) return false;
          seenPreset.add(sym);
          return true;
        })
        .map((p: any) => {
          const db = assetMap[p.ticker.trim()];
          const normCls = normalizeAssetClass(db.asset_class);
          return {
            ...p,
            ticker: db.ticker,
            name: db.short_name || p.name,
            asset_class: normCls,
            price: Number(db.price) || 0,
            market_cap: (Number(db.market_cap) || 0) || db.market_cap,
            sector: db.sector,
          };
        });

      const totalWeight = validPreset.reduce((sum: number, p: any) => sum + (Number(p.weight) || 0), 0);
      if (totalWeight > 0) {
        validPreset.forEach((p: any) => {
          p.weight = parseFloat(((Number(p.weight) || 0) / totalWeight).toFixed(4));
        });
      }

      const seenTop = new Set<string>();
      const validTop5 = (s.top_5_tickers || [])
        .filter((t: any) => {
          const sym = typeof t?.ticker === 'string' ? t.ticker.trim() : '';
          if (!sym || !assetMap[sym] || seenTop.has(sym)) return false;
          seenTop.add(sym);
          return true;
        })
        .map((t: any) => {
          const db = assetMap[t.ticker.trim()];
          return {
            ...t,
            ticker: db.ticker,
            name: db.short_name || t.name,
            asset_class: normalizeAssetClass(db.asset_class),
            price: Number(db.price) || 0,
          };
        });

      const retPct = Number(s.projected_return_pct);
      return {
        ...s,
        projected_return_pct: Number.isFinite(retPct) ? Math.min(Math.max(retPct, -50), 60) : 6.0,
        preset_portfolio: validPreset,
        top_5_tickers: validTop5,
      };
    })
    .filter((s: any) => s.preset_portfolio.length >= 3);
}

function deduplicateScenarios(scenarios: any[]): any[] {
  const seenTitles = new Set<string>();
  const seenHeadlines = new Set<string>();

  return scenarios.filter((s: any) => {
    if (!s || typeof s.title !== 'string' || !s.title.trim()) return false;
    const titleKey = s.title.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
    if (!titleKey || seenTitles.has(titleKey)) return false;

    const rawHeadline = (s.news_headline || s.summary || '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 32);
    if (rawHeadline && seenHeadlines.has(rawHeadline)) return false;

    seenTitles.add(titleKey);
    if (rawHeadline) seenHeadlines.add(rawHeadline);
    return true;
  });
}

/**
 * Syncs real-time financial news into `dynamic_scenarios` cleanly and quickly.
 * Respects a 20-minute cooldown unless `force: true` is passed by an authorized cron/admin caller.
 */
export async function syncLiveDynamicScenarios(options: { force?: boolean } = {}): Promise<SyncResult> {
  const supabase = getAdminClient();

  if (!options.force) {
    const { data: latest } = await supabase
      .from('dynamic_scenarios')
      .select('created_at')
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (latest?.created_at) {
      const ageMs = Date.now() - new Date(latest.created_at).getTime();
      if (ageMs >= 0 && ageMs < SYNC_COOLDOWN_MS) {
        const { data: current } = await supabase
          .from('dynamic_scenarios')
          .select('*')
          .eq('is_active', true)
          .order('created_at', { ascending: false })
          .limit(30);

        return {
          synced: false,
          cooldown: true,
          cooldownRemainingMin: Math.max(1, Math.ceil((SYNC_COOLDOWN_MS - ageMs) / 60000)),
          count: current?.length || 0,
          headlines_used: 0,
          scenarios: current || [],
        };
      }
    }
  }

  const [{ headlines, source }, tickerList] = await Promise.all([
    fetchHeadlines(),
    fetchAvailableTickers(supabase),
  ]);

  if (headlines.length === 0) {
    return { synced: false, count: 0, headlines_used: 0, error: 'No live headlines available' };
  }

  if (!process.env.GROQ_API_KEY) {
    return { synced: false, count: 0, headlines_used: headlines.length, error: 'AI analyzer unavailable' };
  }

  const mid = Math.ceil(headlines.length / 2);
  const firstHalf = headlines.slice(0, mid);
  const secondHalf = headlines.slice(mid);

  const batchJobs = [
    generateScenarioBatch(firstHalf, tickerList, 'Markets, Technology, Earnings & Digital Assets', 6),
    secondHalf.length > 0
      ? generateScenarioBatch(secondHalf, tickerList, 'Global Macro, Central Banks, Geopolitics & Commodities', 6)
      : Promise.resolve({ scenarios: [] }),
  ];

  const batchSettled = await Promise.allSettled(batchJobs);
  let allRaw: any[] = [];
  for (const res of batchSettled) {
    if (res.status === 'fulfilled') {
      const arr = res.value?.scenarios || res.value;
      if (Array.isArray(arr)) allRaw = allRaw.concat(arr);
    } else {
      console.error('[dynamic-scenarios-sync] Groq batch rejected:', res.reason);
    }
  }

  if (allRaw.length === 0) {
    return { synced: false, count: 0, headlines_used: headlines.length, error: 'Scenario generation failed' };
  }

  const deduped = deduplicateScenarios(allRaw);
  const validScenarios = await validateAndEnrichScenarios(supabase, deduped);

  if (validScenarios.length === 0) {
    return { synced: false, count: 0, headlines_used: headlines.length, error: 'No valid scenarios after ticker grounding' };
  }

  const nowIso = new Date().toISOString();
  const rows = validScenarios.slice(0, MAX_ACTIVE_SCENARIOS).map((s: any) => ({
    title: s.title,
    emoji: s.emoji || '📊',
    summary: s.summary,
    impact_analysis: s.impact_analysis,
    news_headline: s.news_headline,
    category: s.category || 'macro',
    preset_portfolio: s.preset_portfolio,
    top_5_tickers: s.top_5_tickers,
    watch_asset_classes: s.watch_asset_classes || [],
    projected_return_pct: s.projected_return_pct || 0,
    projected_return_1k: s.projected_return_1k || '',
    confidence: s.confidence || 'Moderate',
    is_active: true,
    created_at: nowIso,
  }));

  const { data: insertedRows, error: insertError } = await supabase
    .from('dynamic_scenarios')
    .insert(rows)
    .select('*');

  if (insertError) {
    console.error('Failed to insert dynamic scenarios:', insertError);
    return { synced: false, count: 0, headlines_used: headlines.length, error: 'Database insert failed' };
  }

  const newIds = (insertedRows || []).map((r: { id: string }) => r.id).filter(Boolean);
  if (newIds.length >= 6) {
    await supabase
      .from('dynamic_scenarios')
      .update({ is_active: false })
      .eq('is_active', true)
      .not('id', 'in', `(${newIds.join(',')})`);
  } else if (newIds.length > 0) {
    const { data: activeList } = await supabase
      .from('dynamic_scenarios')
      .select('id')
      .eq('is_active', true)
      .order('created_at', { ascending: false });
    const overflowIds = (activeList || []).slice(MAX_ACTIVE_SCENARIOS).map((r: { id: string }) => r.id);
    if (overflowIds.length > 0) {
      await supabase
        .from('dynamic_scenarios')
        .update({ is_active: false })
        .in('id', overflowIds);
    }
  }

  return {
    synced: true,
    count: insertedRows?.length || rows.length,
    headlines_used: headlines.length,
    source,
    scenarios: insertedRows || rows,
  };
}
