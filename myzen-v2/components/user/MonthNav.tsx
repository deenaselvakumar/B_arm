'use client'

import { ChevronLeft, ChevronRight } from 'lucide-react'
import { addDays, monthStart } from '@/lib/userReport'

export const monthTitle = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
export const shiftMonth = (m: string, n: number) => {
  const d = new Date(`${monthStart(m)}T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + n)
  return d.toISOString().slice(0, 7)
}

export default function MonthNav({ month, current, onChange }: { month: string; current: string; onChange: (m: string) => void }) {
  return (
    <div className="inline-flex items-center gap-2 print:hidden">
      <button type="button" aria-label="Previous month" onClick={() => onChange(shiftMonth(month, -1))} className="p-1.5 rounded-lg border border-gray-200 hover:bg-indigo-50"><ChevronLeft className="w-4 h-4" /></button>
      <span className="text-sm font-medium text-gray-900 w-36 text-center" data-testid="month-title">{monthTitle(month)}</span>
      <button type="button" aria-label="Next month" disabled={month >= current} onClick={() => onChange(shiftMonth(month, 1))} className="p-1.5 rounded-lg border border-gray-200 hover:bg-indigo-50 disabled:opacity-40"><ChevronRight className="w-4 h-4" /></button>
    </div>
  )
}
export { addDays }
