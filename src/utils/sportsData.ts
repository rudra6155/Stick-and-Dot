export type MarketCategory = "Sports" | "Crypto" | "Equities" | "Forex" | "Macros";

/** Categories a user can give a market of their own. */
export const CUSTOM_CATEGORIES = ["Sports", "Crypto", "Equities", "Startup", "Politics", "Entertainment", "Other"] as const;

/**
 * A prediction market as the client sees it. Every market settles
 * automatically on the server from a named data source; `resolution` says how.
 */
export interface PredictionEvent {
  id: string;
  title: string;
  category: MarketCategory | (typeof CUSTOM_CATEGORIES)[number];
  /** League or competition, for sports. */
  league?: string;
  /** Kick-off time, for games that have not started. */
  startsAt?: string;
  /** Set on a market the signed-in user wrote: only they see and settle it. */
  custom?: { id: string; status: "Open" | "Yes" | "No" | "Void" };
  status: "Open" | "Live";
  /** ISO time the outcome is decided. */
  resolvesAt: string;
  /** ISO time after which no new bets are accepted. */
  closesAt: string;
  /** Plain-English settlement rule shown to the user. */
  resolution: string;
  /** Where the odds come from (bookmaker line or a stated model). */
  oddsSource: string;
  outcomes: { label: string; odds: number; probability: number }[];
}

export async function fetchLiveMarkets(): Promise<PredictionEvent[]> {
  const res = await fetch("/api/odds");
  if (!res.ok) throw new Error(`Markets feed returned HTTP ${res.status}`);
  const data = await res.json();
  return Array.isArray(data?.data) ? data.data : [];
}

/** Local-time label for a market time, e.g. "Today, 19:30" or "Fri, Dec 12, 21:00". */
export function formatMarketTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return `Today, ${time}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (d.toDateString() === tomorrow.toDateString()) return `Tomorrow, ${time}`;
  const date = d.toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
  return `${date}, ${time}`;
}
