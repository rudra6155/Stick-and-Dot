import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Relativity",
  description: "How asset classes and individual assets moved together over the past year.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
