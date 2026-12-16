"use client";

import React, { createContext, useCallback, useContext, useRef, useState, ReactNode } from "react";
import type { PredictionEvent } from "@/utils/sportsData";

/**
 * Client view of the paper-trading wallet. The wallet and every bet live in
 * the database; all changes go through /api/predictions, which runs them in
 * atomic database functions. Nothing is kept in localStorage.
 */

export type BetOutcome = { label: string; odds: number; probability: number };

export type BetStatus = "Pending" | "Won" | "Lost" | "Void" | "Cancelled";

export type Bet = {
  id: string;
  marketId: string;
  title: string;
  category: string;
  outcome: string;
  odds: number;
  stake: number;
  status: BetStatus;
  resolvesAt: string;
  placedAt: string;
  settledAt: string | null;
  payout: number | null;
  note: string | null;
};

export type BetSlipItem = {
  eventId: string;
  eventTitle: string;
  category?: string;
  outcome: BetOutcome;
};

export type NewMarket = {
  question: string;
  category: string;
  /** Chance of Yes in percent: the price of the market. */
  yesPct: number;
  closesAt: string;
  side: "Yes" | "No";
  /** 0 creates the market without a bet. */
  stake: number;
};

type Result = { ok: true } | { ok: false; error: string; odds?: number };

interface BettingContextType {
  balance: number | null;
  faucetAvailable: boolean;
  bets: Bet[];
  /** Markets this user wrote, newest first, settled ones included. */
  customMarkets: PredictionEvent[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  betSlip: BetSlipItem | null;
  openBetSlip: (item: BetSlipItem) => void;
  closeBetSlip: () => void;
  updateSlipOdds: (odds: number) => void;
  placeBet: (marketId: string, outcome: string, stake: number, expectedOdds: number) => Promise<Result>;
  cancelBet: (betId: string) => Promise<Result>;
  claimFaucet: () => Promise<Result>;
  createMarket: (market: NewMarket) => Promise<Result>;
  resolveMarket: (id: string, outcome: "Yes" | "No" | "Void") => Promise<Result>;
}

const BettingContext = createContext<BettingContextType | undefined>(undefined);

function toBet(b: any): Bet {
  return {
    id: b.id,
    marketId: b.market_id,
    title: b.market_title,
    category: b.category,
    outcome: b.outcome_label,
    odds: Number(b.odds),
    stake: Number(b.stake),
    status: b.status,
    resolvesAt: b.resolves_at,
    placedAt: b.placed_at,
    settledAt: b.settled_at,
    payout: b.payout === null || b.payout === undefined ? null : Number(b.payout),
    note: b.settle_note ?? null,
  };
}

export function BettingProvider({ children }: { children: ReactNode }) {
  const [balance, setBalance] = useState<number | null>(null);
  const [faucetAvailable, setFaucetAvailable] = useState(false);
  const [bets, setBets] = useState<Bet[]>([]);
  const [customMarkets, setCustomMarkets] = useState<PredictionEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [betSlip, setBetSlip] = useState<BetSlipItem | null>(null);
  const inFlight = useRef(false);

  const apply = (data: any) => {
    setBalance(Number(data.balance));
    setFaucetAvailable(Boolean(data.faucetAvailable));
    setBets((data.bets || []).map(toBet));
    setCustomMarkets(Array.isArray(data.customMarkets) ? data.customMarkets : []);
  };

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/predictions", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      apply(data);
      setError(null);
    } catch (e: any) {
      setError(e?.message || "Could not load your wallet.");
    } finally {
      setLoading(false);
    }
  }, []);

  const post = useCallback(async (body: object): Promise<Result> => {
    // One wallet action at a time: a double click cannot send two requests.
    if (inFlight.current) return { ok: false, error: "Please wait for the previous action to finish." };
    inFlight.current = true;
    try {
      const res = await fetch("/api/predictions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: data?.error || "Something went wrong.", odds: data?.odds };
      apply(data);
      return { ok: true };
    } catch {
      return { ok: false, error: "Network error. Check your connection and try again." };
    } finally {
      inFlight.current = false;
    }
  }, []);

  const value: BettingContextType = {
    balance,
    faucetAvailable,
    bets,
    customMarkets,
    loading,
    error,
    refresh,
    betSlip,
    openBetSlip: (item) => setBetSlip(item),
    closeBetSlip: () => setBetSlip(null),
    updateSlipOdds: (odds) => setBetSlip((s) => (s ? { ...s, outcome: { ...s.outcome, odds } } : s)),
    placeBet: (marketId, outcome, stake, expectedOdds) => post({ action: "bet", marketId, outcome, stake, expectedOdds }),
    cancelBet: (id) => post({ action: "cancel", id }),
    claimFaucet: () => post({ action: "faucet" }),
    createMarket: (market) => post({ action: "create-market", ...market }),
    resolveMarket: (id, outcome) => post({ action: "resolve-market", id, outcome }),
  };

  return <BettingContext.Provider value={value}>{children}</BettingContext.Provider>;
}

export function useBetting() {
  const context = useContext(BettingContext);
  if (context === undefined) throw new Error("useBetting must be used within a BettingProvider");
  return context;
}
