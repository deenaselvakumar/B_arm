'use client'

import { Info } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Tone, WellnessStatus } from '@/lib/userReport'

export const TONE_TEXT: Record<Tone | 'gray' | 'blue', string> = {
  green: 'text-green-700', amber: 'text-amber-700', red: 'text-red-700', gray: 'text-gray-600', blue: 'text-blue-700',
}
export const TONE_CHIP: Record<Tone | 'gray' | 'blue', string> = {
  green: 'bg-green-100 text-green-800', amber: 'bg-amber-100 text-amber-900', red: 'bg-red-100 text-red-700', gray: 'bg-gray-100 text-gray-700', blue: 'bg-blue-100 text-blue-800',
}
export const TONE_BAR: Record<Tone, string> = { green: '#16a34a', amber: '#d97706', red: '#dc2626' }
export const INDIGO = '#6366f1'

export const pctText = (v: number | null | undefined, digits = 0) => (v == null ? '-' : `${v.toFixed(digits)}%`)
export const NO_DATA = 'No data'
/** Percentage, or "No data" when there are no 5-minute buckets behind it. */
export const scoreText = (v: number | null | undefined, digits = 0) => (v == null ? NO_DATA : `${v.toFixed(digits)}%`)
/** "Based on 12.5 h of 5-minute data" / "No 5-minute data". */
export const basedOnText = (hours: number) => (hours > 0 ? `Based on ${hours >= 10 ? hours.toFixed(0) : hours.toFixed(1)} h of 5-minute data` : 'No 5-minute data')
export const hoursText = (min: number) => `${Math.floor(min / 60)}h ${String(Math.round(min % 60)).padStart(2, '0')}m`
export const hhmmText = (mins: number) => `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(Math.round(mins % 60)).padStart(2, '0')}`
export const clock12 = (mins: number) => { const h = Math.floor(mins / 60) % 24; return `${h % 12 || 12}${h >= 12 ? 'pm' : 'am'}` }
export const timeIST = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true })
export const stampIST = (iso: string) => `${new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })} IST`
export const dayLabel = (d: string, opts: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short' }) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' })

export function Card({ title, actions, children, className = '', testId }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; testId?: string }) {
  return (
    <section data-testid={testId} className={`bg-white rounded-xl border border-gray-200 shadow-sm ${className}`}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-2 px-5 pt-4">
          <h3 className="font-semibold text-gray-900">{title}</h3>
          <div className="flex items-center gap-1 print:hidden">{actions}</div>
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  )
}

/** (i) icon with a hover/focus tooltip. Used to show the formula next to every score. */
export function InfoTip({ label, children, align = 'left' }: { label: string; children: ReactNode; align?: 'left' | 'right' }) {
  return (
    <span className="relative inline-flex group align-middle">
      <button type="button" aria-label={`How is ${label} calculated?`} className="text-gray-400 hover:text-indigo-600 focus:text-indigo-600 focus:outline-none"><Info className="w-4 h-4" /></button>
      <span role="tooltip" className={`hidden group-hover:block group-focus-within:block absolute z-30 top-6 w-72 rounded-lg bg-gray-900 text-gray-100 text-xs leading-relaxed p-3 shadow-xl border border-gray-700 font-normal normal-case text-left ${align === 'right' ? 'right-0' : 'left-0'}`}>
        {children}
      </span>
    </span>
  )
}

export function IconButton({ title, onClick, active, children, disabled }: { title: string; onClick: () => void; active?: boolean; children: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" title={title} aria-label={title} aria-pressed={active} disabled={disabled} onClick={onClick}
      className={`p-1.5 rounded-lg border text-sm ${active ? 'bg-indigo-100 border-indigo-300 text-indigo-700' : 'bg-white border-gray-200 text-gray-600 hover:bg-indigo-50'} disabled:opacity-50`}>
      {children}
    </button>
  )
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: readonly T[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden text-sm print:hidden" role="group">
      {options.map((o) => (
        <button key={o} type="button" onClick={() => onChange(o)} aria-pressed={value === o}
          className={`px-3 py-1.5 ${value === o ? 'bg-indigo-600 text-white' : 'bg-white text-gray-700 hover:bg-indigo-50'}`}>{o}</button>
      ))}
    </div>
  )
}

export const WELLNESS_CHIP: Record<WellnessStatus, string> = {
  HEALTHY: 'bg-green-100 text-green-800', OVERWORKED: 'bg-amber-100 text-amber-900', 'BURNOUT RISK': 'bg-red-100 text-red-700',
  UNDERUTILIZED: 'bg-blue-100 text-blue-800', 'NO DATA': 'bg-gray-100 text-gray-700',
}

export const primaryBtn = 'px-4 py-2 text-sm font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50'
export const ghostBtn = 'px-3 py-1.5 text-sm rounded-lg border border-gray-200 bg-white text-gray-700 hover:bg-indigo-50 disabled:opacity-50'

export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-gray-500 py-6 text-center">{children}</p>
}
