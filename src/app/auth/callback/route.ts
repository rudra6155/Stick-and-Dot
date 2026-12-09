import { NextResponse, type NextRequest } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { getSupabaseUrl, getSupabasePublishableKey } from '@/lib/supabase-config'
import { safeNext as safeNextPath } from '@/lib/safe-next'

export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url)
  const code = requestUrl.searchParams.get('code')
  const errorParam = requestUrl.searchParams.get('error_description') || requestUrl.searchParams.get('error')
  
  // if "next" is in param, use it as the redirect URL
  const safeNext = safeNextPath(requestUrl.searchParams.get('next'))

  const forwardedHost = request.headers.get('x-forwarded-host')
  const isLocalEnv = process.env.NODE_ENV === 'development'
  const origin = requestUrl.origin

  const targetBase = (!isLocalEnv && forwardedHost) ? `https://${forwardedHost}` : origin

  if (errorParam) {
    console.error('[OAuth Callback] Provider returned error:', errorParam)
    return NextResponse.redirect(`${targetBase}/login?error=${encodeURIComponent('Sign-in was cancelled or failed. Please try again.')}`)
  }

  if (code) {
    const redirectUrl = `${targetBase}${safeNext}`
    const response = NextResponse.redirect(redirectUrl)

    const supabase = createServerClient(
      getSupabaseUrl(),
      getSupabasePublishableKey(),
      {
        cookies: {
          getAll() {
            return request.cookies.getAll()
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value, options }) => {
              request.cookies.set(name, value)
              response.cookies.set(name, value, options)
            })
          },
        },
      }
    )

    const { error } = await supabase.auth.exchangeCodeForSession(code)
    
    if (!error) {
      return response
    }

    console.error('[OAuth Callback] exchangeCodeForSession failed:', error.message)
    return NextResponse.redirect(`${targetBase}/login?error=${encodeURIComponent('That sign-in link is invalid or has expired. Please try again.')}`)
  }

  return NextResponse.redirect(`${targetBase}/login?error=${encodeURIComponent('Sign-in could not be completed. Please try again.')}`)
}
