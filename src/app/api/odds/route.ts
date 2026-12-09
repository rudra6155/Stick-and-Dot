export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { getMarkets, resolveMarketForBet, toPublic } from '@/lib/predictions/markets';

/**
 * Current prediction markets, built on the server at most once a minute per
 * instance (lib/predictions/markets.ts). Every market settles automatically.
 *   GET /api/odds                 all open markets
 *   GET /api/odds?market=<id>     one market priced now (also prices a
 *                                 user-defined price market, px:d:...)
 */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('market');
  if (id) {
    const market = await resolveMarketForBet(id.slice(0, 200));
    if (!market || Date.parse(market.closesAt) <= Date.now()) {
      return NextResponse.json({ error: 'This market cannot be offered. Check the asset, target and date.' }, { status: 404 });
    }
    return NextResponse.json({ data: toPublic(market) }, { headers: { 'Cache-Control': 'no-store' } });
  }

  const { markets } = await getMarkets();
  const data = markets.map(toPublic);
  return NextResponse.json(
    {
      count: data.length,
      liveCount: data.filter((m) => m.status === 'Live').length,
      generatedAt: new Date().toISOString(),
      data,
    },
    { headers: { 'Cache-Control': 'private, max-age=30' } }
  );
}
