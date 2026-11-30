export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';

export async function POST(req: Request) {
  try {
    const body = await req.json();
    console.error('====== CLIENT SIDE CRASH REPORT ======');
    console.error('Message:', body?.message);
    console.error('Stack:', body?.stack);
    console.error('======================================');
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ success: false });
  }
}
