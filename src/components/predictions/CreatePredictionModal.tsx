"use client";

import React, { useEffect, useMemo, useState } from "react";
import { X, Target, AlertCircle, Search, Loader2 } from "lucide-react";
import { useBetting } from "@/context/BettingContext";
import PredictionMarket from "./PredictionMarket";
import { CUSTOM_CATEGORIES, PredictionEvent } from "@/utils/sportsData";

/**
 * Two ways to create a market:
 *  - "Your question": any question, the creator sets the price and settles it;
 *  - "Price target": an asset, a level and a date. The server prices it with the
 *    same model as the listed price markets and settles it on that day's close.
 */

interface CreatePredictionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated?: (kind: "custom" | "price") => void;
}

type Mode = "custom" | "price";
type SearchHit = { ticker: string; short_name: string; asset_class: string; price: number };

const todayPlus = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};

const inputCls =
  "w-full bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-white placeholder-zinc-600 focus:outline-none focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/50 transition-all";
const labelCls = "text-xs font-bold uppercase tracking-widest text-zinc-400";
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Value for a datetime-local field, in the user's own time zone. */
const localDateTime = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export default function CreatePredictionModal({ isOpen, onClose, onCreated }: CreatePredictionModalProps) {
  const [mode, setMode] = useState<Mode>("custom");

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-4">
      <div onClick={onClose} className="absolute inset-0 bg-black/80 backdrop-blur-sm" />
      <div
        className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto custom-scrollbar bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label="Create a market"
      >
        <div className="sticky top-0 z-10 p-5 sm:p-6 space-y-4 border-b border-zinc-800 bg-zinc-900">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-black text-white tracking-tight uppercase flex items-center gap-2">
              <Target className="w-5 h-5 text-emerald-400" />
              Create a market
            </h2>
            <button onClick={onClose} aria-label="Close" className="p-2 text-zinc-400 hover:text-white rounded-full hover:bg-zinc-800 transition-colors">
              <X className="w-5 h-5" />
            </button>
          </div>
          <div role="group" aria-label="Kind of market" className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-zinc-950 border border-zinc-800">
            {([["custom", "Your question"], ["price", "Price target"]] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={mode === key}
                onClick={() => setMode(key)}
                className={`py-2 rounded-lg text-xs font-bold transition-colors ${mode === key ? "bg-emerald-500 text-black" : "text-zinc-400 hover:text-white"}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {mode === "custom" ? <CustomForm onClose={onClose} onCreated={onCreated} /> : <PriceForm onClose={onClose} onCreated={onCreated} />}
      </div>
    </div>
  );
}

type FormProps = Pick<CreatePredictionModalProps, "onClose" | "onCreated">;

function Footer({ onClose, onSubmit, disabled, label }: { onClose: () => void; onSubmit: () => void; disabled: boolean; label: string }) {
  return (
    <div className="sticky bottom-0 p-5 sm:p-6 border-t border-zinc-800 bg-zinc-900 flex justify-end gap-3">
      <button onClick={onClose} className="px-5 py-2.5 rounded-xl font-bold uppercase tracking-wider text-xs text-zinc-400 hover:text-white transition-colors">
        Cancel
      </button>
      <button
        onClick={onSubmit}
        disabled={disabled}
        className="px-5 py-2.5 rounded-xl font-bold uppercase tracking-wider text-xs bg-emerald-500 text-black hover:bg-emerald-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {label}
      </button>
    </div>
  );
}

function ErrorNote({ text }: { text: string }) {
  return (
    <div role="alert" className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 flex items-start gap-2">
      <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
      <p className="text-xs font-medium text-rose-400">{text}</p>
    </div>
  );
}

function CustomForm({ onClose, onCreated }: FormProps) {
  const { balance, createMarket } = useBetting();
  const [question, setQuestion] = useState("");
  const [category, setCategory] = useState<(typeof CUSTOM_CATEGORIES)[number]>("Sports");
  const [pct, setPct] = useState("50");
  const [closes, setCloses] = useState(() => localDateTime(new Date(Date.now() + 7 * 86400000)));
  const [side, setSide] = useState<"Yes" | "No">("Yes");
  const [stake, setStake] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const yes = Number(pct);
  const pctOk = pct !== "" && yes >= 2 && yes <= 98;
  const odds = (p: number) => Number((100 / p).toFixed(2));
  const sideOdds = { Yes: pctOk ? odds(yes) : 0, No: pctOk ? odds(100 - yes) : 0 };
  const stakeNum = Number(stake || 0);
  const available = Math.round((balance ?? 0) * 100) / 100;
  const stakeProblem = stakeNum === 0 ? null : stakeNum < 1 ? "The minimum stake is $1." : stakeNum > available ? "That is more than your balance." : stakeNum > 100000 ? "The maximum stake is $100,000." : null;
  const closesAt = new Date(closes);
  const dateOk = !Number.isNaN(closesAt.getTime()) && closesAt.getTime() > Date.now() + 6 * 60000;
  const ready = question.trim().length >= 5 && pctOk && dateOk && !stakeProblem;

  const submit = async () => {
    if (!ready || submitting) return;
    setSubmitting(true);
    setError(null);
    const result = await createMarket({ question: question.trim(), category, yesPct: yes, closesAt: closesAt.toISOString(), side, stake: stakeNum });
    setSubmitting(false);
    if (!result.ok) return setError(result.error);
    onCreated?.("custom");
    onClose();
  };

  return (
    <>
      <div className="p-5 sm:p-6 space-y-5">
        <div className="space-y-2">
          <label htmlFor="cm-question" className={labelCls}>Your question</label>
          <textarea
            id="cm-question"
            autoFocus
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={200}
            placeholder="Anything with a yes or no answer, e.g. Will SpaceX land on Mars before 2030?"
            className={`${inputCls} resize-none min-h-[88px]`}
          />
          <p className="text-right text-[10px] font-mono text-zinc-500">{question.length}/200</p>
        </div>

        <div className="space-y-2">
          <span className={labelCls}>Category</span>
          <div className="flex flex-wrap gap-2">
            {CUSTOM_CATEGORIES.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={category === c}
                onClick={() => setCategory(c)}
                className={`px-3 py-2 rounded-lg border text-xs font-bold transition-colors ${category === c ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-400" : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-white"}`}
              >
                {c}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <label htmlFor="cm-pct" className={labelCls}>Your price: chance of Yes</label>
          <div className="flex items-center gap-3">
            <input
              type="range" min={2} max={98} step={1} aria-label="Chance of Yes"
              value={pctOk ? yes : 50}
              onChange={(e) => setPct(e.target.value)}
              className="flex-1 min-w-0 accent-emerald-500"
            />
            <div className="relative w-24 shrink-0">
              <input
                id="cm-pct"
                inputMode="decimal"
                value={pct}
                onChange={(e) => /^\d{0,2}(\.\d?)?$/.test(e.target.value) && setPct(e.target.value)}
                className={`${inputCls} pr-8 font-mono`}
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500 text-sm">%</span>
            </div>
          </div>
          {!pctOk && <p className="text-xs text-rose-400">Between 2% and 98%.</p>}
        </div>

        <div className="space-y-2">
          <label htmlFor="cm-date" className={labelCls}>Closes</label>
          <input id="cm-date" type="datetime-local" value={closes} min={localDateTime(new Date())} onChange={(e) => setCloses(e.target.value)} className={`${inputCls} font-mono [color-scheme:dark]`} />
          {!dateOk && <p className="text-xs text-rose-400">Pick a time in the future.</p>}
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="cm-stake" className={labelCls}>Your bet (optional)</label>
            <span className="text-[10px] font-mono text-zinc-400">Balance: ${money(available)}</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {(["Yes", "No"] as const).map((o) => (
              <button
                key={o}
                type="button"
                aria-pressed={side === o}
                onClick={() => setSide(o)}
                className={`py-3 px-4 rounded-xl border text-sm font-bold flex justify-between ${side === o ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-400" : "border-zinc-800 bg-zinc-950 text-zinc-400"}`}
              >
                <span>{o}</span>
                <span className="font-mono">{pctOk ? `${sideOdds[o].toFixed(2)}x` : "-"}</span>
              </button>
            ))}
          </div>
          <input
            id="cm-stake"
            inputMode="decimal"
            value={stake}
            onChange={(e) => /^\d*\.?\d{0,2}$/.test(e.target.value) && setStake(e.target.value)}
            placeholder="Stake, e.g. 100"
            className={`${inputCls} font-mono`}
          />
          {stakeProblem ? (
            <p className="text-xs text-rose-400">{stakeProblem}</p>
          ) : stakeNum > 0 && pctOk ? (
            <p className="text-xs text-zinc-400 font-mono">Returns ${money(stakeNum * sideOdds[side])} if {side}.</p>
          ) : null}
        </div>

        <p className="text-xs leading-relaxed text-zinc-500">
          Only you see this market. When you know the answer, settle it under My markets. Bets on your own markets do not count toward your win rate.
        </p>
        {error && <ErrorNote text={error} />}
      </div>
      <Footer onClose={onClose} onSubmit={submit} disabled={!ready || submitting} label={submitting ? "Creating..." : stakeNum > 0 ? "Create and bet" : "Create market"} />
    </>
  );
}

