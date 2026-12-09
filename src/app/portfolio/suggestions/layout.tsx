import { Metadata } from "next";
import SuggestionsTabs from "./SuggestionsTabs";

export const metadata: Metadata = {
  title: "Suggestions",
  description: "Curated lists, a market screener, a 6-month backtest and rule-based opportunity lists.",
};

export default function SuggestionsLayout({ children }: { children: React.ReactNode }) {
  return <SuggestionsTabs>{children}</SuggestionsTabs>;
}
