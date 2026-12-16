"use client";

import React, { useState } from "react";
import { Clock, Activity, Coins, Briefcase, DollarSign, TrendingUp, Info, Rocket, Landmark, Clapperboard, HelpCircle } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { PredictionEvent, formatMarketTime } from "@/utils/sportsData";
import { useBetting } from "@/context/BettingContext";

interface PredictionMarketProps {
  event: PredictionEvent;
  // false renders a read-only version (e.g. the live preview shown while creating a market) —
  // outcome buttons stop opening the bet slip and the card no longer reacts to hover.
  interactive?: boolean;
}

const CATEGORY_CONFIG: Record<PredictionEvent["category"], { icon: LucideIcon }> = {
  Sports: { icon: Activity },
  Equities: { icon: Briefcase },
  Crypto: { icon: Coins },
  Forex: { icon: DollarSign },
  Macros: { icon: TrendingUp },
  Startup: { icon: Rocket },
  Politics: { icon: Landmark },
  Entertainment: { icon: Clapperboard },
  Other: { icon: HelpCircle },
};

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(Math.min(100, Math.max(0, n)));
}

export default function PredictionMarket({ event, interactive = true }: PredictionMarketProps) {
  const { openBetSlip } = useBetting();
  const isLive = event.status === "Live";
  const closed = Date.parse(event.closesAt) <= Date.now();
  const disabled = !interactive || closed || (event.custom ? event.custom.status !== "Open" : false);
  const stacked = event.outcomes.length >= 3 || event.outcomes.some((o) => o.label.length > 12);
  const CategoryIcon = CATEGORY_CONFIG[event.category]?.icon ?? Activity;

  const leadingIndex = event.outcomes.reduce(
    (best, outcome, i, arr) => (outcome.probability > arr[best].probability ? i : best),
    0
  );

  return (
    <div
      className={`relative flex flex-col min-w-0 rounded-2xl border bg-zinc-900/80 p-5 transition-colors ${
        interactive
          ? "border-zinc-800/50 hover:border-zinc-700/50 hover:shadow-lg hover:shadow-black/40"
          : "border-zinc-800/50"
      }`}
    >
      {/* Header: category + live badge, closed/resolved status */}
      <div className="flex items-start justify-between gap-2 mb-3">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[9px] font-bold uppercase tracking-[0.12em] bg-zinc-800/60 border border-zinc-700/50 text-zinc-300">
            <CategoryIcon className="w-3 h-3" />
            {event.category}
          </span>
          {event.custom && (
            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[9px] font-bold uppercase tracking-[0.12em] bg-emerald-500/10 border border-emerald-500/20 text-emerald-400">
              Yours
            </span>
          )}
          {isLive && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[9px] font-bold uppercase tracking-wider bg-rose-500/10 border border-rose-500/20 text-rose-400">
              <span className="relative flex h-1.5 w-1.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-rose-500" />
              </span>
              Live
            </span>
          )}
        </div>

      </div>

      {/* Title */}
      <div className="min-h-[2.75rem] mb-4">
        <h3 title={event.title} className={`text-[15px] font-bold text-white tracking-tight leading-snug break-words ${event.custom ? "line-clamp-4" : "line-clamp-2"}`}>
          {event.title}
        </h3>
        {event.league && <p className="mt-1 text-[11px] text-zinc-500 truncate">{event.league}</p>}
      </div>

      {/* Probability visualization — single source of truth for outcome split */}
      {event.outcomes.length > 0 && (
        <div className="mb-4">
          <div className="flex h-2 w-full rounded-full overflow-hidden bg-zinc-800/50 gap-[1px]">
            {event.outcomes.map((outcome, idx) => (
              <div
                key={idx}
                style={{ width: `${clampPct(outcome.probability)}%` }}
                className={
                  idx === leadingIndex
                    ? "bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.7)]"
                    : "bg-zinc-600"
                }
              />
            ))}
          </div>
          <div className="flex justify-between gap-2 mt-1.5">
            {event.outcomes.map((outcome, idx) => (
              <span
                key={idx}
                className={`text-[10px] font-mono truncate ${
                  idx === leadingIndex ? "text-emerald-400 font-bold" : "text-zinc-500"
                }`}
              >
                {outcome.label} {clampPct(outcome.probability)}%
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Outcome buttons */}
      <div className={`grid gap-2 mb-4 ${event.outcomes.length >= 3 ? "grid-cols-3" : "grid-cols-2"}`}>
        {event.outcomes.map((outcome, idx) => (
          <button
            key={idx}
            type="button"
            disabled={disabled}
            onClick={() => {
              if (disabled) return;
              openBetSlip({ eventId: event.id, eventTitle: event.title, category: event.category, outcome });
            }}
            aria-label={`Bet on ${outcome.label} at ${outcome.odds.toFixed(2)}x odds`}
            title={outcome.label}
            className={`flex ${stacked ? "flex-col items-start gap-1 py-2.5" : "items-center justify-between gap-1.5 py-3"} px-3 rounded-xl border border-zinc-800/50 bg-zinc-800/20 transition-all hover:border-emerald-500/40 hover:bg-emerald-500/[0.06] hover:shadow-[0_0_16px_rgba(16,185,129,0.12)] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-zinc-800/50 disabled:hover:bg-zinc-800/20 disabled:hover:shadow-none min-w-0`}
          >
            <span className="font-bold text-xs text-zinc-300 truncate max-w-full">{outcome.label}</span>
            <span className="font-black text-emerald-400 text-sm font-mono shrink-0">
              {outcome.odds.toFixed(2)}x
            </span>
          </button>
        ))}
      </div>

      {interactive && event.custom && <SettleOwnMarket event={event} />}

      {/* Footer: when betting closes, and how the market settles */}
      <div className="pt-3 mt-auto border-t border-zinc-800/30 text-[10px] font-mono text-zinc-500 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1">
            <Clock className="w-3 h-3" />
            {isLive && event.category === "Sports" ? "In play" : `${event.startsAt ? "Starts" : closed ? "Closed" : "Closes"} ${formatMarketTime(event.startsAt ?? event.closesAt)}`}
          </span>
          {!event.custom && !event.startsAt && !(isLive && event.category === "Sports") && (
            <span className="text-zinc-500">Settles {formatMarketTime(event.resolvesAt)}</span>
          )}
        </div>
        <details className="group">
          <summary className="flex items-center gap-1 cursor-pointer list-none text-zinc-500 hover:text-zinc-300">
            <Info className="w-3 h-3" />
            How this settles
          </summary>
          <p className="mt-1.5 leading-relaxed text-zinc-400 font-sans">{event.resolution}</p>
          <p className="mt-1 leading-relaxed text-zinc-500 font-sans">{event.oddsSource}</p>
        </details>
      </div>
    </div>
  );
}

/** Lets the creator settle a market they wrote. Asks once more before paying out. */
function SettleOwnMarket({ event }: { event: PredictionEvent }) {
  const { resolveMarket } = useBetting();
  const [choice, setChoice] = useState<"Yes" | "No" | "Void" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const custom = event.custom!;

  if (custom.status !== "Open") {
    return (
      <p className="mb-4 rounded-xl border border-zinc-800 bg-zinc-950/60 px-3 py-2 text-xs text-zinc-300">
        {custom.status === "Void" ? "Voided, stakes returned" : `Settled as ${custom.status}`}
      </p>
    );
  }
  const settle = async () => {
    if (!choice || busy) return;
    setBusy(true);
    const result = await resolveMarket(custom.id, choice);
    setBusy(false);
    if (!result.ok) setError(result.error);
  };
  const button = "flex-1 py-2 rounded-lg border text-xs font-bold transition-colors";
  return (
    <div className="mb-4 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 space-y-2">
      {choice ? (
        <>
          <p className="text-xs text-zinc-300">
            {choice === "Void" ? "Void this market and return all stakes?" : `Settle as ${choice}? This pays the bets and cannot be undone.`}
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={settle} disabled={busy} className={`${button} border-emerald-500 bg-emerald-500 text-black disabled:opacity-50`}>
              {busy ? "Settling..." : "Confirm"}
            </button>
            <button type="button" onClick={() => setChoice(null)} disabled={busy} className={`${button} border-zinc-700 text-zinc-300 hover:bg-zinc-800`}>
              Back
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="text-xs text-zinc-500">What happened?</p>
          <div className="flex gap-2">
            {(["Yes", "No", "Void"] as const).map((o) => (
              <button key={o} type="button" onClick={() => { setChoice(o); setError(null); }} className={`${button} border-zinc-700 text-zinc-300 hover:border-emerald-500/50 hover:text-emerald-400`}>
                {o}
              </button>
            ))}
          </div>
        </>
      )}
      {error && <p role="alert" className="text-xs text-rose-400">{error}</p>}
    </div>
  );
}
