export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';

const MAX_BODY = 8 * 1024;

/**
 * Client crash reports from app/error.tsx. Public by design (errors happen
 * before sign-in), so the body is capped at 8 KB, fields are truncated, and
 * the per-IP limit in middleware.ts applies.
 */
export async function POST(req: Request) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > MAX_BODY) return NextResponse.json({ success: false }, { status: 413 });
  try {
    const text = await req.text();
    if (text.length > MAX_BODY) return NextResponse.json({ success: false }, { status: 413 });
    const body = JSON.parse(text);
    const clip = (v: unknown, n: number) => String(v ?? '').replace(/\s+/g, ' ').slice(0, n);
    console.error('client-error', JSON.stringify({ message: clip(body?.message, 500), stack: clip(body?.stack, 2000), digest: clip(body?.digest, 100) }));
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ success: false }, { status: 400 });
  }
}
