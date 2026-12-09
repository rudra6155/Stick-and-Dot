"use client";

import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  Plus, LayoutGrid, Activity, Coins, Briefcase, TrendingUp,
  DollarSign, Eye, Target, Search, ChevronDown, Lock, BarChart3, ArrowRight,
  AlertTriangle, RefreshCw,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { formatMarketTime } from "@/utils/sportsData";
import BettorProfileCard from "@/components/predictions/BettorProfileCard";
import PredictionMarket from "@/components/predictions/PredictionMarket";
import CreatePredictionModal from "@/components/predictions/CreatePredictionModal";
import BetSlipSidebar from "@/components/predictions/BetSlipSidebar";
import { fetchLiveMarkets, PredictionEvent } from "@/utils/sportsData";
import { useBetting, Bet } from "@/context/BettingContext";

type CategoryFilter = "All" | PredictionEvent["category"];
type SortKey = "live" | "odds" | "closing";

const CATEGORY_TABS: { key: CategoryFilter; label: string; icon: LucideIcon }[] = [
  { key: "All", label: "All", icon: LayoutGrid },
  { key: "Sports", label: "Sports", icon: Activity },
  { key: "Crypto", label: "Crypto", icon: Coins },
  { key: "Forex", label: "Forex", icon: DollarSign },
  { key: "Equities", label: "Equities", icon: Briefcase },
  { key: "Macros", label: "Macros", icon: TrendingUp },
];

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: "live", label: "Live First" },
  { key: "odds", label: "Best Odds" },
  { key: "closing", label: "Closing Soon" },
];

function bestOdds(event: PredictionEvent): number {
  return event.outcomes.reduce((max, o) => Math.max(max, o.odds), 0);
}

