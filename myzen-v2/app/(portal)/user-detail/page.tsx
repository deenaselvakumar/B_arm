'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { FileText, Mail, Printer, RefreshCw } from 'lucide-react'
import { Loading } from '@/components/SnapshotProvider'
import ScreenshotGallery from '@/components/ScreenshotGallery'
import { appUsage, staff } from '@/lib/derive'
import { downloadRows } from '@/lib/export'
import { userReportRows } from '@/lib/userExport'
import { addDays, highlights, mondayOf, monthOf, monthScores, weekDates, wellness } from '@/lib/userReport'
import AttendanceTab from '@/components/user/AttendanceTab'
import DevicesTab from '@/components/user/DevicesTab'
import Header from '@/components/user/Header'
import NotesPanel from '@/components/user/NotesPanel'
import { AlertsCard, AppsCard, HighlightsCard, ProductivityDonut, TodaySummary } from '@/components/user/Panels'
import PerformanceTab from '@/components/user/PerformanceTab'
import ProductivityTab from '@/components/user/ProductivityTab'
import SettingsTab from '@/components/user/SettingsTab'
import TaskInsightsTab from '@/components/user/TaskInsightsTab'
import TrendCard from '@/components/user/TrendCard'
import { useUserReport } from '@/components/user/useUserReport'
import WeekTimeline from '@/components/user/WeekTimeline'
import { Card, dayLabel, ghostBtn } from '@/components/user/ui'

const TABS = ['Overview', 'Attendance', 'Task Insights', 'Productivity', 'Devices', 'Screenshots', 'Performance Summary', 'Settings'] as const
type Tab = (typeof TABS)[number]
const PIN_KEY = 'myzen.pinnedTrend'

