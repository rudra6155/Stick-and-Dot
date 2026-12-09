import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Explore",
  description: "Browse every listed asset in a class with live prices.",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