export default function PredictionsDashboard() {
  const [markets, setMarkets] = useState<PredictionEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<CategoryFilter>("All");
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("live");
  const [visibleCount, setVisibleCount] = useState(36);
  const [positionsExpanded, setPositionsExpanded] = useState(true);
  const [walletMessage, setWalletMessage] = useState<string | null>(null);

  const { bets, balance, faucetAvailable, claimFaucet, refresh, error: walletError } = useBetting();

  const loadMarkets = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setMarkets(await fetchLiveMarkets());
    } catch {
      setLoadError("Unable to load markets. Check your connection and try again.");
      setMarkets([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMarkets();
    refresh();
    // Odds and live scores move: reload markets every minute while open.
    const id = setInterval(loadMarkets, 60_000);
    return () => clearInterval(id);
  }, [loadMarkets, refresh]);

  const handleFaucet = async () => {
    const result = await claimFaucet();
    setWalletMessage(result.ok ? null : result.error);
  };

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { All: markets.length };
    markets.forEach((m) => {
      counts[m.category] = (counts[m.category] || 0) + 1;
    });
    return counts;
  }, [markets]);

  const filteredMarkets = useMemo(() => {
    let result = activeTab === "All" ? markets : markets.filter((m) => m.category === activeTab);
    const query = search.trim().toLowerCase();
    if (query) result = result.filter((m) => m.title.toLowerCase().includes(query));
    result = [...result];
    if (sortKey === "live") {
      result.sort((a, b) => {
        const live = (b.status === "Live" ? 1 : 0) - (a.status === "Live" ? 1 : 0);
        return live !== 0 ? live : Date.parse(a.closesAt) - Date.parse(b.closesAt);
      });
    } else if (sortKey === "odds") {
      result.sort((a, b) => bestOdds(b) - bestOdds(a));
    } else {
      result.sort((a, b) => Date.parse(a.closesAt) - Date.parse(b.closesAt));
    }
    return result;
  }, [markets, activeTab, search, sortKey]);

  useEffect(() => {
    setVisibleCount(36);
  }, [activeTab, search, sortKey]);

  const pendingBets = bets.filter((b) => b.status === "Pending");
  const totalExposure = pendingBets.reduce((acc, bet) => acc + bet.stake, 0);
  const totalPotentialReturn = pendingBets.reduce((acc, bet) => acc + bet.stake * bet.odds - bet.stake, 0);
  const liveCount = useMemo(() => markets.filter((m) => m.status === "Live").length, [markets]);

  // Record from settled bets only (void and withdrawn bets are excluded).
  const settledBets = bets.filter((b) => b.status === "Won" || b.status === "Lost");
  const wonBets = settledBets.filter((b) => b.status === "Won");
  const winRate = settledBets.length ? Math.round((wonBets.length / settledBets.length) * 100) : 0;
  const settledStake = settledBets.reduce((acc, b) => acc + b.stake, 0);
  const settledReturn = wonBets.reduce((acc, b) => acc + (b.payout ?? 0), 0);
  const roi = settledStake > 0 ? Math.round(((settledReturn - settledStake) / settledStake) * 100) : 0;
  const rank = settledBets.length === 0 ? "No settled bets yet" : `${wonBets.length} won of ${settledBets.length}`;
  const shownBalance = balance ?? 0;

  return (
    <div className="space-y-6 animate-in fade-in duration-500 pb-20 min-w-0">
      {/* Simulation / Virtual Disclaimer Banner */}
      <div className="flex items-center gap-3 px-4 py-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs sm:text-sm">
        <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
        <div className="flex-1 min-w-0">
          <span className="font-bold tracking-wider uppercase text-amber-400 mr-2">Virtual Simulation:</span>
          Paper trading with a virtual balance. No real money is held, wagered or won. Every market settles automatically from a named data source (Yahoo Finance closes, API-Football, The Odds API); open &ldquo;How this settles&rdquo; on any card.
        </div>
      </div>

      {(walletError || walletMessage) && (
        <div className="px-4 py-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
          {walletMessage || walletError}
        </div>
      )}

      {faucetAvailable && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-mono">
          <span>Your balance is under $1,000. You can claim $10,000 of paper funds once every 24 hours.</span>
          <button
            onClick={handleFaucet}
            className="self-start sm:self-auto px-4 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-black font-bold rounded-xl text-xs uppercase tracking-wider font-sans transition-all active:scale-95 flex items-center gap-1.5 shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            Claim $10,000 paper funds
          </button>
        </div>
      )}

      {/* Command Bar */}
      <section className="rounded-2xl border border-zinc-800/60 bg-zinc-950/90 backdrop-blur-xl">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex flex-wrap items-center gap-4 basis-full md:basis-0 flex-1 min-w-0">
            <BettorProfileCard
              name="You"
              rank={rank}
              winRate={winRate}
              roi={roi}
              totalBets={bets.length}
              overallRating={settledBets.length}
            />

            <div className="hidden sm:block h-8 w-px bg-zinc-800 shrink-0" />

            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2 shrink-0">
                <CommandStat
                  icon={<DollarSign className="w-3.5 h-3.5" />}
                  label="Balance"
                  value={balance === null ? "..." : `${shownBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                  valueClass={shownBalance <= 0 ? "text-rose-400" : "text-white"}
                />
              </div>
              <CommandStat
                icon={<Eye className="w-3.5 h-3.5" />}
                label="Exposure"
                value={`$${totalExposure.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                valueClass="text-amber-400"
              />
              <CommandStat
                icon={<TrendingUp className="w-3.5 h-3.5" />}
                label="Potential profit"
                value={`+$${totalPotentialReturn.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                valueClass="text-emerald-400"
              />
              <button
                type="button"
                onClick={() => {
                  const el = document.getElementById('active-positions');
                  if (el) el.scrollIntoView({ behavior: 'smooth' });
                  setPositionsExpanded(true);
                }}
                className="text-left hover:opacity-80 transition-opacity cursor-pointer"
                title="Click to jump to your active bets"
              >
                <CommandStat
                  icon={<Target className="w-3.5 h-3.5" />}
                  label="Active"
                  value={pendingBets.length.toString()}
                  valueClass={pendingBets.length > 0 ? "text-emerald-400 font-bold" : "text-white"}
                />
              </button>
              {liveCount > 0 && (
                <span className="flex items-center gap-1.5 text-xs font-mono text-rose-400 shrink-0 whitespace-nowrap">
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-rose-500" />
                  </span>
                  {liveCount} Live
                </span>
              )}
            </div>
          </div>

          <button
            onClick={() => setIsModalOpen(true)}
            aria-label="Create Prediction"
            className="shrink-0 w-full md:w-auto justify-center flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white text-black font-black uppercase tracking-wider text-[11px] hover:bg-zinc-200 transition-all active:scale-95 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Create price prediction</span>
          </button>
        </div>
      </section>

      {/* Tabs + Search + Sort */}
      <section className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {CATEGORY_TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              onClick={() => setActiveTab(key)}
              aria-pressed={activeTab === key}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-xs tracking-wider uppercase whitespace-nowrap transition-all ${
                activeTab === key
                  ? "bg-white text-black"
                  : "bg-zinc-900/50 text-zinc-500 border border-zinc-800/50 hover:bg-zinc-800/50 hover:text-zinc-300"
              }`}
            >
              <Icon className="w-4 h-4" />
              {label}
              <span className={`text-[10px] font-mono ${activeTab === key ? "text-black/50" : "text-zinc-600"}`}>
                {categoryCounts[key] || 0}
              </span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="relative flex-1 lg:w-64">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-600" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search markets..."
              aria-label="Search markets"
              className="w-full bg-zinc-900/50 border border-zinc-800/50 rounded-xl py-2.5 pl-10 pr-3 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/50 transition-all"
            />
          </div>
          <div className="relative shrink-0">
            <select
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as SortKey)}
              aria-label="Sort markets"
              className="appearance-none bg-zinc-900/50 border border-zinc-800/50 rounded-xl py-2.5 pl-3 pr-8 text-xs font-bold uppercase tracking-wider text-zinc-300 focus:outline-none focus:border-emerald-500/50 transition-all cursor-pointer"
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
            <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-600 pointer-events-none" />
          </div>
        </div>
      </section>

      {/* Active Positions (Featured above markets whenever open bets exist) */}
      {bets.length > 0 && (
        <section id="active-positions" className="rounded-2xl border border-emerald-500/20 bg-emerald-950/10 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <button
              onClick={() => setPositionsExpanded((v) => !v)}
              aria-expanded={positionsExpanded}
              className="flex items-center gap-3 group text-left cursor-pointer"
            >
              <div className="w-8 h-8 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center">
                <Lock className="w-4 h-4 text-emerald-400" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-black tracking-tight text-white uppercase">My Bets</h2>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 font-mono text-[11px] font-bold">
                    {pendingBets.length} open · {bets.length - pendingBets.length} closed
                  </span>
                </div>
                <p className="text-xs text-zinc-500 font-mono">
                  ${totalExposure.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} staked on open bets · Potential profit: +${totalPotentialReturn.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </p>
              </div>
              <ChevronDown
                className={`w-4 h-4 text-zinc-500 group-hover:text-zinc-300 transition-transform ml-2 ${
                  positionsExpanded ? "rotate-180" : ""
                }`}
              />
            </button>
          </div>

          <AnimatePresence initial={false}>
            {positionsExpanded && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.25, ease: "easeInOut" }}
                className="overflow-hidden"
              >
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 pt-2">
                  {bets.map((bet) => (
                    <PositionCard key={bet.id} bet={bet} />
                  ))}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </section>
      )}

      {/* Markets grid */}
      <section>
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {Array.from({ length: 9 }).map((_, i) => (
              <MarketCardSkeleton key={i} />
            ))}
          </div>
        ) : loadError && markets.length === 0 ? (
          <div className="py-24 text-center">
            <div className="inline-flex flex-col items-center gap-3">
              <div className="w-16 h-16 rounded-2xl bg-zinc-900 border border-zinc-800 flex items-center justify-center">
                <AlertTriangle className="w-7 h-7 text-amber-500" />
              </div>
              <p className="text-zinc-400 text-sm font-medium max-w-sm">{loadError}</p>
              <button
                onClick={loadMarkets}
                className="text-emerald-400 text-xs font-bold uppercase tracking-wider hover:text-emerald-300 transition-colors flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
            </div>
          </div>
        ) : (
          <AnimatePresence mode="wait">
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2 }}
              className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"
            >
              {filteredMarkets.slice(0, visibleCount).map((market) => (
                <PredictionMarket key={market.id} event={market} />
              ))}
              {visibleCount < filteredMarkets.length && (
                <div className="col-span-full flex flex-col items-center justify-center pt-8 pb-4">
                  <button
                    type="button"
                    onClick={() => setVisibleCount((prev) => Math.min(prev + 36, filteredMarkets.length))}
                    className="px-8 py-3.5 rounded-xl bg-zinc-900 border border-zinc-700 hover:border-emerald-500 text-white font-mono text-xs uppercase tracking-widest transition-all hover:bg-zinc-800 active:scale-95 flex items-center gap-2 shadow-lg"
                  >
                    <span>Load More Markets</span>
                    <span className="text-emerald-400 font-bold">({Math.min(visibleCount, filteredMarkets.length)} / {filteredMarkets.length})</span>
                  </button>
                  <span className="text-[11px] font-mono text-zinc-500 mt-2">
                    {markets.length.toLocaleString('en-US')} open markets
                  </span>
                </div>
              )}
              {filteredMarkets.length === 0 && (
                <div className="col-span-full py-24 text-center">
                  <div className="inline-flex flex-col items-center gap-3">
                    <div className="w-16 h-16 rounded-2xl bg-zinc-900 border border-zinc-800 flex items-center justify-center">
                      <BarChart3 className="w-7 h-7 text-zinc-600" />
                    </div>
                    <p className="text-zinc-500 text-sm font-medium">
                      {search.trim() ? `No markets match "${search.trim()}".` : "No markets in this category yet."}
                    </p>
                    {search.trim() ? (
                      <button
                        onClick={() => setSearch("")}
                        className="text-emerald-400 text-xs font-bold uppercase tracking-wider hover:text-emerald-300 transition-colors"
                      >
                        Clear Search
                      </button>
                    ) : (
                      <button
                        onClick={() => setIsModalOpen(true)}
                        className="text-emerald-400 text-xs font-bold uppercase tracking-wider hover:text-emerald-300 transition-colors flex items-center gap-1"
                      >
                        Create One <ArrowRight className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              )}
            </motion.div>
          </AnimatePresence>
        )}
      </section>



      <CreatePredictionModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onCreated={() => setPositionsExpanded(true)}
      />

      <BetSlipSidebar />
    </div>
  );
}

