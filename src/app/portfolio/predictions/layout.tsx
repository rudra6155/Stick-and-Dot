import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Predictions",
  description: "Paper-money prediction markets on sports and asset prices.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
