'use client'

import { useEffect, useMemo, useState } from 'react'
import { ExportButtons } from '@/components/Controls'
import { downloadRows, type ExportFormat } from '@/lib/export'
import { BAND_COLOR, BAND_LABEL, scoreBand, summarizeBuckets, topApps, type BucketRow, type ScoreBand } from '@/lib/scoring'

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false })
const minutes = (s: number) => `${Math.floor(s / 3600)}h ${String(Math.round((s % 3600) / 60)).padStart(2, '0')}m`

// One employee, one IST day: 5-minute score timeline, keystroke/mouse counts per bucket and the top apps.
export default function ActivityTimeline({ employeeId, employeeName, day, onDay, max }: { employeeId: string; employeeName: string; day: string; onDay: (d: string) => void; max: string }) {
  const [rows, setRows] = useState<BucketRow[] | null>(null)
  const [error, setError] = useState('')
  const [hover, setHover] = useState<BucketRow | null>(null)
  const [showTable, setShowTable] = useState(false)

  useEffect(() => {
    let live = true
    setRows(null); setError('')
    fetch(`/api/buckets?employee=${encodeURIComponent(employeeId)}&from=${day}`, { cache: 'no-store' })
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Could not load activity'); return j })
      .then((j) => { if (live) setRows(j.buckets) })
      .catch((e) => { if (live) setError(e.message) })
    return () => { live = false }
  }, [employeeId, day])

  const sum = useMemo(() => summarizeBuckets(rows ?? []), [rows])
  const apps = useMemo(() => topApps(rows ?? []), [rows])
  const maxApp = apps[0]?.seconds || 1

  const exportDay = (f: ExportFormat) => downloadRows(
    [['Employee', 'Time (IST)', 'Score', 'Keystrokes', 'Mouse events', 'Scroll notches', 'Active (s)', 'Idle (s)', 'Productive (s)', 'Neutral (s)', 'Unproductive (s)', 'Top app'],
      ...(rows ?? []).map((b) => [employeeName, hhmm(b.bucket_start), Number(b.score), b.keystrokes, b.mouse_events, b.scroll_count ?? 0, b.active_seconds, b.idle_seconds, b.productive_seconds, b.neutral_seconds, b.unproductive_seconds, topApps([b], 1)[0]?.app ?? ''])],
    `activity_${employeeName.replace(/\W+/g, '_')}_${day}`, f, 'Activity')

  return (
    <div className="space-y-4" data-testid="activity-timeline">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <label className="text-sm text-gray-600">Day
          <input type="date" value={day} max={max} onChange={(e) => e.target.value && onDay(e.target.value)} className="border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-900 text-sm block mt-1" />
        </label>
        <ExportButtons onExport={exportDay} disabled={!rows?.length} />
      </div>

      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
      {!error && rows === null && <p className="text-sm text-gray-500">Loading activity…</p>}
      {rows && rows.length === 0 && <p className="text-sm text-gray-500" data-testid="timeline-empty">No 5-minute activity recorded for this day. Buckets are written by the desktop agent while the employee is punched in.</p>}

      {rows && rows.length > 0 && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              ['Productivity (day)', sum.hasData ? `${sum.pct.toFixed(1)}%` : 'No data'], ['Tracked time', minutes(sum.trackedSeconds)],
              ['Keystrokes (count)', sum.keystrokes.toLocaleString('en-IN')], ['Mouse events / scroll notches', `${sum.mouseEvents.toLocaleString('en-IN')} / ${sum.scrollNotches.toLocaleString('en-IN')}`],
            ].map(([l, v]) => (
              <div key={l} className="rounded-lg bg-gray-50 border border-gray-200 p-3">
                <p className="text-xs text-gray-500">{l}</p>
                <p className="text-xl font-semibold text-gray-900" data-testid={l === 'Productivity (day)' ? 'day-productivity' : undefined}>{v}</p>
              </div>
            ))}
          </div>

          <div>
            <p className="text-sm font-medium text-gray-700 mb-1">5-minute timeline, coloured by score</p>
            <div className="flex h-10 rounded-md overflow-hidden border border-gray-200 bg-gray-100" role="img" aria-label="Productivity score per 5-minute bucket" onMouseLeave={() => setHover(null)}>
              {rows.map((b) => (
                <div key={b.bucket_start} data-testid="bucket-cell" className="flex-1 min-w-[2px] border-r border-white/40"
                  style={{ backgroundColor: BAND_COLOR[scoreBand(b)], opacity: scoreBand(b) === 'idle' ? 0.6 : 0.55 + (Number(b.score) / 100) * 0.45 }}
                  title={`${hhmm(b.bucket_start)}  score ${Number(b.score).toFixed(0)}  keys ${b.keystrokes}  mouse ${b.mouse_events}  scroll ${b.scroll_count ?? 0}`}
                  onMouseEnter={() => setHover(b)} />
              ))}
            </div>
            <div className="flex justify-between text-xs text-gray-500 mt-1"><span>{hhmm(rows[0].bucket_start)}</span><span>{hhmm(rows[rows.length - 1].bucket_start)}</span></div>
            <p className="text-xs text-gray-600 mt-2 h-4" data-testid="bucket-hover">
              {hover ? `${hhmm(hover.bucket_start)}: score ${Number(hover.score).toFixed(0)} · ${hover.keystrokes} keystrokes · ${hover.mouse_events} mouse events · ${hover.scroll_count ?? 0} scroll notches · ${topApps([hover], 1)[0]?.app ?? '-'}` : 'Hover a block for details.'}
            </p>
            <div className="flex flex-wrap gap-4 text-xs text-gray-600">
              {(Object.keys(BAND_LABEL) as ScoreBand[]).map((k) => <span key={k} className="flex items-center gap-1"><i className="inline-block w-3 h-3 rounded-sm" style={{ backgroundColor: BAND_COLOR[k] }} />{BAND_LABEL[k]}</span>)}
            </div>
          </div>

          <div>
            <p className="text-sm font-medium text-gray-700 mb-2">Top apps (time in 5-minute buckets)</p>
            <div className="space-y-1">
              {apps.map((a) => (
                <div key={a.app} className="flex items-center gap-3 text-sm">
                  <span className="w-44 truncate text-gray-800">{a.app}</span>
                  <div className="flex-1 bg-gray-100 rounded h-2"><div className="h-2 rounded bg-blue-500" style={{ width: `${(a.seconds / maxApp) * 100}%` }} /></div>
                  <span className="w-16 text-right text-gray-600">{minutes(a.seconds)}</span>
                </div>
              ))}
            </div>
          </div>

          <button onClick={() => setShowTable((v) => !v)} className="text-sm text-blue-600 hover:underline">{showTable ? 'Hide' : 'Show'} bucket table ({rows.length})</button>
          {showTable && (
            <div className="max-h-80 overflow-auto border border-gray-200 rounded-lg">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-white"><tr className="border-b border-gray-200 text-left font-semibold text-gray-700"><th className="py-2 px-3">Time (IST)</th><th className="px-3">Score</th><th className="px-3">Keystrokes</th><th className="px-3">Mouse</th><th className="px-3">Scroll</th><th className="px-3">Idle</th><th className="px-3">Top app</th></tr></thead>
                <tbody>
                  {rows.map((b) => (
                    <tr key={b.bucket_start} className="border-b border-gray-100">
                      <td className="py-1.5 px-3">{hhmm(b.bucket_start)}</td>
                      <td className="px-3"><span className="inline-block w-2 h-2 rounded-full mr-2" style={{ backgroundColor: BAND_COLOR[scoreBand(b)] }} />{b.active_seconds <= 0 ? 'idle' : Number(b.score).toFixed(0)}</td>
                      <td className="px-3">{b.keystrokes}</td><td className="px-3">{b.mouse_events}</td><td className="px-3">{b.scroll_count ?? 0}</td><td className="px-3">{b.idle_seconds}s</td>
                      <td className="px-3 text-gray-700">{topApps([b], 1)[0]?.app ?? '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-gray-500">Only counts are stored: keystrokes, mouse events and scroll-wheel notches per 5 minutes, never which keys, never window titles.</p>
        </>
      )}
    </div>
  )
}