function PriceForm({ onClose, onCreated }: FormProps) {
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
    if (asset || query.trim().length < 1) {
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
  }, [query, asset]);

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

  const stakeNum = Number(stake);
  const roundedBalance = Math.round((balance ?? 0) * 100) / 100;
  const stakeValid = stakeNum >= 1 && stakeNum <= Math.min(roundedBalance, 100000);
  const chosen = market?.outcomes.find((o) => o.label === side);

  const handleSubmit = async () => {
    if (!market || !chosen || !stakeValid || submitting) return;
    setSubmitting(true);
    const result = await placeBet(market.id, chosen.label, Math.round(stakeNum * 100) / 100, chosen.odds);
    setSubmitting(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onCreated?.("price");
    onClose();
  };

  return (
    <>
          <div className="p-5 sm:p-6 space-y-5">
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
              <input id="pred-date" type="date" min={todayPlus(2)} max={todayPlus(365)} value={date} onChange={(e) => setDate(e.target.value)} className={`${inputCls} font-mono [color-scheme:dark]`} />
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

            {error && <ErrorNote text={error} />}
          </div>
      <Footer onClose={onClose} onSubmit={handleSubmit} disabled={!market || !chosen || !stakeValid || submitting} label={submitting ? "Placing..." : "Place prediction"} />
    </>
  );
}
