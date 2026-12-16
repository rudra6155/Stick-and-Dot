# Fin: Super Finance Hub

A market discovery and paper-trading web app. Visitors can browse about 170,000 listed assets (about 143,000 primary listings plus other-exchange listings of the same companies) in eight classes with live prices. Signed-in users can also build a paper portfolio, compare assets, run screens and backtests, read AI-written news scenarios, and bet paper money on prediction markets.

Nothing in the app is investment advice. All money in it is virtual.

## Asset classes

The app has eight top-level classes:

| Class | Notes |
|---|---|
| Stocks | Split into US, Indian and International sub-classes |
| Crypto | |
| Funds | Split into ETF and Mutual Fund (mutual funds include money-market funds) |
| REIT | |
| Commodity | Futures (`=F`) |
| Bond | Bond ETFs and Treasury yields |
| Forex | Yahoo `=X` pairs |
| Index | `^` benchmarks. These can be tracked but not picked. |

## Stack

- **App:** Next.js 15 (App Router), React 19, TypeScript and Tailwind CSS 4.
- **Database and auth:** Supabase (Postgres, Auth and row-level security).
- **Market data:** Yahoo Finance through `yahoo-finance2`. This covers quotes, daily history and FX rates.
- **Sports odds and results:** The Odds API (upcoming games, bookmaker odds, final scores) and API-Sports (live football, basketball, ice hockey and handball). Both run on free plans. Results are stored in the `feed_cache` table and shared by all visitors, so traffic does not use up the allowance.
- **News and AI:** GNews or Google News RSS for headlines, and Groq for the AI scenario write-ups.
- **Hosting:** Vercel, using Vercel Cron. A GitHub Actions workflow runs the full daily data refresh.

## Getting started

```bash
npm ci
cp .env.example .env.local   # then fill in the values listed below
npm run dev                  # http://localhost:3000
npm run build && npm start   # production build
```

### Environment variables

Set these in `.env.local` for local development and in the Vercel project settings for deployment. Never commit them.

| Name | Used for |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Browser and server client (RLS applies) |
| `SUPABASE_SERVICE_ROLE_KEY` or `SB_SECRET` | Server-only admin client and scripts. Bypasses RLS. |
| `CRON_SECRET` | Bearer token that Vercel Cron sends to the `/api/cron/*` routes |
| `ODDS_API_KEY` | The Odds API (bookmaker markets and results) |
| `API_SPORTS_KEY` | API-Sports (live games and results) |
| `GNEWS_API_KEY` | Headlines for the AI scenarios. Falls back to Google News RSS. |
| `GROQ_API_KEY` | AI scenario generation |
| `NEXT_PUBLIC_SITE_URL` | Public site URL for robots.txt and the sitemap (defaults to the Vercel production domain) |

`src/lib/supabase-config.ts` resolves the Supabase URL and keys. It also accepts the `NEXT_PUBLIC_SB_URL` / `NEXT_PUBLIC_SB_KEY` names that the Vercel integration injects.

## Data pipeline

The table `asset_snapshots` holds one row per listing. Each row has:

- price, in the listing's major currency unit (pence converted to pounds, and so on)
- market cap, both local and USD
- 52-week range and moving averages
- fundamentals
- an `is_hidden` flag for junk rows
- `listing_type`: `primary` for a company's or fund's main listing, `secondary` for its listing on another exchange. A secondary row's `canonical_ticker` names the primary.
- `source`: which run added the row (for example `expand-2026-12-10:screener:EQUITY:BSE`), so a run can be undone

The app only shows rows where `is_hidden = false`. Browse pages list primary listings first; the screener shows primary listings unless "Include other exchanges' listings" is ticked; an asset page links to the same company's other listings.

| Job | Schedule | What it does |
|---|---|---|
| `.github/workflows/refresh-snapshots.yml` | Weekdays at 22:00 UTC | Runs `node price_daemon.js --once --shard=i/3` as three parallel jobs, which together cover every visible row. Updates price, local and USD cap (at live FX), 52-week range and MA50/200. Frozen feeds are skipped. |
| `/api/cron/refresh-snapshots` (Vercel) | Daily at 21:30 UTC | Same refresh for the 2,000 largest assets, within one function run. It then adjusts user picks for stock splits made since each pick (quantity times the ratio, entry price divided by it), so returns stay correct. `?only=splits&dry=1` previews this. |
| `/api/cron/settle-bets` (Vercel) | Daily at 00:15 UTC | Settles prediction bets that are due, then refreshes bookmaker odds if that has not happened in 20 hours. Bets also settle whenever their owner opens the predictions page, and any visit to that page can start the daily odds refresh. |
| `/api/cron/dynamic-scenarios` (Vercel) | Daily at 12:00 UTC | Builds AI scenarios from the day's headlines |

The GitHub workflow needs two repository secrets: `NEXT_PUBLIC_SUPABASE_URL` and `SB_SECRET`.

