#!/usr/bin/env node
// Retention without the portal: deletes expired screenshot images from Storage and their rows, then runs the SQL
// retention (old raw activity, metadata-only screenshots, stale tokens).
//
//   NEXT_PUBLIC_SUPABASE_URL=https://xxx.supabase.co SUPABASE_SERVICE_ROLE_KEY=... node scripts/purge-retention.mjs
//   add --dry-run to only list what would be deleted
//
// Uses the SERVICE-ROLE key: run it on a server / CI secret, never on an employee PC. Plain fetch, no dependencies.
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/+$/, '')
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
const dry = process.argv.includes('--dry-run')
const BUCKET = 'screenshots'
if (!url || !key) { console.error('Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.'); process.exit(2) }

const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }
async function call(path, init = {}) {
  const res = await fetch(url + path, { ...init, headers: { ...headers, ...(init.headers || {}) } })
  const text = await res.text()
  let body = null
  try { body = text ? JSON.parse(text) : null } catch { body = text }
  if (!res.ok) throw new Error(`${init.method || 'GET'} ${path} -> HTTP ${res.status} ${typeof body === 'string' ? body : JSON.stringify(body)}`)
  return body
}
const rpc = (fn, args = {}) => call(`/rest/v1/rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) })

let objects = 0, rows = 0
try {
  for (let batch = 0; batch < 100; batch++) {
    const expired = await rpc('expired_screenshots', { p_limit: 500 })
    if (!expired.length) break
    if (dry) { objects += expired.length; console.log(`[dry-run] would delete ${expired.length} images (oldest ${expired[0].storage_path})`); break }
    await call(`/storage/v1/object/${BUCKET}`, { method: 'DELETE', body: JSON.stringify({ prefixes: expired.map((r) => r.storage_path) }) })
    rows += Number(await rpc('delete_screenshot_rows', { p_ids: expired.map((r) => r.id) }))
    objects += expired.length
    console.log(`deleted batch ${batch + 1}: ${expired.length} images`)
  }
  const sql = dry ? null : await rpc('run_retention')
  console.log(JSON.stringify({ dryRun: dry, imagesRemoved: objects, rowsDeleted: rows, sql }, null, 2))
} catch (e) {
  console.error('Retention failed:', e.message)
  process.exit(1)
}
