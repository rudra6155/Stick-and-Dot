# Full code review and platform audit

Started 2026-12-10. Every `src/` file read line by line; root scripts read for writes, secrets and use.
Severity: **P0** wrong data / security / data loss · **P1** broken feature or visible bug · **P2** misleading UX, edge case · **P3** cleanup.
Status as of 2026-12-10: 87 fixed, 1 mitigated (#80), 1 accepted (#31). See "After-audit" below.

## Findings

| # | Sev | File:line | Finding | Evidence | Status |
|---|---|---|---|---|---|
| 1 | P1 | context/BettingContext.tsx (whole) | Predictions wallet and bets live only in browser localStorage, not keyed by user: another account on the same browser inherits them, clearing storage wipes them, and nothing is on the server. | lines 61-98: `sfh_virtual_balance` / `sfh_active_bets` | Fixed: wallet and bets in Postgres per user (prediction_wallets, prediction_bets) |
| 2 | P1 | context/BettingContext.tsx:161 | A pending bet can be cancelled for a full refund at any time, including after its market has moved or closed: a free option that makes results meaningless. | `cancelBet` only checks `status === "Pending"` | Fixed: withdraw only within 5 minutes and before close, enforced in pm_cancel_bet |
| 3 | P2 | context/BettingContext.tsx:149 | `topUpBalance` adds $10,000 with no limit, so the virtual balance (and any leaderboard built on it) can be inflated at will. | default `amount = 10000`, no cap | Fixed: faucet once per 24h and only under $1,000, enforced in the database |
| 4 | P2 | context/BettingContext.tsx:119 | `placeBet`/`deductStake` check `balance` from the render closure; two fast clicks can both pass and push the balance below zero. | `roundedStake > toCents(balance)` uses stale state | Fixed: stake debit is atomic inside pm_place_bet |
| 5 | P2 | hooks/useCountUp.ts:18-27 | Every new target animates from 0, so each live price update visibly drops the price toward 0 and climbs back (seen: AAPL card showing $257 then $343 on the way to $351). | `setCount(target * ease)` has no start value | Fixed: animates from the value shown |
| 6 | P2 | utils/supabase/middleware.ts:44 | Signed-out users sent to `/login` lose where they were going (no return path), and an auth-service error lets the request through to gated pages (fail-open). | redirect without `next`; catch returns the response | Fixed: /login?next= preserved; auth errors fail closed (verified with curl) |
| 7 | P3 | middleware.ts:28 | Rate-limit key trusts the first `x-forwarded-for` value; `x-real-ip` (set by Vercel) is the reliable client IP. | | Fixed: x-real-ip first |
| 8 | P2 | lib/dynamic-scenarios-sync.ts:229,345 | AI scenarios publish projected returns ("$1,000 -> ~$1,085", up to 60%) and confidence labels: reads as investment advice; a buyer's counsel will flag it. | prompt schema + clamp to [-50, 60] | Fixed: no projected returns or confidence; prompt and existing rows cleaned |
| 9 | P3 | lib/dynamic-scenarios-sync.ts:148,280 | Marquee and validation lookups do not filter `is_hidden`, so a scenario can recommend a hidden (delisted or duplicate) row. | `.in('ticker', ...)` without `is_hidden` | Fixed: is_hidden filter |
| 10 | P3 | lib/dynamic-scenarios-sync.ts:210,461 | Scenarios carry an emoji field (default 📊), against the no-emoji direction. | | Fixed: emoji removed from schema and rows |
| 11 | P3 | lib/asset-utils.ts:63-66,85 | Search aliases are inconsistent: DOW -> DIA but "DOW JONES" -> ^DJI, NASDAQ -> QQQ; INFY maps to INFY.NS although INFY is itself a live NYSE ticker. | | Fixed: aliases consistent; INFY removed |
| 12 | P3 | lib/asset-utils.ts:331 | `FX_TO_USD_DIVISOR` is a fixed table (INR 85 vs live ~92); still used by PortfolioRing and portfolio totals. | | Fixed: live FX everywhere; table is a documented fallback only |
| 13 | P0 | app/actions.ts:731-753 | `createAuthoritativePick` trusts the client's `quantity`: a user can send amount=100, quantity=1,000,000 and the pick is valued at price x 1,000,000. Amount is also unbounded. This breaks the portfolio and leaderboard. | `quantity: Number.isFinite(safeQty) && safeQty > 0 ? safeQty : safeAmount / authPrice` | Fixed: server computes quantity from a live price; amount $1-$1M |
| 14 | P2 | app/actions.ts:715 | Pick price scales only London pence; Tel Aviv (ILA) and Johannesburg (ZAc) quotes are stored 100x too high. | `isPence = quote.currency === 'GBp'` only | Fixed: shared minor-unit handling (GBp, ILA, ZAc) |
| 15 | P1 | app/actions.ts:591-645 | Card sparklines and the "change %" on every home/explore card come from `price_history`, whose newest row is 2026-08-11 (3.09M rows, 33,531 tickers, none updated in the last 14 days). Cards therefore show an 8-day move from August as if it were current. (Corrected: an earlier note said the table was empty.) | SQL: max(date)=2026-08-11 | Fixed: sparklines and change from Yahoo daily closes |
| 16 | P2 | app/actions.ts:357,362 | "Div Yield" sort orders raw `dividend_yield`, which still mixes fraction (0.05) and percent (5) rows where Yahoo had no yield, so the order is wrong. | normalisation only happens after sorting, in `mapRowToAsset` | Fixed: 30 rows converted, 9 restored, 22 junk nulled; no unit guessing |
| 17 | P3 | app/actions.ts:255 | `fetchAssetsByTickers` is a public server action that accepts an unbounded ticker array. | no length cap | Fixed: deduped, max 200 tickers, 32 chars each |
| 18 | P0 | predictions (whole feature) | Bets never settle. No code anywhere sets a bet to `Won` or `Lost`, so every stake stays Pending forever, the win rate and ROI on the predictions page are always empty, and the "oracle feeds verify outcomes on settlement" text in CreatePredictionModal.tsx:207 is false. | grep: `"Won"` is only read (predictions/page.tsx:511), never written | Fixed: settlement for price and football markets (cron and on page load) |
| 19 | P0 | api/odds/route.ts:84-175,178-542,545-686 | About 60 hardcoded "curated" markets carry headlines credited to real publishers (Reuters, Bloomberg, FT, WSJ, The Athletic) with no link, date or check that they were ever published. Several are out of date as of 2026-12-10: "before Q4 2026", "China Q3 GDP", "College football Week 7", US debt above $36.5T "before end of 2026" (already well past). Fabricated or dated attributions to real outlets are a legal and credibility risk. | static arrays, `newsSource: 'Reuters / Bloomberg'` | Fixed: curated markets with publisher attributions removed |
| 20 | P1 | api/odds/route.ts:739,764,805,855,870,926,942,983,1022 | Every "pool size" is invented from a formula (fixture id mod 500, price x 3, index x 600). It is shown to users as if real money were staked. | `poolSize: 95000 + ((f.fixture.id % 500) * 220)` | Fixed: invented pool sizes removed |
| 21 | P1 | api/odds/route.ts:852,867,923,939,1019,1058,1127 | Price-target markets use the same fixed odds whatever the distance to target or the asset's volatility (BTC +5% in a week and a stable coin +8% both get 2.05/1.78), so the displayed probabilities mean nothing. | literal `odds: 2.05` etc. | Fixed: log-normal model from volatility, 5% margin, method shown |
| 22 | P2 | api/odds/route.ts:916-921 | "[LIVE] session" equity markets are labelled Live with "Market Close (4PM EST)" at all hours, including weekends and holidays. | no market-hours check | Fixed: status from real market hours |
| 23 | P2 | api/odds/route.ts:788-804 | Bookmaker h2h lines drop the Draw outcome for football, so a three-way market is shown as two-way and the implied probabilities are re-normalised wrongly. | only home/away outcomes kept | Fixed: three-way football markets include Draw |
| 24 | P2 | api/odds/route.ts:747-757 | Kick-off times are formatted on the server (`toLocaleTimeString` in UTC on Vercel) and shown as "Today, 19:30" with no time zone; the fixture date uses the UTC day. | | Fixed: kick-off shown in the viewer time zone |
| 25 | P3 | api/odds/route.ts:1,9 | `revalidate = 60` is ignored because the route is `force-dynamic`; every visit makes up to about 600 live quote lookups. | | Fixed: market list cached server-side |
| 26 | P3 | api/odds/route.ts:975 | Indian markets say "NSE:" for BSE (.BO) tickers too. | | Fixed: exchange label from suffix |
| 27 | P3 | api/odds/route.ts:995-1002 | Forex/commodity markets pick an arbitrary 50 rows (no ordering). | | Fixed: fixed list of major pairs; 12 forex markets live |
| 28 | P2 | api/live-prices/route.ts:7-11,60-62 | The live-prices route still uses the fixed FX table (INR 85 etc.) for market caps and scales only GBp, unlike `lib/live-quotes.ts`, so the same stock's cap differs between the card refresh and the screener (RELIANCE $211B vs $194B). | | Fixed: shared quote layer with live FX |
| 29 | P2 | api/dynamic-scenarios/apply/route.ts:80-83,107,124 | Applying a scenario prices picks from the stored snapshot (not live) and falls back to the price saved inside the scenario JSON, which can be hours or days old; no `is_hidden` filter, so a hidden duplicate row's price can be used. | `.in('ticker', presetTickers)` | Fixed: live prices, snapshot fallback |
| 30 | P2 | api/dynamic-scenarios/apply/route.ts:93-117 | Weights are normalised over the assets that are not already held, so a user who holds some of the basket gets the whole amount spread over the rest. The response does report the skipped tickers. | | Fixed: weights renormalised over eligible assets |
| 31 | P3 | api/dynamic-scenarios/sync/route.ts:14-22 | Any signed-in user can trigger the LLM news sync (cooldown applies, but it costs Groq/GNews calls). | | Accepted: signed-in only with a global cooldown; documented |
| 32 | P3 | api/log-error/route.ts | Public, unauthenticated, unlimited body: anyone can flood server logs. | | Fixed: 8KB cap (413), fields clipped, rate-limited |
| 33 | P2 | api/correlation/route.ts:311-316,375-378 | The compare-mode lookups don't filter `is_hidden` and take whichever duplicate row comes back first for the name and class. | | Fixed: is_hidden filter; largest listing wins |
| 34 | P3 | api/correlation/route.ts:187-189 | The Yahoo fallback in the batch path keeps non-finite closes (no `Number.isFinite` filter, unlike the single path at line 133). | | Fixed: shared Yahoo history keeps finite closes only |
| 35 | P2 | api/backtest/route.ts:56-64,96 | "Backtest" is just the 6-month price return of the top 40 by market cap that match the filters: no rebalancing, dividends or costs. The label overstates it. Survivorship: only assets that are listed today. | | Fixed: price-return method disclosed on the page |
| 36 | P0 | api/startups/route.ts:21-400 | All 23 startups are hardcoded with 2024-era figures under `lastUpdated: '2026-09-01'`, a date that implies a freshness the data does not have. Known-wrong as of my knowledge: Klarna and Figma listed in 2025 (shown here as pre-IPO, and odds.ts:392 still asks whether Figma will "re-file"); OpenAI is shown at $157B and Anthropic at $61B, both far below their 2025 rounds. A buyer will spot this in minutes. | static array | Fixed: startups route removed |
| 37 | P1 | api/portfolio/route.ts:70-132 | `return_6m` is read from `price_history` with no staleness check, so the "6M return" covers roughly Feb-Aug 2026, not the last six months; tickers with no history show 0. Weights are equal (1/n) whatever was actually invested. Verified: AAPL 2.57%, BTC-USD 0. | `const weight = 1 / assets.length` | Fixed: route removed (no callers) |
| 38 | P2 | api/portfolio/route.ts:22-29,146-165 | Stress tests are fixed hand-picked percentages per class (e.g. Crypto -45% in a recession), not derived from data; shown as if modelled. Emoji labels. | `SCENARIO_IMPACTS` | Fixed: route removed (no callers) |
| 39 | P2 | api/portfolio/route.ts:53-56 | `select('*')` returns `market_cap` in local currency (not the USD alias) and does not prefer visible rows before dedupe. | | Fixed: route removed (no callers) |
| 40 | P2 | api/risk-score/route.ts:16-40,462 | Same fixed FX table as #28: the risk page overwrites the stored USD cap with one converted at the stale rate. | | Fixed: live FX via getUsdRates |
| 41 | P2 | api/risk-score/route.ts:51-63,285,329 | Two grading scales: Index/Commodity/Forex/Bond/Crypto use an 11-step A+..F scale, Stocks/ETF/REIT a 5-step A..F scale. A score of 79 is "A-" for an index and "B" for a stock. | | Fixed: one grading scale (toGrade) |
| 42 | P1 | api/risk-score/route.ts:309-326 | ETFs fall through to the company-fundamentals model. Verified live: SPY and QQQ score 42/100 "D" (earn 0) while the S&P 500 index itself scores 75 "A-". | no ETF branch | Fixed: ETF model (trend, income, volatility, size); SPY now B |
| 43 | P1 | api/screener/route.ts:75-77 | The default screener sort (revenue growth) drops every row with no revenue growth. Verified live: 9,048 results instead of 90,057, all Stocks; the Crypto filter shows 26 of 1,324. | `.lt('revenue_growth', 10)` | Fixed: rows with no growth included; 89,920 rows |
| 44 | P2 | api/screener/route.ts:79-83,178 | "Investment score" sort only ranks the top 500 by market cap; later pages are empty and the total reads 500. | `.range(0, 499)` | Fixed: score computed in screener_rows view across all rows |
| 45 | P2 | api/screener/route.ts:142-148 vs api/risk-score | The screener's "investment score" uses a different formula (40/40/10/10) from the risk-score page (25/25/25/25), so the same asset shows two different scores. | | Fixed: renamed Screen Score with formula tooltip |
| 46 | P2 | api/scenario/route.ts:238-243 | Scenario anchor lookups skip the `is_hidden` filter and use snapshot prices; commodities are sorted by price (gold first because it is expensive), which is meaningless. | | Fixed: is_hidden, ordered by market cap, live prices |
| 47 | P2 | api/suggestions/route.ts:50-108 | Labels overstate: "Top Performers" are ranked by revenue growth, not price performance; "Safe Bets" is a recommendation label; "Trending Crypto" is just the top by market cap. Snapshot prices, not live. | | Fixed: neutral section names |
| 48 | P2 | api/opportunities/route.ts:183-248 | Labels contain emojis and "Strong Analyst Upside" / "Undervalued Growth" read as recommendations (see #8). | | Fixed: neutral labels, no emoji |
| 49 | P3 | api/search/route.ts:165 | Search results show the snapshot price, which can differ from the live price on the asset page. | | Fixed: live price with 1.5s timeout |
| 50 | P0 | DB policy user_picks (insert/update) | RLS lets any signed-in user INSERT and UPDATE their own `user_picks` rows directly with the public key. From the browser console a user can set `picked_at_price`, `amount` and `quantity` to anything, which bypasses the "authoritative price" server action entirely and lets them fake returns on the leaderboard. Writes should go only through the server (service role); keep select and delete for owners. | pg_policy: "Users can insert/update their own picks" | Fixed: browser cannot insert or update picks (verified in pg_policies) |
| 51 | P1 | app/SuperFinanceHub.tsx:752 | The footer says data "is refreshed periodically throughout the day"; nothing refreshes it on a schedule (the daemon is run by hand), and snapshot fields such as P/E and dividends can be weeks old. It also credits NSE and CoinGecko as sources, which the code does not call. | footer copy; no cron for asset_snapshots | Fixed: daily refresh jobs; footer wording accurate |
| 52 | P2 | app/SuperFinanceHub.tsx:246-278 | Live prices are fetched once per ticker per visit (a ref blocks refetch), so "Live Market Quotes" never update while the page is open. | `fetchedLiveTickersRef` | Fixed: refresh every 60s while visible |
| 53 | P2 | app/SuperFinanceHub.tsx:136-143 | Clicking any asset card on the public home page forces sign-up; a visitor cannot see one asset's detail without an account. | `openAuthModal(detailUrl)` | Fixed: cards open the public asset page |
| 54 | P3 | app/SuperFinanceHub.tsx:359-362, portfolio/page.tsx:137-144 | Flag and symbol emojis in the stock sub-class chips and scenario menu. | | Fixed: emoji removed |
| 55 | P1 | app/login/page.tsx | No "forgot password" flow: an email user who forgets the password is locked out. Login always lands on /portfolio, ignoring where the user came from. | no `resetPasswordForEmail` anywhere | Fixed: reset flow and next redirect |
| 56 | P2 | app/login/page.tsx:264-280 | A visible "Phone OTP" tab opens a "Coming Soon" placeholder: unfinished feature shown to users and buyers. | | Fixed: phone OTP placeholder removed |
| 57 | P3 | app/layout.tsx:18, portfolio/layout.tsx:5 | Product name is inconsistent: "Fin — Prediction Marketplace", "Super Finance Hub", "FIN". The meta description says "Zero opinions" while the app ships "Safe Bets", "Consider Reducing" and AI projections. | | Fixed: one product name; per-page titles |
| 58 | P3 | app/page.tsx:67 | Fallback total count is a hardcoded 150000 (the real visible count is 90,057). | | Fixed: fallback 90,057 |
| 59 | P2 | app/portfolio/page.tsx:333-334,568 | A pick whose asset lookup fails is dropped silently; if all fail the page shows the "Vault Awaits" empty state although the user has picks. | `picks.filter((p) => assets[p.ticker])` | Fixed: fallback asset; picks never dropped |
| 60 | P3 | app/portfolio/page.tsx:207-211 | Portfolio live refresh is capped at 50 tickers by /api/live-prices; larger portfolios are partly valued on snapshot prices without saying so. | | Fixed: chunks of 200 |
| 61 | P0 | DB view public.leaderboard_picks | The view joins `auth.users` and runs with owner rights (no `security_invoker`), and `anon` can SELECT it. Anyone with the public key embedded in the site can list every user's email local part, user id, tickers, pick prices and dates over the REST API. Verified 2026-12-10: unauthenticated request returned 200 with usernames (data not printed). The leaderboard page also shows the email local part as the public username. | `split_part(u.email,'@',1)`; has_table_privilege('anon') = true | Fixed: view dropped; display names only (verified gone) |
| 62 | P1 | portfolio/leaderboard/page.tsx:86-108 | Leaderboard ROI uses the stored snapshot price, not a live quote, so rankings are only as fresh as the last manual daemon run. Combined with #14, a Tel Aviv or Johannesburg pick shows a 100x swing. | `.select('ticker, ..., price')` | Fixed: live quotes |
| 63 | P2 | portfolio/leaderboard/page.tsx:44-71 | "Daily/Weekly/Monthly" filter picks by when they were created, not by performance in that window; a user with one lucky pick ranks first (no minimum picks). | `gte('created_at', thresholdIso)` | Fixed: labelled "Opened in ..." |
| 64 | P3 | portfolio/leaderboard/page.tsx:87-90 | Price lookup ignores `is_hidden` (pickCanonicalAssetRow does prefer visible rows, so low risk). | | Fixed: is_hidden respected |
| 65 | P2 | portfolio/leaderboard/LeaderboardClient.tsx:18-28,123-129 | The "Unlock the Leaderboard" gate is cosmetic: "Preview anyway" shows everything, and the ranking itself includes every user regardless of the stated diversification rule. The bets condition reads localStorage (#1). | | Fixed: real eligibility rule shown; no cosmetic gate |
| 66 | P1 | portfolio/leaderboard/profile/[id]/page.tsx | Every user's holdings are public, with no opt-in or privacy setting; the profile shows the email-derived username (#61) and labels everyone "Elite Investor Profile". | | Fixed: profiles private unless opted in (verified live) |
| 67 | P2 | portfolio/explore/[class]/[ticker]/page.tsx:284-290 | Asset page market cap has no currency marker ("245.00B") while the price above shows ¥ or ₹, so a USD figure reads as local currency. | | Fixed: USD market cap labelled |
| 68 | P2 | portfolio/explore/[class]/[ticker]/page.tsx:301 | 52-week range uses `toFixed(1)`, so sub-$1 assets (most altcoins, penny stocks, FX crosses like JPY=X fine but USDIDR odd) show "0.0 - 0.0". | | Fixed: smart decimals |
| 69 | P3 | portfolio/explore/[class]/[ticker]/page.tsx:87 | Currency is inferred from the ticker suffix instead of the stored `currency` column. | | Fixed: stored currency column |
| 70 | P3 | portfolio/explore/[class]/page.tsx:159-196 | Live refresh covers only the first 100 cards; cards loaded later stay on snapshot prices. Home page never refreshes (#52); explore refreshes every 60s: inconsistent. | | Fixed: all loaded cards, chunks of 200 |
| 71 | P3 | portfolio/explore/[class]/page.tsx:206-216 | "Request an asset" writes to `asset_requests`, but nothing in the app or any script reads that table. | | Fixed: npm run requests lists them |
| 72 | P2 | portfolio/suggestions/layout.tsx:10 | Tab is called "AI Suggestions" but the content is four fixed SQL filters; no AI is involved. | | Fixed: tab renamed |
| 73 | P3 | suggestions/screener, backtest, opportunities pages | Emoji labels on every preset and filter (no-emoji direction). | | Fixed: emoji removed |
| 74 | P2 | portfolio/relativity/page.tsx:770-800 | Insight cards use emoji "stats" and absolute claims ("you are not diversified", "this is true diversification!") drawn from one year of daily returns. The page makes about 10 Yahoo chart calls per visit with no caching. | | Fixed: neutral insights; n/a under 20 shared days |
| 75 | P2 | predictions/page.tsx:394-450 | User-created markets live only in this browser's localStorage, are never resolved, and the creator's stake is auto-placed as a "Yes" bet at 2.0. | `sfh_custom_markets` | Fixed: custom markets removed; server markets only |
| 76 | P1 | components/PickModal.tsx:56-71 + app/actions.ts:753 | Even for honest users, quantity is computed in the browser from the displayed price, while the server stores its own fresh Yahoo price as `picked_at_price`. The two differ, so a new pick shows a non-zero P&L on day one and the leaderboard ROI (price-based) disagrees with the portfolio P&L (quantity-based). The server should derive quantity from amount / its own price. | client `Number(val) / asset.price` | Fixed: server-side quantity |
| 77 | P3 | components/AssetCard.tsx:121 | Card metrics (52W high, MA50/200) use 2 decimals, so sub-$1 assets show $0.00 (same root as #68). | | Fixed: smart decimals |
| 78 | P3 | components/AuthModal.tsx | The sign-in modal has no password reset either (see #55). | | Fixed: forgot-password link |
| 79 | P3 | src (81 emoji across 16 files) | Emoji in UI copy and API labels; heaviest in relativity (24), screener (7), risk-score, backtest and AssetRiskPanel (6 each). For step 4. | node scan | Fixed: 0 emoji left (only the close glyph) |
| 80 | P0 | git history (origin/main) | A legacy Supabase **service_role** JWT was committed in `historical_fetcher.py` (7f85503), `push_all_to_supabase.py` (1558218) and `test_query.js` (814aaf4). It was removed from the files in 966b222 but is still in the history pushed to GitHub. If legacy JWT keys are still enabled on the project, that key grants full database access to anyone who can read the repo or a clone, and a buyer's diligence scan will find it. Not checked: whether the key still works (the safety check blocked the test; I did not retry) and whether the repo is public (`gh` is not logged in). Next step is your call (disable legacy keys in Supabase, and/or rewrite history), since rotation and history rewrites need your explicit approval. | `git log -G` on the service_role JWT pattern; values redacted | Mitigated: legacy JWT keys disabled in Supabase, so the leaked key is dead; history not rewritten |
| 81 | P2 | repo hygiene | Files that `.gitignore` already excludes are still tracked because they were committed earlier: `finance_hub.db`, 6 Lighthouse JSONs, 11 `downloaded_*.txt`, `fetcher_log.txt`, `__pycache__/`. Also tracked: `skills/` (384 files), three 3D-model folders, `scratch/`, `logs/`. 96 files sit at the repo root. | `git ls-files` | Fixed: untracked; .gitignore extended |
| 82 | P2 | root scripts | 12 loose scripts write to the production tables (`clean_db.js`, `clean_market_cap.js`, `seed_live_data.js`, `generate_forex.js`, `generate_scenarios.js`, `insert_*.js`, `fetch_max_forex.js`, `push_all_to_supabase.py`, `historical_fetcher.py`, `test_session.py`, plus `price_daemon.js`). All except the daemon and `scripts/data/*` predate the quality columns, so running one now would write rows without `currency`, `market_cap_usd` or `is_hidden`. About 30 `test_*` and `download_*` scripts are dead. | grep for upsert/insert/update/delete | Fixed: moved to untracked _archive/ |
| 83 | P2 | README.md | README is the create-next-app boilerplate: no setup steps, env var list, data pipeline, cron or architecture notes. | | Fixed: README rewritten |
| 84 | P1 | data pipeline | No scheduled job refreshes `asset_snapshots`. The only cron is the daily AI scenario sync; prices, caps and fundamentals change only when someone runs `npm run daemon` by hand, and `price_history` stopped updating on 2026-08-11 (#15, #37). | vercel.json | Fixed: Vercel cron (top 2,000) and GitHub workflow (all rows) |
| 85 | P3 | next.config.ts | No security headers (CSP, X-Frame-Options, Referrer-Policy) are configured. | | Fixed: CSP, HSTS, frame, referrer, permissions headers (verified) |
| 86 | P0 | portfolio/leaderboard (public) | Signed-out visitors can open the leaderboard and any user's profile. Verified live with no cookies: leaderboard 200 with 4 ranked users and their email-derived names; a profile page 200 listing holdings. This makes #61 visible to anyone, not just API users. | `fetch(..., {credentials:'omit'})` | Fixed: leaderboard and profiles require sign-in (verified 307) |
| 87 | P2 | asset page risk panel | Labelled "AI Risk Analysis", but the score is a fixed formula with no AI. AAPL showed "Strong analyst consensus, buy" next to an analyst target of $312.72, below the $349.82 price; the snapshot target is stale. | live page text | Fixed: renamed Risk Score with a rules-based note |
| 88 | P3 | RelatedMarketsPanel | Correlations of -0.12 to -0.19 are labelled "MOVES OPPOSITE (HEDGE)"; SK hynix appears twice (000660.KS and SKHY); 2222.SR shows no company name. | live page text | Fixed: thresholds, dedupe, cross-asset benchmarks |
| 89 | P3 | predictions | Forex category has 1 market out of 886 (#27: unordered pick of 50 forex/commodity rows). Every /portfolio sub-page has the browser tab title "My Portfolio" or "Explore". | live counts | Fixed: 12 forex markets; per-page titles |

## Live audit (2026-12-10, local production build on port 3100, live database)

- All 16 main routes return 200; unknown route 404; old `/explore` redirects. Signed-out users are redirected from portfolio pages except the leaderboard and profiles (#86).
- Mobile 375px: no horizontal overflow; the sidebar scrolls horizontally on purpose.
- Verified live: #28 (RELIANCE cap $211B on cards vs $194B in screener; Toyota $264B vs $245B), #42 (SPY/QQQ grade D), #43 (default screener 9,048 of 90,057; Crypto 26 of 1,324), #44 (score sort empty past 500), #36 (startups still dated 2026-09-01, OpenAI $157B, Klarna "IPO 2026"), #61/#86 (public leak).
- Working correctly: live prices on asset pages, 6-month backtest (Yahoo refresh), correlation matrix, search ranking, odds maths (outcomes sum to 100), class counts.

## Summary

| Severity | Count |
|---|---|
| P0 (security, privacy, wrong data) | 8: #13, #18, #19, #36, #50, #61, #80, #86 |
| P1 (broken or clearly wrong) | 14 |
| P2 (misleading UX, edge case) | 39 |
| P3 (cleanup) | 28 |
| Total | 89 |

## After-audit (2026-12-10, buyer-style, after all fixes)

Method: production build on port 3100 against the live database. Hostile input sent to every public API while signed out. Auth gating and redirects checked with curl. Database policies, grants and advisors reviewed. Results compared with raw Yahoo data. Dependency audit, secret scan of the whole diff, typecheck, lint and build.

### New issues found and fixed

| # | Sev | Issue | Fix |
|---|---|---|---|
| A1 | P0 | Picks ignored stock splits: 8316.T showed -55% after a 2:1 split (true move about -10%). This also skewed the leaderboard. | `lib/pick-splits.ts` runs in the daily cron. It multiplies quantity and divides entry price by the ratio and keeps a per-pick checkpoint, so a split is never applied twice. Dry run, apply and rerun all checked. |
| A2 | P1 | Pick constraints were NOT VALID; one legacy $3.43M pick blocked updates to its row. | Scaled to the $1M cap with the return unchanged; both constraints validated. |
| A3 | P1 | Public text reached Supabase's Cloudflare firewall. SQL-looking input made the server's own IP look hostile, which risked blocking the site for everyone. | Screener class and sector filters are whitelisted (400 otherwise). Search goes through `sanitizeSearchTerm` (64 chars, ticker symbols only, no `1=1` or `--`). Logs are truncated. |
| A4 | P1 | `get_asset_class_counts()` was SECURITY DEFINER and callable by anon, unused, and counted hidden rows. | Dropped. |
| A5 | P2 | PostCSS advisories (1 high, 1 moderate) via Next's bundled copy. | npm override; `npm audit`: 0 vulnerabilities. |
| A6 | P2 | The auth callback echoed raw Supabase errors, and `/login?error=` displayed any text. | Fixed messages only, whitelisted on the login page. |
| A7 | P2 | The odds-moved 409 response exposed the internal settlement rule. | Public market shape only. |
| A8 | P2 | Related markets only compared against mega caps, so AAPL showed nothing. | Fixed cross-asset benchmarks added: AAPL now shows SPY +0.34 and crude oil -0.23. The maths matched raw Yahoo exactly. |
| A9 | P2 | Table grants were wider than the policies: anon held write grants and requests had no length limit. | Grants revoked; length checks on `asset_requests`, matched in the form. |
| A10 | P3 | Scenario apply validated input before checking sign-in. | Sign-in checked first (401). |
| A11 | P3 | No robots.txt or sitemap. | Added; signed-in areas disallowed. |
| A12 | P2 | Sector was missing for about 26,400 of 44,000 visible stocks (99.9% of Indian), so sector filters hid them. | `scripts/data/backfill-sectors.mjs` fills blanks from Yahoo profiles and never overwrites. Applied: 26,436 rows checked, 19,366 filled, 0 errors. Sector coverage is now Indian 98.5% (was 0.1%), US 96.9% and international 77%. The rest have no profile on Yahoo. Indian plus Technology now returns 277 stocks (was 0). |
| A13 | P3 | Suggestion sub-pages shared one tab title; the backtest had no method note; the AI scenario was labelled "Trending Now". | Titles, disclosure and label fixed. |

### Verified working (evidence)

- **Security:**
  - Signed out: `/portfolio`, the leaderboard and predictions redirect to `/login?next=...`; explore and asset pages are public.
  - `/api/predictions` returns 401, and cron routes without the secret return 401.
  - Rate limit: 429 after 120 requests per minute per IP.
  - Oversized bodies get 413; bad input gets 400.
- **Headers:** CSP, HSTS, X-Frame-Options DENY, Referrer-Policy and Permissions-Policy are set, `x-powered-by` is removed, and no CSP violations occurred on the main pages.
- **Data:**
  - Pence, agorot and yen are handled correctly.
  - USD caps use live FX.
  - The cron refreshed 2,000 rows in 6.6s, and the written values match live quotes.
  - Screener: 89,920 rows by default, 1,324 for crypto, and score sort pages past row 600.
- **Predictions:**
  - Bad stake and outcome rejected; odds-moved returns 409.
  - Bet, then cancel within 5 minutes, refunds exactly.
  - Second cancel refused; faucet limit enforced.
- **Leaderboard:** display-name save works under RLS; another user's private profile shows "keeps their picks private".
- **Repo:** secret scan of the full diff is clean; `.env` is ignored; `.env.example` is provided.

### Remaining, by design or needing the owner

- **#31:** AI scenario sync is open to any signed-in user, with a global cooldown.
- **Leaked-password protection** (Supabase Auth setting) needs a dashboard toggle.
- **Secrets and deployment:**
  - GitHub secrets `NEXT_PUBLIC_SUPABASE_URL` and `SB_SECRET` must be added.
  - `CRON_SECRET` must be set in Vercel.
  - The scheduled workflow runs from the default branch, so merge to `main`.
- **`price_history`** (492 MB, no longer read) can be dropped to cut database size by about 80%. This is irreversible, so it is left to the owner.
- **Tables without RLS policies:** `dynamic_scenarios` and `price_history` have RLS on with no policy. This is intentional: they are server-only, read through the service key.
- **Lint:** 219 warnings, all `no-explicit-any`, and 0 errors. This is type-safety debt, not a runtime fault; a follow-up should type these.
- **Yahoo Finance** is unofficial, with no SLA (stated in the README).

## Universe expansion (2026-12-11)

- Visible listings: 90,057 -> 170,837 (142,772 primary, 28,065 other-exchange listings). Every visible row priced by the refresh of 2026-12-11; 0 rows without a price, 0 duplicate tickers.
- ETF class renamed Funds (sub-classes ETF 21,365 and Mutual Fund 36,353). 8,688 mutual funds moved out of Bond.
- Hidden: about 2,000 Hong Kong warrants and bull/bear contracts (the rule had lost its backslashes and never matched), 11 index-value feeds filed as funds, 27 OTC shells typed as funds.
- price_history (stale since 2026-08-11, unused) dropped with the owner's approval after a verified local backup; database 611 MB -> 140 MB.
- Apply backup: scripts/data/out/backup-2026-12-10T18-52-48-935Z-expand.jsonl; new rows carry source 'expand-2026-12-10:*' for undo.

## Other-exchange market values (2026-12-11)

- 429 other-exchange listings carried a market value more than 3x off their main listing (TRE.VI $5.6T vs TRE.MC $2.8B; VOD.BA $357B vs VOD.L $34.6B), and some showed near the top of International stocks.
- Fix (migration 20261211_10): share listings now take the main listing's USD market value via `sync_secondary_market_caps()`, run once (23,216 rows) and after every nightly refresh pass. Callable by the service role only.
- 68 index feeds and 20 share rows grouped under an unrelated fund were un-grouped (made main listings). TRE.VI and RTL.VI hidden as broken quotes.
- After: 1 listing remains more than 3x off. Backup: scripts/data/out/backup-2026-12-11-secondary-caps.jsonl.

## Foreign copies among main listings (2026-12-11)

- Tool: `scripts/data/regroup-foreign-copies.mjs` (dry run by default, `--apply` backs up first). A main listing becomes an other-exchange listing of its home listing only with a confirming signal: same company country with the copy abroad or on a minor venue (78), same name and market value within 20% (5), or a foreign-share venue ticker with matching name and value (4: BAC.SW, KHC.SW, RGLD.SW, SPCX.WA). US ADRs on the main US exchanges and Shanghai/Hong Kong A/H pairs stay main listings.
- Applied: 87 copies plus 83 of their other listings re-pointed (170 rows), 169 values synced. 29 London order-book copies with no home listing hidden, including 0RJ4.IL Uniper ($423B on Yahoo's 8.3B-share count; real value about EUR 16B). Visible: 170,806.
- Rejected while testing: ticker-only matching merged unrelated companies (RKT.L Reckitt / RKT Rocket, EQT.ST / EQT Corp, SMG.SW / SMG, IAM.SN / IAM); fixed by requiring name agreement on foreign-share venues only.
- Open: FORION20.MX value is twice price x shares in Yahoo's data ($48B vs about $24B); SKHY's US line is valued above Seoul ($879B vs $621B) because it trades at a premium. A nightly price x shares sanity check would catch the first kind.
- Backup: scripts/data/out/backup-2026-12-11T16-08-52-956Z-regroup.jsonl.

## Nightly market value guard (2026-12-11)

- Measured on the top 8,000 main share listings: 7,313 match price x shares (0.67-1.5x). Of the rest, most are legitimate: several share classes (Alphabet 2.1x, Berkshire, Merck KGaA), Chinese A/H companies whose share count covers one class (China Mobile 24x), preferred shares carrying the whole company's value (WFC-PC). FORION20.MX (2.0x) is indistinguishable from Alphabet by this ratio, so no automatic correction by ratio.
- Added to price_daemon.js: a value that jumps more than 3x while the price moves under 50% keeps whichever value (stored or new) is closer to price x shares; without a share count the stored value stays. Tested on 5 synthetic cases (glitch held, Yahoo correction accepted, split accepted, normal day, no share count). Dry run on a third of the universe held 6 of 56,960 rows, all checked correct (ROXIF $33M vs Yahoo $11.9B; E3X1.F Expedia $29B vs $1.3B).
- The nightly log also lists share rows more than 5x away from price x shares, for review only.
- Open: preferred shares (WFC-PC, ALL-PH, KEY-PK) show the whole company's value; they could become other-exchange listings of the common share.

## Preferred shares (2026-12-11)

- `scripts/data/regroup-preferreds.mjs`: 331 US preferred shares (Yahoo tickers like WFC-PC) became other listings of their common stock, so they no longer rank as separate companies (WFC-PC showed $101B as a main listing). 44 preferreds whose common stock is not in the table (trusts, private parents) stay as they are; none carries a value. Backup: scripts/data/out/backup-2026-12-11T16-48-59-095Z-preferreds.jsonl.
- Fallback counts in src/lib/constants.ts updated to 170,806 visible.

## Buyer test round (report dated 2026-12-12, fixed 2026-12-14)

26 cases, 6 failed. All six fixed:

- TC26 Risk Score showed nothing for NVDA: clicking a ticker and then Analyze cancelled the first request, and the cancelled one switched off the loading state while the second was still running (first production call measured at 11.9 s). Only the latest request now ends loading, a repeat click for the running ticker is ignored, progress and every failure show a message, and Try again re-runs the same ticker. The API looks the ticker up by index (it scanned all 204,000 rows) and stops waiting for Yahoo after 6 s, scoring the stored snapshot instead.
- TC10 long prices: type size follows the price length; whole-unit currencies (KRW, JPY...) drop ".00".
- TC11 long names: up to three lines, full name on hover. Yahoo's short names are cut at 31 characters, so fund share classes were stored with identical names; new column `long_name` (migration 20261214_11, `scripts/data/fill-long-names.mjs`) holds the full name for 84,938 rows. 14,076 rows that had no name at all (2222.SR, WELL, PLD) got one. Undo list: scripts/data/out/backup-2026-12-14T15-50-45-350Z-long-names.json.
- TC12 LIVE label: `src/lib/quote-status.ts`. Live only when the exchange is in session and the quote is under five minutes old; otherwise Delayed, Last close with the exchange's trading date, or Daily NAV for mutual funds.
- TC13 filter bar: solid background.
- TC14 counts: thousands separators on both Load more counters.

Checked on a local production build: 320 home cards at 375, 1024 and 1920 px, and Explore at 375 to 1280 px, with no cut-off prices or names. Risk Score was replayed with a slowed, failing and offline server.

## Second test round: areas the buyer did not cover (2026-12-14)

Search, sorting, metric menus, sign-in, password reset and mobile. Sign-in was tested on a local build with the auth server's replies simulated; no account was created and no real sign-in was performed.

| Area | Failed before | Now |
|---|---|---|
| Search | "loreal", "mcdonalds", "L'Oreal", "Space Exploration Technologies Corp" found nothing. "nestle" missed Nestlé, "google" and "facebook" missed Alphabet and Meta, "V" and "BRK.B" did not lead with the exact ticker | Ignores case, accents and punctuation, also searches full names, and puts the exact ticker or well-known name first (`src/lib/search-filter.ts`, shared by home, Explore, quick search and the screener) |
| Sorting | "Volume" sorted by market cap. "Price" and "52W High" compared yen with dollars. P/E led with values above 100,000; zero ("no data") led the ascending order | Sort keys come from the read-only view `browse_rows`. "Volume" is replaced by "Revenue Growth", "52W High" by "Near 52W High" (price as a share of its high) |
| Errors | A failed load read "No assets found" | Shows the error and a Try again button |
| Pinned bar | The search row sat behind the top menu | Pinned below the menu. Sector and region rows scroll away so the bar stays short |
| Menus | Metrics opened off the left edge on phones; menus ignored Escape and outside clicks | Fits from 320px, scrolls inside, closes on Escape and outside click |
| Sign in / up | Raw service errors, an old error stayed after switching mode, the pop-up had no 8-character rule, its fields had no labels | Plain messages (`src/lib/auth-errors.ts`), cleared on switch, same rule in both forms, labelled |
| Password reset | With no connection the page stayed on "Checking your reset link..." | Says so and offers Try again |
| Mobile | iPhone Safari zooms in on fields under 16px | Fields are 16px on phones. No sideways scrolling at 375px on the 13 pages opened |

Data: Yahoo reports no currency for some Santiago, Cairo and other listings and they were stored as US dollars ("Eli Lilly, $1,427,900"). 60 took the currency of their ordinary line and became other listings of it; 388 had no reliable currency and are hidden (`currency_not_reported`). Script: `scripts/data/fix-unreported-currency.mjs`, which saves a backup. The nightly job no longer assumes dollars when the currency is missing.

Speed: live home searches took 3 to 5 seconds. The two database queries now run together and sparklines get at most 1.5 seconds; a card whose history arrives later shows without one.

Known limits: `browse_rows` uses fixed exchange rates from 2026-12-14, for ordering by price only. The investor profile page, real sign-in emails and Google sign-in were not tested.

## Leaderboard and predictions (2026-12-16)

| Area | Before | Now |
|---|---|---|
| Leaderboard filters | Each button reloaded the page from a server in Washington while the database is in Mumbai. Buttons filtered by the date a pick was made, so "7 days" had 1 pick and "24 hours" none | Buttons show the return over that period. All four periods load together and switch at once |
| Leaderboard list | An audit rule (3 picks in 2 asset classes) hid 4 of 5 investors | Everyone is listed; 3 picks earn a rank |
| Speed | Live functions ran in `iad1` | `vercel.json` runs them in `bom1`. Scores are cached for 2 minutes and the page has a loading state |
| Events | 516 markets, 24 of them sports | 1,142 on the day of the change: 612 sports (28 live, 584 upcoming in 49 leagues) and 530 others |
| API allowance | Every server instance called the sports APIs on its own timer, enough to use up both free plans | Shared store (`feed_cache`) with one caller at a time and a daily budget |
| Football settlement | Used a bulk lookup that the free plan refuses, so football bets could only be voided after 3 days. None had been placed | One lookup per game |
| Ties and overtime | A tie in a two-way market lost both sides | A tie is void. Regulation-time draw prices are not offered where the final score includes overtime |
| Create market | Commit 9827dec had replaced free-form markets with price targets only | Both exist. Free-form markets take any question, a price set by the user, a closing time and an optional bet, and are stored in the database |
| Predictions page | Cards flashed back to placeholders every minute | Refreshes in place. Added Live/Upcoming and league filters |

Checked: final-score rules against 377 real games from 2026-12-15 in four sports (including overtime, penalties, postponed and cancelled games); database functions in a rolled-back transaction; filters and the create, bet and settle flow in a local production build with a simulated wallet, at desktop and 375px.

Not used: Polymarket and Kalshi data, because Polymarket's terms bar financial-technology companies from using its data without a written agreement. Yahoo Sports has no public API. Cricket, boxing, MMA and most tennis are left out because The Odds API gives no final scores for them, so bets could not be settled.
