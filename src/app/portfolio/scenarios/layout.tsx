import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Scenarios",
  description: "Rule-based and AI-written market scenarios with example baskets.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
