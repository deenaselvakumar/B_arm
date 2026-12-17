import { NextRequest, NextResponse } from 'next/server'
import { getManager } from '@/lib/auth.server'
import { BucketError, getBuckets } from '@/lib/buckets.server'

export const dynamic = 'force-dynamic'

// Manager-only: 5-minute activity buckets (score, keystroke and mouse COUNTS, seconds per app) of one mapped employee.
//   /api/buckets?employee=<id>&from=YYYY-MM-DD[&to=YYYY-MM-DD]
export async function GET(req: NextRequest) {
  const manager = await getManager()
  if (!manager) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sp = req.nextUrl.searchParams
  try {
    return NextResponse.json(await getBuckets(manager, sp.get('employee'), sp.get('from') ?? sp.get('day'), sp.get('to')), { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    if (e instanceof BucketError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Failed' }, { status: 502 })
  }
}
