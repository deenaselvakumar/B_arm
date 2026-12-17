import { NextRequest, NextResponse } from 'next/server'
import { timingSafeEqual } from 'node:crypto'
import { getManager } from '@/lib/auth.server'
import { isAdmin } from '@/lib/admin.server'
import { serviceClient, supabaseConfigured } from '@/lib/data.server'
import { runRetention } from '@/lib/retention.server'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

function secretOk(given: string | null) {
  const want = process.env.CRON_SECRET
  if (!want || !given) return false
  const a = Buffer.from(given), b = Buffer.from(want)
  return a.length === b.length && timingSafeEqual(a, b)
}

// Daily retention, including the Storage objects SQL cannot delete. Call it from a scheduler with
//   curl -X POST -H "x-cron-secret: $CRON_SECRET" https://<portal>/api/admin/retention
// (or Vercel Cron / GitHub Actions), or press the button on the Settings page as an admin. Uses the service-role
// key server-side only.
export async function POST(req: NextRequest) {
  const viaSecret = secretOk(req.headers.get('x-cron-secret'))
  if (!viaSecret) {
    const m = await getManager()
    if (!m) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!(await isAdmin(m))) return NextResponse.json({ error: 'Only an administrator can run retention.' }, { status: 403 })
  }
  if (!supabaseConfigured()) return NextResponse.json({ error: 'Supabase is not configured on the portal.' }, { status: 503 })
  const result = await runRetention(serviceClient())
  return NextResponse.json({ ok: result.errors.length === 0, ...result }, { status: result.errors.length ? 502 : 200 })
}
