import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Leaderboard",
  description: "Paper-portfolio rankings by average pick return.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
