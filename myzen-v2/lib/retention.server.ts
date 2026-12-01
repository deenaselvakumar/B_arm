import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { BUCKET } from './shots.server'

export interface RetentionResult {
  sql: Record<string, number> | null
  storage: { batches: number; objectsRemoved: number; rowsDeleted: number }
  errors: string[]
}

// 1) Delete expired screenshots' Storage objects, then their rows (never the other way round, so a failed object
//    delete just retries tomorrow instead of leaving an orphaned file). 2) Run the SQL part (activity rows, rows that
//    never had an image, expired tokens). SQL cannot remove Storage files reliably, which is why this runs here.
export async function runRetention(sb: SupabaseClient, maxBatches = 20): Promise<RetentionResult> {
  const out: RetentionResult = { sql: null, storage: { batches: 0, objectsRemoved: 0, rowsDeleted: 0 }, errors: [] }
  for (let i = 0; i < maxBatches; i++) {
    const { data, error } = await sb.rpc('expired_screenshots', { p_limit: 500 })
    if (error) { out.errors.push(`expired_screenshots: ${error.message}`); break }
    const rows = (data ?? []) as { id: string; storage_path: string }[]
    if (rows.length === 0) break
    const rm = await sb.storage.from(BUCKET).remove(rows.map((r) => r.storage_path))
    if (rm.error) { out.errors.push(`storage remove: ${rm.error.message}`); break }
    const del = await sb.rpc('delete_screenshot_rows', { p_ids: rows.map((r) => r.id) })
    if (del.error) { out.errors.push(`delete_screenshot_rows: ${del.error.message}`); break }
    out.storage.batches++
    out.storage.objectsRemoved += rows.length
    out.storage.rowsDeleted += Number(del.data ?? 0)
  }
  const run = await sb.rpc('run_retention')
  if (run.error) out.errors.push(`run_retention: ${run.error.message}`)
  else out.sql = run.data as Record<string, number>
  return out
}
