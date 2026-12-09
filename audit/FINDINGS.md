# Full code review and platform audit

Started 2026-12-10. Every `src/` file read line by line; root scripts read for writes, secrets and use.
Severity: **P0** wrong data / security / data loss · **P1** broken feature or visible bug · **P2** misleading UX, edge case · **P3** cleanup.
Nothing here is fixed yet; fixes follow approval.

## Findings

| # | Sev | File:line | Finding | Evidence |
|---|---|---|---|---|
| 1 | P1 | context/BettingContext.tsx (whole) | Predictions wallet and bets live only in browser localStorage, not keyed by user: another account on the same browser inherits them, clearing storage wipes them, and nothing is on the server. | lines 61-98: `sfh_virtual_balance` / `sfh_active_bets` |
| 2 | P1 | context/BettingContext.tsx:161 | A pending bet can be cancelled for a full refund at any time, including after its market has moved or closed: a free option that makes results meaningless. | `cancelBet` only checks `status === "Pending"` |
| 3 | P2 | context/BettingContext.tsx:149 | `topUpBalance` adds $10,000 with no limit, so the virtual balance (and any leaderboard built on it) can be inflated at will. | default `amount = 10000`, no cap |
| 4 | P2 | context/BettingContext.tsx:119 | `placeBet`/`deductStake` check `balance` from the render closure; two fast clicks can both pass and push the balance below zero. | `roundedStake > toCents(balance)` uses stale state |
| 5 | P2 | hooks/useCountUp.ts:18-27 | Every new target animates from 0, so each live price update visibly drops the price toward 0 and climbs back (seen: AAPL card showing $257 then $343 on the way to $351). | `setCount(target * ease)` has no start value |
| 6 | P2 | utils/supabase/middleware.ts:44 | Signed-out users sent to `/login` lose where they were going (no return path), and an auth-service error lets the request through to gated pages (fail-open). | redirect without `next`; catch returns the response |
| 7 | P3 | middleware.ts:28 | Rate-limit key trusts the first `x-forwarded-for` value; `x-real-ip` (set by Vercel) is the reliable client IP. | |
| 8 | P2 | lib/dynamic-scenarios-sync.ts:229,345 | AI scenarios publish projected returns ("$1,000 -> ~$1,085", up to 60%) and confidence labels: reads as investment advice; a buyer's counsel will flag it. | prompt schema + clamp to [-50, 60] |
| 9 | P3 | lib/dynamic-scenarios-sync.ts:148,280 | Marquee and validation lookups do not filter `is_hidden`, so a scenario can recommend a hidden (delisted or duplicate) row. | `.in('ticker', ...)` without `is_hidden` |
| 10 | P3 | lib/dynamic-scenarios-sync.ts:210,461 | Scenarios carry an emoji field (default 📊), against the no-emoji direction. | |
| 11 | P3 | lib/asset-utils.ts:63-66,85 | Search aliases are inconsistent: DOW -> DIA but "DOW JONES" -> ^DJI, NASDAQ -> QQQ; INFY maps to INFY.NS although INFY is itself a live NYSE ticker. | |
| 12 | P3 | lib/asset-utils.ts:331 | `FX_TO_USD_DIVISOR` is a fixed table (INR 85 vs live ~92); still used by PortfolioRing and portfolio totals. | |
| 13 | P0 | app/actions.ts:731-753 | `createAuthoritativePick` trusts the client's `quantity`: a user can send amount=100, quantity=1,000,000 and the pick is valued at price x 1,000,000. Amount is also unbounded. This breaks the portfolio and leaderboard. | `quantity: Number.isFinite(safeQty) && safeQty > 0 ? safeQty : safeAmount / authPrice` |
| 14 | P2 | app/actions.ts:715 | Pick price scales only London pence; Tel Aviv (ILA) and Johannesburg (ZAc) quotes are stored 100x too high. | `isPence = quote.currency === 'GBp'` only |
| 15 | P1 | app/actions.ts:591-645 | Card sparklines and the "change %" on every home/explore card come from `price_history`, whose newest row is 2026-08-11 (3.09M rows, 33,531 tickers, none updated in the last 14 days). Cards therefore show an 8-day move from August as if it were current. (Corrected: an earlier note said the table was empty.) | SQL: max(date)=2026-08-11 |
| 16 | P2 | app/actions.ts:357,362 | "Div Yield" sort orders raw `dividend_yield`, which still mixes fraction (0.05) and percent (5) rows where Yahoo had no yield, so the order is wrong. | normalisation only happens after sorting, in `mapRowToAsset` |
| 17 | P3 | app/actions.ts:255 | `fetchAssetsByTickers` is a public server action that accepts an unbounded ticker array. | no length cap |
| 18 | P0 | predictions (whole feature) | Bets never settle. No code anywhere sets a bet to `Won` or `Lost`, so every stake stays Pending forever, the win rate and ROI on the predictions page are always empty, and the "oracle feeds verify outcomes on settlement" text in CreatePredictionModal.tsx:207 is false. | grep: `"Won"` is only read (predictions/page.tsx:511), never written |
| 19 | P0 | api/odds/route.ts:84-175,178-542,545-686 | About 60 hardcoded "curated" markets carry headlines credited to real publishers (Reuters, Bloomberg, FT, WSJ, The Athletic) with no link, date or check that they were ever published. Several are out of date as of 2026-12-10: "before Q4 2026", "China Q3 GDP", "College football Week 7", US debt above $36.5T "before end of 2026" (already well past). Fabricated or dated attributions to real outlets are a legal and credibility risk. | static arrays, `newsSource: 'Reuters / Bloomberg'` |
| 20 | P1 | api/odds/route.ts:739,764,805,855,870,926,942,983,1022 | Every "pool size" is invented from a formula (fixture id mod 500, price x 3, index x 600). It is shown to users as if real money were staked. | `poolSize: 95000 + ((f.fixture.id % 500) * 220)` |
| 21 | P1 | api/odds/route.ts:852,867,923,939,1019,1058,1127 | Price-target markets use the same fixed odds whatever the distance to target or the asset's volatility (BTC +5% in a week and a stable coin +8% both get 2.05/1.78), so the displayed probabilities mean nothing. | literal `odds: 2.05` etc. |
| 22 | P2 | api/odds/route.ts:916-921 | "[LIVE] session" equity markets are labelled Live with "Market Close (4PM EST)" at all hours, including weekends and holidays. | no market-hours check |
| 23 | P2 | api/odds/route.ts:788-804 | Bookmaker h2h lines drop the Draw outcome for football, so a three-way market is shown as two-way and the implied probabilities are re-normalised wrongly. | only home/away outcomes kept |
| 24 | P2 | api/odds/route.ts:747-757 | Kick-off times are formatted on the server (`toLocaleTimeString` in UTC on Vercel) and shown as "Today, 19:30" with no time zone; the fixture date uses the UTC day. | |
| 25 | P3 | api/odds/route.ts:1,9 | `revalidate = 60` is ignored because the route is `force-dynamic`; every visit makes up to about 600 live quote lookups. | |
| 26 | P3 | api/odds/route.ts:975 | Indian markets say "NSE:" for BSE (.BO) tickers too. | |
| 27 | P3 | api/odds/route.ts:995-1002 | Forex/commodity markets pick an arbitrary 50 rows (no ordering). | |
| 28 | P2 | api/live-prices/route.ts:7-11,60-62 | The live-prices route still uses the fixed FX table (INR 85 etc.) for market caps and scales only GBp, unlike `lib/live-quotes.ts`, so the same stock's cap differs between the card refresh and the screener (RELIANCE $211B vs $194B). | |
| 29 | P2 | api/dynamic-scenarios/apply/route.ts:80-83,107,124 | Applying a scenario prices picks from the stored snapshot (not live) and falls back to the price saved inside the scenario JSON, which can be hours or days old; no `is_hidden` filter, so a hidden duplicate row's price can be used. | `.in('ticker', presetTickers)` |
| 30 | P2 | api/dynamic-scenarios/apply/route.ts:93-117 | Weights are normalised over the assets that are not already held, so a user who holds some of the basket gets the whole amount spread over the rest. The response does report the skipped tickers. | |
| 31 | P3 | api/dynamic-scenarios/sync/route.ts:14-22 | Any signed-in user can trigger the LLM news sync (cooldown applies, but it costs Groq/GNews calls). | |
| 32 | P3 | api/log-error/route.ts | Public, unauthenticated, unlimited body: anyone can flood server logs. | |
| 33 | P2 | api/correlation/route.ts:311-316,375-378 | The compare-mode lookups don't filter `is_hidden` and take whichever duplicate row comes back first for the name and class. | |
| 34 | P3 | api/correlation/route.ts:187-189 | The Yahoo fallback in the batch path keeps non-finite closes (no `Number.isFinite` filter, unlike the single path at line 133). | |
| 35 | P2 | api/backtest/route.ts:56-64,96 | "Backtest" is just the 6-month price return of the top 40 by market cap that match the filters: no rebalancing, dividends or costs. The label overstates it. Survivorship: only assets that are listed today. | |
| 36 | P0 | api/startups/route.ts:21-400 | All 23 startups are hardcoded with 2024-era figures under `lastUpdated: '2026-09-01'`, a date that implies a freshness the data does not have. Known-wrong as of my knowledge: Klarna and Figma listed in 2025 (shown here as pre-IPO, and odds.ts:392 still asks whether Figma will "re-file"); OpenAI is shown at $157B and Anthropic at $61B, both far below their 2025 rounds. A buyer will spot this in minutes. | static array |
| 37 | P1 | api/portfolio/route.ts:70-132 | `return_6m` is read from `price_history` with no staleness check, so the "6M return" covers roughly Feb-Aug 2026, not the last six months; tickers with no history show 0. Weights are equal (1/n) whatever was actually invested. Verified: AAPL 2.57%, BTC-USD 0. | `const weight = 1 / assets.length` |
| 38 | P2 | api/portfolio/route.ts:22-29,146-165 | Stress tests are fixed hand-picked percentages per class (e.g. Crypto -45% in a recession), not derived from data; shown as if modelled. Emoji labels. | `SCENARIO_IMPACTS` |
| 39 | P2 | api/portfolio/route.ts:53-56 | `select('*')` returns `market_cap` in local currency (not the USD alias) and does not prefer visible rows before dedupe. | |
| 40 | P2 | api/risk-score/route.ts:16-40,462 | Same fixed FX table as #28: the risk page overwrites the stored USD cap with one converted at the stale rate. | |
| 41 | P2 | api/risk-score/route.ts:51-63,285,329 | Two grading scales: Index/Commodity/Forex/Bond/Crypto use an 11-step A+..F scale, Stocks/ETF/REIT a 5-step A..F scale. A score of 79 is "A-" for an index and "B" for a stock. | |
| 42 | P1 | api/risk-score/route.ts:309-326 | ETFs fall through to the company-fundamentals model. Verified live: SPY and QQQ score 42/100 "D" (earn 0) while the S&P 500 index itself scores 75 "A-". | no ETF branch |
| 43 | P1 | api/screener/route.ts:75-77 | The default screener sort (revenue growth) drops every row with no revenue growth. Verified live: 9,048 results instead of 90,057, all Stocks; the Crypto filter shows 26 of 1,324. | `.lt('revenue_growth', 10)` |
| 44 | P2 | api/screener/route.ts:79-83,178 | "Investment score" sort only ranks the top 500 by market cap; later pages are empty and the total reads 500. | `.range(0, 499)` |
| 45 | P2 | api/screener/route.ts:142-148 vs api/risk-score | The screener's "investment score" uses a different formula (40/40/10/10) from the risk-score page (25/25/25/25), so the same asset shows two different scores. | |
| 46 | P2 | api/scenario/route.ts:238-243 | Scenario anchor lookups skip the `is_hidden` filter and use snapshot prices; commodities are sorted by price (gold first because it is expensive), which is meaningless. | |
| 47 | P2 | api/suggestions/route.ts:50-108 | Labels overstate: "Top Performers" are ranked by revenue growth, not price performance; "Safe Bets" is a recommendation label; "Trending Crypto" is just the top by market cap. Snapshot prices, not live. | |
| 48 | P2 | api/opportunities/route.ts:183-248 | Labels contain emojis and "Strong Analyst Upside" / "Undervalued Growth" read as recommendations (see #8). | |
| 49 | P3 | api/search/route.ts:165 | Search results show the snapshot price, which can differ from the live price on the asset page. | |
| 50 | P0 | DB policy user_picks (insert/update) | RLS lets any signed-in user INSERT and UPDATE their own `user_picks` rows directly with the public key. From the browser console a user can set `picked_at_price`, `amount` and `quantity` to anything, which bypasses the "authoritative price" server action entirely and lets them fake returns on the leaderboard. Writes should go only through the server (service role); keep select and delete for owners. | pg_policy: "Users can insert/update their own picks" |
| 51 | P1 | app/SuperFinanceHub.tsx:752 | The footer says data "is refreshed periodically throughout the day"; nothing refreshes it on a schedule (the daemon is run by hand), and snapshot fields such as P/E and dividends can be weeks old. It also credits NSE and CoinGecko as sources, which the code does not call. | footer copy; no cron for asset_snapshots |
| 52 | P2 | app/SuperFinanceHub.tsx:246-278 | Live prices are fetched once per ticker per visit (a ref blocks refetch), so "Live Market Quotes" never update while the page is open. | `fetchedLiveTickersRef` |
| 53 | P2 | app/SuperFinanceHub.tsx:136-143 | Clicking any asset card on the public home page forces sign-up; a visitor cannot see one asset's detail without an account. | `openAuthModal(detailUrl)` |
| 54 | P3 | app/SuperFinanceHub.tsx:359-362, portfolio/page.tsx:137-144 | Flag and symbol emojis in the stock sub-class chips and scenario menu. | |
| 55 | P1 | app/login/page.tsx | No "forgot password" flow: an email user who forgets the password is locked out. Login always lands on /portfolio, ignoring where the user came from. | no `resetPasswordForEmail` anywhere |
| 56 | P2 | app/login/page.tsx:264-280 | A visible "Phone OTP" tab opens a "Coming Soon" placeholder: unfinished feature shown to users and buyers. | |
| 57 | P3 | app/layout.tsx:18, portfolio/layout.tsx:5 | Product name is inconsistent: "Fin — Prediction Marketplace", "Super Finance Hub", "FIN". The meta description says "Zero opinions" while the app ships "Safe Bets", "Consider Reducing" and AI projections. | |
| 58 | P3 | app/page.tsx:67 | Fallback total count is a hardcoded 150000 (the real visible count is 90,057). | |
| 59 | P2 | app/portfolio/page.tsx:333-334,568 | A pick whose asset lookup fails is dropped silently; if all fail the page shows the "Vault Awaits" empty state although the user has picks. | `picks.filter((p) => assets[p.ticker])` |
| 60 | P3 | app/portfolio/page.tsx:207-211 | Portfolio live refresh is capped at 50 tickers by /api/live-prices; larger portfolios are partly valued on snapshot prices without saying so. | |
| 61 | P0 | DB view public.leaderboard_picks | The view joins `auth.users` and runs with owner rights (no `security_invoker`), and `anon` can SELECT it. Anyone with the public key embedded in the site can list every user's email local part, user id, tickers, pick prices and dates over the REST API. Verified 2026-12-10: unauthenticated request returned 200 with usernames (data not printed). The leaderboard page also shows the email local part as the public username. | `split_part(u.email,'@',1)`; has_table_privilege('anon') = true |
| 62 | P1 | portfolio/leaderboard/page.tsx:86-108 | Leaderboard ROI uses the stored snapshot price, not a live quote, so rankings are only as fresh as the last manual daemon run. Combined with #14, a Tel Aviv or Johannesburg pick shows a 100x swing. | `.select('ticker, ..., price')` |
| 63 | P2 | portfolio/leaderboard/page.tsx:44-71 | "Daily/Weekly/Monthly" filter picks by when they were created, not by performance in that window; a user with one lucky pick ranks first (no minimum picks). | `gte('created_at', thresholdIso)` |
| 64 | P3 | portfolio/leaderboard/page.tsx:87-90 | Price lookup ignores `is_hidden` (pickCanonicalAssetRow does prefer visible rows, so low risk). | |
| 65 | P2 | portfolio/leaderboard/LeaderboardClient.tsx:18-28,123-129 | The "Unlock the Leaderboard" gate is cosmetic: "Preview anyway" shows everything, and the ranking itself includes every user regardless of the stated diversification rule. The bets condition reads localStorage (#1). | |
| 66 | P1 | portfolio/leaderboard/profile/[id]/page.tsx | Every user's holdings are public, with no opt-in or privacy setting; the profile shows the email-derived username (#61) and labels everyone "Elite Investor Profile". | |
| 67 | P2 | portfolio/explore/[class]/[ticker]/page.tsx:284-290 | Asset page market cap has no currency marker ("245.00B") while the price above shows ¥ or ₹, so a USD figure reads as local currency. | |
| 68 | P2 | portfolio/explore/[class]/[ticker]/page.tsx:301 | 52-week range uses `toFixed(1)`, so sub-$1 assets (most altcoins, penny stocks, FX crosses like JPY=X fine but USDIDR odd) show "0.0 - 0.0". | |
| 69 | P3 | portfolio/explore/[class]/[ticker]/page.tsx:87 | Currency is inferred from the ticker suffix instead of the stored `currency` column. | |
| 70 | P3 | portfolio/explore/[class]/page.tsx:159-196 | Live refresh covers only the first 100 cards; cards loaded later stay on snapshot prices. Home page never refreshes (#52); explore refreshes every 60s: inconsistent. | |
| 71 | P3 | portfolio/explore/[class]/page.tsx:206-216 | "Request an asset" writes to `asset_requests`, but nothing in the app or any script reads that table. | |
| 72 | P2 | portfolio/suggestions/layout.tsx:10 | Tab is called "AI Suggestions" but the content is four fixed SQL filters; no AI is involved. | |
| 73 | P3 | suggestions/screener, backtest, opportunities pages | Emoji labels on every preset and filter (no-emoji direction). | |
| 74 | P2 | portfolio/relativity/page.tsx:770-800 | Insight cards use emoji "stats" and absolute claims ("you are not diversified", "this is true diversification!") drawn from one year of daily returns. The page makes about 10 Yahoo chart calls per visit with no caching. | |
| 75 | P2 | predictions/page.tsx:394-450 | User-created markets live only in this browser's localStorage, are never resolved, and the creator's stake is auto-placed as a "Yes" bet at 2.0. | `sfh_custom_markets` |
| 76 | P1 | components/PickModal.tsx:56-71 + app/actions.ts:753 | Even for honest users, quantity is computed in the browser from the displayed price, while the server stores its own fresh Yahoo price as `picked_at_price`. The two differ, so a new pick shows a non-zero P&L on day one and the leaderboard ROI (price-based) disagrees with the portfolio P&L (quantity-based). The server should derive quantity from amount / its own price. | client `Number(val) / asset.price` |
| 77 | P3 | components/AssetCard.tsx:121 | Card metrics (52W high, MA50/200) use 2 decimals, so sub-$1 assets show $0.00 (same root as #68). | |
| 78 | P3 | components/AuthModal.tsx | The sign-in modal has no password reset either (see #55). | |
| 79 | P3 | src (81 emoji across 16 files) | Emoji in UI copy and API labels; heaviest in relativity (24), screener (7), risk-score, backtest and AssetRiskPanel (6 each). For step 4. | node scan |
| 80 | P0 | git history (origin/main) | A legacy Supabase **service_role** JWT was committed in `historical_fetcher.py` (7f85503), `push_all_to_supabase.py` (1558218) and `test_query.js` (814aaf4). It was removed from the files in 966b222 but is still in the history pushed to GitHub. If legacy JWT keys are still enabled on the project, that key grants full database access to anyone who can read the repo or a clone, and a buyer's diligence scan will find it. Not checked: whether the key still works (the safety check blocked the test; I did not retry) and whether the repo is public (`gh` is not logged in). Next step is your call (disable legacy keys in Supabase, and/or rewrite history), since rotation and history rewrites need your explicit approval. | `git log -G` on the service_role JWT pattern; values redacted |
| 81 | P2 | repo hygiene | Files that `.gitignore` already excludes are still tracked because they were committed earlier: `finance_hub.db`, 6 Lighthouse JSONs, 11 `downloaded_*.txt`, `fetcher_log.txt`, `__pycache__/`. Also tracked: `skills/` (384 files), three 3D-model folders, `scratch/`, `logs/`. 96 files sit at the repo root. | `git ls-files` |
| 82 | P2 | root scripts | 12 loose scripts write to the production tables (`clean_db.js`, `clean_market_cap.js`, `seed_live_data.js`, `generate_forex.js`, `generate_scenarios.js`, `insert_*.js`, `fetch_max_forex.js`, `push_all_to_supabase.py`, `historical_fetcher.py`, `test_session.py`, plus `price_daemon.js`). All except the daemon and `scripts/data/*` predate the quality columns, so running one now would write rows without `currency`, `market_cap_usd` or `is_hidden`. About 30 `test_*` and `download_*` scripts are dead. | grep for upsert/insert/update/delete |
| 83 | P2 | README.md | README is the create-next-app boilerplate: no setup steps, env var list, data pipeline, cron or architecture notes. | |
| 84 | P1 | data pipeline | No scheduled job refreshes `asset_snapshots`. The only cron is the daily AI scenario sync; prices, caps and fundamentals change only when someone runs `npm run daemon` by hand, and `price_history` stopped updating on 2026-08-11 (#15, #37). | vercel.json |
| 85 | P3 | next.config.ts | No security headers (CSP, X-Frame-Options, Referrer-Policy) are configured. | |
| 86 | P0 | portfolio/leaderboard (public) | Signed-out visitors can open the leaderboard and any user's profile. Verified live with no cookies: leaderboard 200 with 4 ranked users and their email-derived names; a profile page 200 listing holdings. This makes #61 visible to anyone, not just API users. | `fetch(..., {credentials:'omit'})` |
| 87 | P2 | asset page risk panel | Labelled "AI Risk Analysis", but the score is a fixed formula with no AI. AAPL showed "Strong analyst consensus, buy" next to an analyst target of $312.72, below the $349.82 price; the snapshot target is stale. | live page text |
| 88 | P3 | RelatedMarketsPanel | Correlations of -0.12 to -0.19 are labelled "MOVES OPPOSITE (HEDGE)"; SK hynix appears twice (000660.KS and SKHY); 2222.SR shows no company name. | live page text |
| 89 | P3 | predictions | Forex category has 1 market out of 886 (#27: unordered pick of 50 forex/commodity rows). Every /portfolio sub-page has the browser tab title "My Portfolio" or "Explore". | live counts |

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

## Proposed fix order (needs approval; nothing changed yet)

1. **Security and privacy (P0)**: make `leaderboard_picks` security-invoker and remove `auth.users` email from it (show a chosen display name); revoke anon access; make the leaderboard and profiles signed-in only or opt-in; drop the user_picks INSERT/UPDATE policies so picks are written only by the server; derive quantity on the server. Decide on the leaked legacy service key (#80).
2. **Data that is wrong today**: one FX source everywhere (live-prices, risk-score, portfolio, PortfolioRing); ILA/ZAc minor units in picks; screener default sort; ETF branch in risk score; stale `price_history` (refresh or stop showing it); a scheduled snapshot refresh; startups data update or removal.
3. **Predictions integrity**: settlement for price-based markets, or label the whole feature a simulation with no win/loss; remove fabricated "news" attributions and invented pool sizes; cap the faucet; block cancel after odds move.
4. **Misleading copy**: footer refresh claim, "AI" labels, advice-like labels and projected returns.
5. **Hygiene**: untrack junk files, archive dead scripts, write a real README, security headers.
