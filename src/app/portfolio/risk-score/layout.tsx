import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Risk Score",
  description: "A rules-based risk and quality score for any asset.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