function CommandStat({
  icon,
  label,
  value,
  valueClass,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  valueClass: string;
}) {
  return (
    <div className="flex items-center gap-2 shrink-0">
      <span className="text-zinc-600">{icon}</span>
      <div className="flex flex-col leading-none gap-0.5">
        <span className="text-[8px] font-bold uppercase tracking-[0.15em] text-zinc-600">{label}</span>
        <span className={`text-sm font-black font-mono ${valueClass}`}>{value}</span>
      </div>
    </div>
  );
}

function PositionCard({ bet }: { bet: Bet }) {
  const { cancelBet } = useBetting();
  const [message, setMessage] = useState<string | null>(null);
  const canWithdraw =
    bet.status === "Pending" && Date.now() - Date.parse(bet.placedAt) < 5 * 60 * 1000 && Date.parse(bet.resolvesAt) > Date.now();
  const toWin = Math.round(bet.stake * bet.odds * 100) / 100;
  const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 flex flex-col justify-between hover:border-zinc-700 transition-colors">
      <div className="mb-4">
        <div className="flex items-start justify-between gap-2 mb-2">
          <span className="text-[11px] font-bold text-zinc-400 line-clamp-2">{bet.title}</span>
          <StatusBadge status={bet.status} />
        </div>
        <div className="text-lg font-black text-white flex justify-between items-center gap-2">
          <span className="truncate">{bet.outcome}</span>
          <span className="px-2 py-1 rounded bg-zinc-800 text-emerald-400 text-sm font-mono shrink-0">
            @{bet.odds.toFixed(2)}x
          </span>
        </div>
        <p className="mt-1 text-[10px] font-mono text-zinc-500">
          {bet.status === "Pending" ? `Settles ${formatMarketTime(bet.resolvesAt)}` : bet.note || ""}
        </p>
      </div>
      <div className="flex justify-between items-end border-t border-zinc-800/50 pt-4">
        <div>
          <div className="text-[10px] font-bold uppercase tracking-widest text-zinc-500 mb-1">Stake</div>
          <div className="text-sm font-mono text-zinc-300">{money(bet.stake)}</div>
        </div>
        <div className="text-right">
          <div className="text-[10px] font-bold uppercase tracking-widest text-zinc-500 mb-1">
            {bet.status === "Pending" ? "To win" : "Paid out"}
          </div>
          <div className="text-lg font-black text-emerald-400 font-mono">
            {money(bet.status === "Pending" ? toWin : bet.payout ?? 0)}
          </div>
        </div>
      </div>
      {canWithdraw && (
        <button
          onClick={async () => {
            const r = await cancelBet(bet.id);
            if (!r.ok) setMessage(r.error);
          }}
          className="mt-4 w-full py-2 px-3 rounded-xl bg-zinc-800/80 hover:bg-zinc-800 text-zinc-400 hover:text-white border border-zinc-700/40 text-xs font-mono font-medium transition-all"
        >
          Withdraw bet (available for 5 minutes after placing)
        </button>
      )}
      {message && <p className="mt-2 text-[11px] text-rose-400">{message}</p>}
    </div>
  );
}