Fundamentals such as P/E, dividends and margins are not refreshed by these jobs. To refresh them, run the reviewed tooling in `scripts/data/`:

1. Run `refresh-snapshots-dry-run.mjs` and read the report it writes to `scripts/data/out/`.
2. Run `refresh-snapshots-apply.mjs`.
3. If needed, `refresh-snapshots-restore.mjs` reverts the change.

The hide and class rules shared by these scripts live in `scripts/data/lib/universe-rules.mjs`.

### Growing the universe

`scripts/data/expand-universe.mjs` adds real, live-priced listings from Yahoo's screener (every equity per exchange, ETFs and mutual funds per region), the SEC mutual fund registry and Nasdaq Trader's ETF list. A candidate needs a price from the last 14 days and a real name, and must not be a warrant, right, unit, structured product or indicative-value feed. A listing of a company already in the table becomes a secondary listing of it.

1. `node scripts/data/expand-universe.mjs` is read-only. It writes `scripts/data/out/expand-summary.json` (counts, rejects, samples) and `expand-plan.jsonl`.
2. `node scripts/data/expand-universe.mjs --apply` backs up every existing row it changes, then writes the plan.
3. To undo: `delete from asset_snapshots where source like 'expand-<date>%'` and restore the backup with `refresh-snapshots-restore.mjs`.

Pages always overlay live quotes from `/api/live-prices` on top of the stored snapshot. Charts, correlations, backtests and settlement read daily history straight from Yahoo through `src/lib/yahoo-history.ts`, which caches it for 30 minutes.

The legacy table `price_history` stopped updating on 2026-08-11 and the app no longer reads it. A full export (3,086,154 rows) is kept outside the repository as `scripts/data/out/price_history-backup-2026-12-10.jsonl.gz`.

## Architecture

```
src/
  app/                    routes (App Router)
    page.tsx              public home: search, filters, live cards
    portfolio/            signed-in area (gated in middleware, except /portfolio/explore)
      explore/            public browse and asset pages
      predictions/        paper-money prediction markets
      leaderboard/        rankings and opt-in public profiles
      relativity/         correlation matrix and custom compare
      risk-score/, scenarios/, suggestions/ (curated lists, screener, backtest, opportunities)
    api/                  route handlers (data APIs, predictions, crons)
    login/, reset-password/, auth/callback/
  lib/
    live-quotes.ts        shared quote layer: minor units, live FX, frozen-feed filter
    yahoo-history.ts      daily closes (cached)
    asset-utils.ts        class normalisation, currency helpers, formatting
    leaderboard.ts        ranking and profile data
    predictions/          market building, odds maths, settlement
    snapshot-refresh.ts   cron refresh of the largest assets
  middleware.ts           per-IP rate limits for APIs, session refresh, auth gate
supabase/migrations/      schema, RLS and data-fix history
scripts/data/             reviewed snapshot refresh (dry run, apply, restore)
scripts/ops/              operator utilities
price_daemon.js           full snapshot price refresh (used by the GitHub workflow)
```

### Security model

- **Row-level security:** RLS is on for every public table.
  - Visitors can read only the visible rows of `asset_snapshots`.
  - Users can read only their own picks, bets and profile.
- **Server-side writes:** all money-like writes go through the server with the service key, never the browser:
  - Picks are priced by the server from a live quote.
  - Bets, cancellations, faucet claims and settlement run in `pm_*` security-definer Postgres functions. Only `service_role` can execute these functions.
- **Leaderboard privacy:** the leaderboard shows display names, never emails. A user's picks are public only if they opt in.
- **Rate limits and headers:** `src/middleware.ts` rate-limits APIs per IP. `next.config.ts` sets CSP, frame, referrer and HSTS headers.

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev`, `npm run build`, `npm start` | Next.js |
| `npm run lint` | ESLint |
| `npm run daemon` | Continuous snapshot refresh (`--once` for one pass, `--dry-run` to preview) |
| `npm run requests` | Lists user asset requests (`asset_requests`) |

## Known limits

- Yahoo Finance is an unofficial source with no SLA. Quotes can be delayed by the exchange.
- On a Vercel Hobby plan, crons run at most once a day. The GitHub workflow is the main daily refresh.
- The Odds API free plan has 500 credits a month. The daily refresh spends an even share of what is left (about 14 leagues a day), so odds for a league are up to 6 days old. Each card shows the date. A paid plan refreshes more often without code changes.
- Live sports odds come from simple scoring models, not bookmakers. Live scores refresh every 2 to 20 minutes depending on the remaining daily allowance, and the score is fetched again when a bet is placed.
- Markets that users write are private to them and settled by them. Bets on them do not count toward the win rate.
- The odds for price markets come from a driftless log-normal model. That model uses volatility estimated from the 52-week range, plus a 5% margin. These odds are for a paper-money game, not fair-value pricing.
