/** Leaderboard periods and row shape, shared by the server and the page. */

/** Picks an investor needs to be given a rank. */
export const MIN_PICKS = 3;

export const WINDOWS = [
  { id: 'all', label: 'All time', days: null },
  { id: 'monthly', label: '30 days', days: 30 },
  { id: 'weekly', label: '7 days', days: 7 },
  { id: 'daily', label: '24 hours', days: 1 },
] as const;

export type WindowId = (typeof WINDOWS)[number]['id'];

export type BoardRow = {
  userId: string;
  name: string;
  isYou: boolean;
  canOpen: boolean;
  picks: number;
  /** Picks with a positive return in the period. */
  up: number;
  roi: number;
};
export type Board = BoardRow[];