function StatusBadge({ status }: { status: Bet["status"] }) {
  const styles =
    status === "Won"
      ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-400"
      : status === "Lost"
      ? "bg-rose-500/10 border-rose-500/20 text-rose-400"
      : status === "Pending"
      ? "bg-amber-500/10 border-amber-500/20 text-amber-400"
      : "bg-zinc-800 border-zinc-700 text-zinc-400";
  return (
    <span className={`shrink-0 px-2 py-0.5 rounded-md text-[9px] font-bold uppercase tracking-wider border ${styles}`}>
      {status === "Cancelled" ? "Withdrawn" : status}
    </span>
  );
}

function SkeletonBar({ className }: { className?: string }) {
  return (
    <div className={`relative overflow-hidden rounded bg-zinc-800/50 ${className || ""}`}>
      <div className="absolute inset-0 shimmer" />
    </div>
  );
}

// Mirrors PredictionMarket's exact spacing/heights so the loading grid doesn't shift
// layout once the real cards swap in.
function MarketCardSkeleton() {
  return (
    <div className="rounded-2xl border border-zinc-800/50 bg-zinc-900/80 p-5 flex flex-col">
      <div className="flex items-center justify-between mb-3">
        <SkeletonBar className="h-5 w-20 rounded-md" />
        <SkeletonBar className="h-4 w-10" />
      </div>
      <div className="min-h-[2.75rem] mb-4 space-y-2">
        <SkeletonBar className="h-3.5 w-full" />
        <SkeletonBar className="h-3.5 w-2/3" />
      </div>
      <div className="mb-4 space-y-1.5">
        <SkeletonBar className="h-2 w-full rounded-full" />
        <div className="flex justify-between">
          <SkeletonBar className="h-2.5 w-16" />
          <SkeletonBar className="h-2.5 w-16" />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 mb-4">
        <SkeletonBar className="h-11 rounded-xl" />
        <SkeletonBar className="h-11 rounded-xl" />
      </div>
      <div className="flex justify-between pt-3 mt-auto border-t border-zinc-800/30">
        <SkeletonBar className="h-2.5 w-14" />
        <SkeletonBar className="h-2.5 w-14" />
      </div>
    </div>
  );
}
