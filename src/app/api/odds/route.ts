export const maxDuration = 60;

import { after, NextRequest, NextResponse } from 'next/server';
import { getMarkets, resolveMarketForBet, toPublic } from '@/lib/predictions/markets';
import { refreshLinesIfDue } from '@/lib/predictions/odds-lines';

/**
 * Current prediction markets (lib/predictions/markets.ts). The list is the same
 * for everyone, so the CDN keeps it: visitors get a stored copy at once while a
 * new one is built behind it.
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

  // Once a day, after the response is sent, fetch new bookmaker odds.
  after(() => refreshLinesIfDue().catch((e) => console.error('odds refresh failed:', e?.message || e)));

  const { markets } = await getMarkets();
  const data = markets.map(toPublic);
  return NextResponse.json(
    {
      count: data.length,
      liveCount: data.filter((m) => m.status === 'Live').length,
      generatedAt: new Date().toISOString(),
      data,
    },
    {
      headers: {
        'Cache-Control': data.length ? 'public, max-age=15, s-maxage=45, stale-while-revalidate=3600' : 'no-store',
      },
    }
  );
}
