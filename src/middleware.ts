import { NextResponse, type NextRequest } from 'next/server'
import { updateSession } from '@/utils/supabase/middleware'

// ─────────────────────────────────────────────────────────────
// Per-IP rate limit for the public data APIs.
// Counters live in this instance's memory, so on Vercel each instance counts
// separately: this stops a single client from hammering Supabase and Yahoo,
// but it is not a global hard cap (use a Vercel Firewall rule for that).
// ─────────────────────────────────────────────────────────────
const WINDOW_MS = 60_000
const DEFAULT_LIMIT = 120 // requests per IP per minute, per route group
const ROUTE_LIMITS: [prefix: string, limit: number][] = [
  // Expensive: each call fans out to many Yahoo or database requests.
  ['/api/backtest', 20],
  ['/api/correlation', 30],
  ['/api/risk-score', 30],
  ['/api/odds', 30],
  ['/api/opportunities', 30],
  ['/api/log-error', 20],
]
const hits = new Map<string, { count: number; resetAt: number }>()

function rateLimit(request: NextRequest): NextResponse | null {
  const { pathname } = request.nextUrl
  // Vercel Cron calls this with its own secret; never throttle it.
  if (pathname.startsWith('/api/cron/')) return null

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
  const [group, limit] = ROUTE_LIMITS.find(([p]) => pathname.startsWith(p)) ?? ['/api', DEFAULT_LIMIT]
  const key = `${ip}|${group}`
  const now = Date.now()

  if (hits.size > 10_000) {
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k)
  }

  const entry = hits.get(key)
  if (!entry || entry.resetAt <= now) {
    hits.set(key, { count: 1, resetAt: now + WINDOW_MS })
    return null
  }
  entry.count += 1
  if (entry.count <= limit) return null

  const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
  return NextResponse.json(
    { error: 'Too many requests. Please slow down.' },
    { status: 429, headers: { 'Retry-After': String(retryAfter) } }
  )
}

export async function middleware(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith('/api/')) {
    return rateLimit(request) ?? NextResponse.next()
  }

  try {
    return await updateSession(request)
  } catch (error) {
    // If Supabase is unreachable (or env vars are misconfigured), don't take
    // the whole site down with a 500 — fall back to passing the request
    // through unauthenticated. Auth-gated pages will still redirect via
    // their own server-side checks if a session is required.
    console.error('middleware: updateSession failed, passing request through:', error)
    return NextResponse.next({ request })
  }
}

export const config = {
  matcher: [
    // Session refresh only runs on the routes updateSession gates (see the
    // pathname checks in src/utils/supabase/middleware.ts). API routes only
    // get the rate limit above, never the session refresh.
    '/explore/:path*',
    '/portfolio/:path*',
    '/api/:path*',
  ],
}
