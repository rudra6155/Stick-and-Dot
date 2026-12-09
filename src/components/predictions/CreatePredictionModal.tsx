"use client";

import React, { useEffect, useMemo, useState } from "react";
import { X, Target, AlertCircle, Search, Loader2 } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { useBetting } from "@/context/BettingContext";
import PredictionMarket from "./PredictionMarket";
import { PredictionEvent } from "@/utils/sportsData";

/**
 * A user-defined price prediction: pick an asset, a level and a date. The
 * server prices it with the same model as the listed price markets and
 * settles it on that day's close, so every prediction has an objective result.
 */

interface CreatePredictionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated?: () => void;
}

type SearchHit = { ticker: string; short_name: string; asset_class: string; price: number };

const todayPlus = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};

export default function CreatePredictionModal({ isOpen, onClose, onCreated }: CreatePredictionModalProps) {
  const { balance, placeBet } = useBetting();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [asset, setAsset] = useState<SearchHit | null>(null);
  const [op, setOp] = useState<"above" | "below">("above");
  const [target, setTarget] = useState("");
  const [date, setDate] = useState(todayPlus(30));
  const [side, setSide] = useState<"Yes" | "No">("Yes");
  const [stake, setStake] = useState("");
  const [market, setMarket] = useState<PredictionEvent | null>(null);
  const [pricing, setPricing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Asset search
  useEffect(() => {
    if (!isOpen || asset || query.trim().length < 1) {
      setHits([]);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(query.trim())}&limit=6`, { signal: ctrl.signal });
        const data = await res.json();
        setHits(Array.isArray(data?.results) ? data.results : []);
      } catch {
        /* typing again cancels the previous search */
      }
    }, 250);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query, asset, isOpen]);

  const targetNum = Number(target);
  const marketId = useMemo(() => {
    if (!asset || !(targetNum > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    return `px:d:${asset.ticker}:${op}:${Number(targetNum.toPrecision(8))}:${date}`;
  }, [asset, targetNum, op, date]);

  // Server price for the market as defined
  useEffect(() => {
    if (!marketId) {
      setMarket(null);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setPricing(true);
      setError(null);
      try {
        const res = await fetch(`/api/odds?market=${encodeURIComponent(marketId)}`, { signal: ctrl.signal });
        const data = await res.json();
        if (!res.ok) {
          setMarket(null);
          setError(data?.error || "This market cannot be offered.");
        } else {
          setMarket(data.data);
        }
      } catch {
        /* superseded */
      } finally {
        setPricing(false);
      }
    }, 400);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [marketId]);

  if (!isOpen) return null;

  const stakeNum = Number(stake);
  const roundedBalance = Math.round((balance ?? 0) * 100) / 100;
  const stakeValid = stakeNum >= 1 && stakeNum <= Math.min(roundedBalance, 100000);
  const chosen = market?.outcomes.find((o) => o.label === side);

  const reset = () => {
    setQuery("");
    setAsset(null);
    setTarget("");
    setStake("");
    setMarket(null);
    setError(null);
    setSide("Yes");
    setOp("above");
    setDate(todayPlus(30));
  };

  const handleSubmit = async () => {
    if (!market || !chosen || !stakeValid || submitting) return;
    setSubmitting(true);
    const result = await placeBet(market.id, chosen.label, Math.round(stakeNum * 100) / 100, chosen.odds);
    setSubmitting(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    reset();
    onCreated?.();
    onClose();
  };

  const inputCls =
    "w-full bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-white placeholder-zinc-600 focus:outline-none focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/50 transition-all";

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} className="absolute inset-0 bg-black/80 backdrop-blur-sm" />
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 20 }}
          className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto custom-scrollbar bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl"
          role="dialog"
          aria-modal="true"
          aria-label="Create a price prediction"
        >
          <div className="sticky top-0 z-10 flex items-center justify-between p-6 border-b border-zinc-800 bg-zinc-900/95 backdrop-blur-sm">
            <h2 className="text-xl font-black text-white tracking-tight uppercase flex items-center gap-2">
              <Target className="w-5 h-5 text-emerald-400" />
              Create a price prediction
            </h2>
            <button onClick={onClose} aria-label="Close" className="p-2 text-zinc-400 hover:text-white rounded-full hover:bg-zinc-800 transition-colors">
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-6 space-y-5">
            <div className="space-y-2">
              <label htmlFor="pred-asset" className="text-xs font-bold uppercase tracking-widest text-zinc-400">Asset</label>
              {asset ? (
                <div className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-950 p-3">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-white truncate">{asset.short_name}</p>
                    <p className="text-[11px] font-mono text-zinc-500">{asset.ticker} · {asset.asset_class}</p>
                  </div>
                  <button type="button" onClick={() => { setAsset(null); setMarket(null); }} className="text-xs text-emerald-400 hover:text-emerald-300 font-bold">
                    Change
                  </button>
                </div>
              ) : (
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-600" />
                  <input id="pred-asset" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search a stock, crypto, ETF, index..." className={`${inputCls} pl-9`} />
                  {hits.length > 0 && (
                    <ul className="absolute z-20 mt-1 w-full rounded-xl border border-zinc-800 bg-zinc-950 shadow-xl overflow-hidden">
                      {hits.map((h) => (
                        <li key={h.ticker}>
                          <button
                            type="button"
                            onClick={() => { setAsset(h); setHits([]); setQuery(""); }}
                            className="w-full text-left px-3 py-2 hover:bg-zinc-900 flex justify-between gap-2"
                          >
                            <span className="text-sm text-white truncate">{h.short_name}</span>
                            <span className="text-[11px] font-mono text-zinc-500 shrink-0">{h.ticker}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <span className="text-xs font-bold uppercase tracking-widest text-zinc-400">Closes</span>
                <div className="grid grid-cols-2 gap-1">
                  {(["above", "below"] as const).map((o) => (
                    <button
                      key={o}
                      type="button"
                      aria-pressed={op === o}
                      onClick={() => setOp(o)}
                      className={`py-2.5 rounded-lg border text-xs font-bold uppercase ${op === o ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-400" : "border-zinc-800 bg-zinc-950 text-zinc-500"}`}
                    >
                      {o}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-2">
                <label htmlFor="pred-target" className="text-xs font-bold uppercase tracking-widest text-zinc-400">Level</label>
                <input
                  id="pred-target"
                  inputMode="decimal"
                  value={target}
                  onChange={(e) => /^\d*\.?\d{0,6}$/.test(e.target.value) && setTarget(e.target.value)}
                  placeholder={asset?.price ? `now ~${asset.price.toPrecision(5)}` : "0.00"}
                  className={`${inputCls} font-mono`}
                />
              </div>
            </div>

            <div className="space-y-2">
              <label htmlFor="pred-date" className="text-xs font-bold uppercase tracking-widest text-zinc-400">On the close of</label>
              <input id="pred-date" type="date" min={todayPlus(2)} max={todayPlus(365)} value={date} onChange={(e) => setDate(e.target.value)} className={`${inputCls} font-mono`} />
            </div>

            {pricing && (
              <p className="flex items-center gap-2 text-xs text-zinc-500"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Pricing...</p>
            )}
            {market && (
              <>
                <PredictionMarket event={market} interactive={false} />
                <div className="grid grid-cols-2 gap-2">
                  {market.outcomes.map((o) => (
                    <button
                      key={o.label}
                      type="button"
                      aria-pressed={side === o.label}
                      onClick={() => setSide(o.label as "Yes" | "No")}
                      className={`py-3 rounded-xl border text-sm font-bold flex justify-between px-4 ${side === o.label ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-400" : "border-zinc-800 bg-zinc-950 text-zinc-400"}`}
                    >
                      <span>{o.label}</span>
                      <span className="font-mono">{o.odds.toFixed(2)}x</span>
                    </button>
                  ))}
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label htmlFor="pred-stake" className="text-xs font-bold uppercase tracking-widest text-zinc-400">Stake</label>
                    <span className="text-[10px] font-mono text-zinc-400">
                      Balance: ${roundedBalance.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <input
                    id="pred-stake"
                    inputMode="decimal"
                    value={stake}
                    onChange={(e) => /^\d*\.?\d{0,2}$/.test(e.target.value) && setStake(e.target.value)}
                    placeholder="0.00"
                    className={`${inputCls} font-mono`}
                  />
                  {chosen && stakeValid && (
                    <p className="text-xs text-zinc-400 font-mono">Returns ${(stakeNum * chosen.odds).toFixed(2)} if {side}.</p>
                  )}
                </div>
              </>
            )}

            {error && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <p className="text-xs font-medium text-rose-400">{error}</p>
              </div>
            )}
          </div>

          <div className="sticky bottom-0 p-6 border-t border-zinc-800 bg-zinc-900/95 backdrop-blur-sm flex justify-end gap-3">
            <button onClick={onClose} className="px-6 py-2.5 rounded-xl font-bold uppercase tracking-wider text-xs text-zinc-400 hover:text-white transition-colors">
              Cancel
            </button>
            <button
              onClick={handleSubmit}
              disabled={!market || !chosen || !stakeValid || submitting}
              className="px-6 py-2.5 rounded-xl font-bold uppercase tracking-wider text-xs bg-emerald-500 text-black hover:bg-emerald-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submitting ? "Placing..." : "Place prediction"}
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
