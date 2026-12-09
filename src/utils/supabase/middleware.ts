import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { getSupabaseUrl, getSupabasePublishableKey } from '@/lib/supabase-config'

// Market browsing is public; a visitor can read any asset page before signing
// up. Everything personal (portfolio, predictions, leaderboard) needs a session.
const PUBLIC_PREFIXES = ['/portfolio/explore']

export function requiresSession(pathname: string): boolean {
  if (!pathname.startsWith('/portfolio')) return false
  return !PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

function loginRedirect(request: NextRequest) {
  const url = request.nextUrl.clone()
  url.pathname = '/login'
  url.search = ''
  url.searchParams.set('next', `${request.nextUrl.pathname}${request.nextUrl.search}`)
  return NextResponse.redirect(url)
}

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })
  const gated = requiresSession(request.nextUrl.pathname)

  try {
    const supabase = createServerClient(getSupabaseUrl(), getSupabasePublishableKey(), {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) => supabaseResponse.cookies.set(name, value, options))
        },
      },
    })

    // Refreshes the auth token and tells us who is signed in.
    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user && gated) return loginRedirect(request)
  } catch (err) {
    // Fail closed: if the session cannot be checked, personal pages are not served.
    console.error('Middleware auth check error:', err)
    if (gated) return loginRedirect(request)
  }

  return supabaseResponse
}
