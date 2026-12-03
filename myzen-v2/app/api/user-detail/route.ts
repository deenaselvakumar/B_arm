import { NextRequest, NextResponse } from 'next/server'
import { getManager } from '@/lib/auth.server'
import { DetailError, getUserExtras } from '@/lib/userDetail.server'

export const dynamic = 'force-dynamic'

// Manager-only: 5-minute buckets (35 days), devices and notes of ONE employee mapped to the manager (admins: any).
export async function GET(req: NextRequest) {
  const manager = await getManager()
  if (!manager) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    return NextResponse.json(await getUserExtras(manager, req.nextUrl.searchParams.get('employee')), { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    if (e instanceof DetailError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Failed' }, { status: 502 })
  }
}