export default function UserDetailPage() {
  const router = useRouter()
  const [selected, setSelected] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('Overview')
  const [pinned, setPinned] = useState(false)
  const { snap, ctx, team, extras, buckets, error, loading, reload, reloadAll } = useUserReport(selected)

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('employee')
    if (id) setSelected(id)
    setPinned(window.localStorage.getItem(PIN_KEY) === '1')
  }, [])
  useEffect(() => {
    if (!selected && snap) setSelected(staff(snap)[0]?.id ?? null)
  }, [snap, selected])

  const togglePin = () => { setPinned((p) => { window.localStorage.setItem(PIN_KEY, p ? '0' : '1'); return !p }) }
  const choose = (id: string) => {
    setSelected(id)
    window.history.replaceState(null, '', `${window.location.pathname}?employee=${id}`)
  }

  const week = useMemo(() => (ctx ? weekDates(mondayOf(ctx.today)) : []), [ctx])
  const usage = useMemo(() => (snap && ctx ? appUsage(snap, ctx.emp.id, addDays(ctx.today, -13), ctx.today) : []), [snap, ctx])
  const insights = useMemo(() => {
    if (!snap || !ctx) return []
    const distracting = appUsage(snap, ctx.emp.id, week[0], week[6]).filter((r) => r.category === 'unproductive')[0]
    return highlights(ctx, week, buckets, distracting ? { app: distracting.url ?? distracting.app, minutes: distracting.minutes } : null)
  }, [snap, ctx, week, buckets])

  if (!snap) return <Loading />
  if (!ctx) {
    return selected && staff(snap).length ? <p className="text-gray-600">That employee is not mapped to you. <button className="text-indigo-600 underline" onClick={() => setSelected(staff(snap)[0].id)}>Show my first employee</button></p> : <p className="text-gray-600">No employees are mapped to you yet.</p>
  }

  const month = monthOf(ctx.today)
  const latest = snap.latest.find((s) => s.employee_id === ctx.emp.id)
  const summaryMail = () => {
    const sc = monthScores(ctx, month, buckets)
    const w = wellness(ctx)
    const f = (v: number | null) => (v == null ? 'n/a' : `${v.toFixed(0)}%`)
    const body = [`Hi ${ctx.emp.name.split(' ')[0]},`, '', `Your summary for ${month}:`, `- Productivity: ${f(sc.productivity)}`, `- Attendance: ${f(sc.attendance)}`, `- Performance: ${f(sc.performance)}`, `- Wellness: ${w.status}`, '', `Regards,`, snap.manager.name].join('\n')
    window.location.href = `mailto:${encodeURIComponent(ctx.emp.email)}?subject=${encodeURIComponent(`Your MyZen summary - ${month}`)}&body=${encodeURIComponent(body)}`
  }
  const exportReport = (f: 'csv' | 'xlsx') => downloadRows(userReportRows(ctx, month), `user_report_${ctx.emp.name.replace(/\W+/g, '_')}_${month}`, f, 'User report')

  return (
    <div className="space-y-5" data-testid="user-detail">
      <Header snap={snap} ctx={ctx} team={team} buckets={buckets} onSwitch={choose} onBack={() => router.back()} />

      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <p className="text-sm text-gray-500">{dayLabel(ctx.today, { day: '2-digit', month: 'long', year: 'numeric' })} · all times IST</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={summaryMail} className={ghostBtn} title="Opens your mail client with a pre-filled summary. Nothing is sent by the server."><Mail className="w-4 h-4 inline mr-1" />Send summary email</button>
          <button type="button" onClick={() => exportReport('csv')} className={ghostBtn}><FileText className="w-4 h-4 inline mr-1" />Report CSV</button>
          <button type="button" onClick={() => exportReport('xlsx')} className={ghostBtn}><FileText className="w-4 h-4 inline mr-1" />Report Excel</button>
          <button type="button" onClick={() => window.print()} className={ghostBtn}><Printer className="w-4 h-4 inline mr-1" />PDF</button>
          <button type="button" onClick={reloadAll} className={ghostBtn} aria-label="Refresh data"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /></button>
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700" role="alert">{error}</div>}
      {extras?.warnings.filter((w) => !w.startsWith('Devices') && !w.startsWith('Notes')).map((w) => <div key={w} className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">{w}</div>)}

      <div className="bg-white rounded-xl border border-gray-200 shadow-sm print:hidden">
        <nav className="flex gap-1 px-4 border-b border-gray-200 overflow-x-auto" role="tablist" aria-label="User detail sections">
          {TABS.map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} data-testid={`tab-${t.toLowerCase().replace(/\s+/g, '-')}`}
              className={`py-3.5 px-3 border-b-2 font-medium text-sm whitespace-nowrap ${tab === t ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>{t}</button>
          ))}
          <span className="py-3.5 px-3 text-sm whitespace-nowrap text-gray-400 cursor-not-allowed" title="Field monitoring is not available yet" aria-disabled="true">Field Monitoring <span className="ml-1 text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 align-middle">coming soon</span></span>
        </nav>
      </div>

      {pinned && tab !== 'Overview' && <TrendCard ctx={ctx} team={team} pinned onPin={togglePin} onRefresh={reloadAll} compact />}

      {tab === 'Overview' && (
        <div className="space-y-6" data-testid="overview-tab">
          <div className="grid lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-6 min-w-0">
              <TrendCard ctx={ctx} team={team} pinned={pinned} onPin={togglePin} onRefresh={reloadAll} />
              <WeekTimeline ctx={ctx} buckets={buckets} />
            </div>
            <div className="space-y-6">
              <HighlightsCard items={insights} range={`${dayLabel(week[0])} - ${dayLabel(week[6])}`} />
              <TodaySummary ctx={ctx} buckets={buckets} latestEnd={latest?.end_time ?? null} onReport={() => setTab('Productivity')} />
            </div>
          </div>
          <div className="grid lg:grid-cols-2 gap-6">
            <ProductivityDonut ctx={ctx} month={month} />
            <AppsCard rows={usage} subtitle="Last 14 days" />
          </div>
          <div className="grid lg:grid-cols-2 gap-6">
            <AlertsCard ctx={ctx} buckets={buckets} />
            <NotesPanel employeeId={ctx.emp.id} notes={extras?.notes ?? []} myId={snap.manager.id} isAdmin={snap.manager.isAdmin} onChanged={reload} warnings={extras?.warnings ?? []} />
          </div>
        </div>
      )}
      {tab === 'Attendance' && <AttendanceTab ctx={ctx} />}
      {tab === 'Task Insights' && <TaskInsightsTab ctx={ctx} />}
      {tab === 'Productivity' && <ProductivityTab ctx={ctx} buckets={buckets} usage={usage} />}
      {tab === 'Devices' && <DevicesTab devices={extras?.devices ?? []} now={snap.now} warnings={extras?.warnings ?? []} loading={loading} />}
      {tab === 'Screenshots' && <Card title="Screenshots" testId="screenshots-tab"><ScreenshotGallery employeeId={ctx.emp.id} /></Card>}
      {tab === 'Performance Summary' && <PerformanceTab ctx={ctx} team={team} />}
      {tab === 'Settings' && <SettingsTab ctx={ctx} snap={snap} extras={extras} onSaved={reloadAll} />}
    </div>
  )
}
