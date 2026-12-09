import { Metadata } from "next";

export async function generateMetadata({ params }: { params: Promise<{ ticker: string }> }): Promise<Metadata> {
  const { ticker } = await params;
  const symbol = decodeURIComponent(ticker).toUpperCase();
  return { title: symbol, description: `${symbol}: live price, key metrics, risk score and related markets.` };
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
