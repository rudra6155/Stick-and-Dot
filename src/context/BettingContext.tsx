"use client";

import React, { createContext, useContext, useState, useRef, ReactNode } from "react";

export type BetOutcome = {
  label: string;
  odds: number;
  probability: number;
};

export type ActiveBet = {
  id: string;
  eventId: string;
  eventTitle: string;
  outcomeLabel: string;
  category?: string;
  stake: number;
  oddsAtPlacement: number;
  potentialPayout: number;
  status: "Pending" | "Won" | "Lost";
  placedAt: string;
};

export type BetSlipItem = {
  eventId: string;
  eventTitle: string;
  category?: string;
  outcome: BetOutcome;
};

interface BettingContextType {
  balance: number;
  activeBets: ActiveBet[];
  betSlip: BetSlipItem | null;
  openBetSlip: (item: BetSlipItem) => void;
  closeBetSlip: () => void;
  placeBet: (stake: number) => boolean;
  deductStake: (stake: number) => boolean;
  addActiveBet: (bet: ActiveBet) => void;
  topUpBalance: (amount?: number) => void;
  resetBalance: () => void;
  cancelBet: (betId: string) => void;
}

const BettingContext = createContext<BettingContextType | undefined>(undefined);

// Round to the nearest cent to avoid floating point drift (e.g. 10.1 + 0.2 !== 10.3)
// corrupting the wallet balance or blocking a user from staking their exact balance.
function toCents(value: number): number {
  return Math.round(value * 100) / 100;
}

export function BettingProvider({ children }: { children: ReactNode }) {
  const [balance, setBalance] = useState<number>(10000.00); // $10,000 virtual balance
  const [activeBets, setActiveBets] = useState<ActiveBet[]>([]);
  const [betSlip, setBetSlip] = useState<BetSlipItem | null>(null);
  const [isLoaded, setIsLoaded] = useState(false);
  const cancelledIdsRef = useRef<Set<string>>(new Set());

  // Load from LocalStorage on mount with strict schema/NaN validation
  React.useEffect(() => {
    try {
      const savedBalance = localStorage.getItem("sfh_virtual_balance");
      const savedBets = localStorage.getItem("sfh_active_bets");
      
      if (savedBalance !== null) {
        const parsedBal = parseFloat(savedBalance);
        if (Number.isFinite(parsedBal) && parsedBal >= 0) {
          setBalance(toCents(parsedBal));
        }
      }
      if (savedBets) {
        const parsedBets = JSON.parse(savedBets);
        if (Array.isArray(parsedBets)) {
          setActiveBets(
            parsedBets.filter(
              (b: any) => b && typeof b.id === 'string' && Number.isFinite(Number(b.stake)) && Number(b.stake) > 0
            )
          );
        }
      }
    } catch (e) {
      console.warn("Failed to load betting data from local storage", e);
    } finally {
      setIsLoaded(true);
    }
  }, []);

  // Save to LocalStorage whenever they change
  React.useEffect(() => {
    if (!isLoaded) return;
    try {
      localStorage.setItem("sfh_virtual_balance", balance.toString());
      localStorage.setItem("sfh_active_bets", JSON.stringify(activeBets));
    } catch (e) {
      console.warn("Failed to save betting data to local storage", e);
    }
  }, [balance, activeBets, isLoaded]);

  const openBetSlip = (item: BetSlipItem) => {
    setBetSlip(item);
  };

  const closeBetSlip = () => {
    setBetSlip(null);
  };

  const deductStake = (stake: number): boolean => {
    const roundedStake = toCents(stake);
    if (!(roundedStake > 0) || roundedStake > toCents(balance)) return false;
    setBalance(prev => toCents(prev - roundedStake));
    return true;
  };

  const addActiveBet = (bet: ActiveBet) => {
    setActiveBets(prev => [bet, ...prev]);
  };

  const placeBet = (stake: number): boolean => {
    if (!betSlip) return false;
    const roundedStake = toCents(stake);
    if (!Number.isFinite(roundedStake) || !(roundedStake > 0)) return false;

    if (roundedStake > toCents(balance)) return false;
    
    setBalance(prev => toCents(prev - roundedStake));

    const betUuid = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `bet-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const newBet: ActiveBet = {
      id: betUuid,
      eventId: betSlip.eventId,
      eventTitle: betSlip.eventTitle,
      outcomeLabel: betSlip.outcome.label,
      category: betSlip.category || "Equities",
      stake: roundedStake,
      oddsAtPlacement: betSlip.outcome.odds,
      potentialPayout: toCents(roundedStake * betSlip.outcome.odds),
      status: "Pending",
      placedAt: new Date().toISOString(),
    };

    setActiveBets(prev => [newBet, ...prev]);
    return true;
  };

  const topUpBalance = (amount = 10000) => {
    if (!Number.isFinite(amount) || amount <= 0) return;
    const toAdd = toCents(amount);
    setBalance(prev => toCents(prev + toAdd));
  };

  const resetBalance = () => {
    cancelledIdsRef.current.clear();
    setBalance(10000.00);
    setActiveBets([]);
  };

  const cancelBet = (betId: string) => {
    if (cancelledIdsRef.current.has(betId)) return;
    const target = activeBets.find(b => b.id === betId);
    if (!target || target.status !== "Pending") return;
    cancelledIdsRef.current.add(betId);
    setBalance(prev => toCents(prev + target.stake));
    setActiveBets(prev => prev.filter(b => b.id !== betId));
  };

  return (
    <BettingContext.Provider value={{ balance, activeBets, betSlip, openBetSlip, closeBetSlip, placeBet, deductStake, addActiveBet, topUpBalance, resetBalance, cancelBet }}>
      {children}
    </BettingContext.Provider>
  );
}

export function useBetting() {
  const context = useContext(BettingContext);
  if (context === undefined) {
    throw new Error("useBetting must be used within a BettingProvider");
  }
  return context;
}
