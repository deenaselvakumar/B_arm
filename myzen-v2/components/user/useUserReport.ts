'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSnapshot } from '@/components/SnapshotProvider'
import type { BucketRow } from '@/lib/scoring'
import type { Snapshot } from '@/lib/types'
import type { ReportCtx } from '@/lib/userReport'

export interface Device { machine: string; os: string | null; agent_version: string | null; ip: string | null; first_seen: string; last_seen: string }
export interface Note { id: string; employee_id: string; author_id: string | null; author_name: string | null; kind: 'note' | 'feedback'; body: string; created_at: string }
export interface Extras { mode: 'demo' | 'supabase'; today: string; warnings: string[]; buckets: BucketRow[]; devices: Device[]; notes: Note[]; managers: { id: string; name: string; email: string }[] }

export function buildCtx(snap: Snapshot, empId: string): ReportCtx | null {
  const emp = snap.employees.find((e) => e.id === empId)
  if (!emp) return null
  const mine = <T extends { employee_id: string }>(rows: T[]) => rows.filter((r) => r.employee_id === empId)
  return {
    today: snap.today, now: snap.now, config: snap.config, emp,
    stats: mine(snap.dailyStats), punches: mine(snap.punches), breaks: mine(snap.breaks), timesheet: mine(snap.timesheet),
    holidays: snap.holidays, leaves: mine(snap.leaves),
  }
}

export function useUserReport(empId: string | null) {
  const { snap, refresh } = useSnapshot()
  const [extras, setExtras] = useState<Extras | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const reload = useCallback(async () => {
    if (!empId) return
    setLoading(true)
    try {
      const res = await fetch(`/api/user-detail?employee=${encodeURIComponent(empId)}`, { cache: 'no-store' })
      const j = await res.json()
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`)
      setExtras(j); setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the user report')
    } finally { setLoading(false) }
  }, [empId])

  useEffect(() => { setExtras(null); reload() }, [reload])

  const team = useMemo(() => (snap ? snap.employees.filter((e) => !e.is_manager).map((e) => buildCtx(snap, e.id)).filter((c): c is ReportCtx => !!c) : []), [snap])
  const ctx = useMemo(() => team.find((c) => c.emp.id === empId) ?? null, [team, empId])
  const reloadAll = useCallback(() => { refresh(); reload() }, [refresh, reload])
  return { snap, ctx, team, extras, buckets: extras?.buckets ?? [], error, loading, reload, reloadAll }
}
