'use client'

import { Download, Search } from 'lucide-react'
import type { ExportFormat } from '@/lib/export'

export const inputCls = 'border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-900 text-sm'

export function SearchBox({ value, onChange, placeholder = 'Search…' }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <label className="relative block">
      <span className="sr-only">{placeholder}</span>
      <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className={`${inputCls} pl-9 w-64`} />
    </label>
  )
}

export function DateRange({ from, to, onChange, max }: { from: string; to: string; onChange: (from: string, to: string) => void; max?: string }) {
  return (
    <div className="flex items-end gap-2">
      <label className="text-sm text-gray-600">From
        <input type="date" value={from} max={to || max} onChange={(e) => onChange(e.target.value, to)} className={`${inputCls} block mt-1`} />
      </label>
      <label className="text-sm text-gray-600">To
        <input type="date" value={to} min={from} max={max} onChange={(e) => onChange(from, e.target.value)} className={`${inputCls} block mt-1`} />
      </label>
    </div>
  )
}

export function ExportButtons({ onExport, disabled }: { onExport: (f: ExportFormat) => void; disabled?: boolean }) {
  return (
    <div className="flex gap-2">
      <button disabled={disabled} onClick={() => onExport('csv')} className="flex items-center gap-2 px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white font-medium rounded-lg disabled:opacity-50">
        <Download className="w-4 h-4" /> CSV
      </button>
      <button disabled={disabled} onClick={() => onExport('xlsx')} className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-medium rounded-lg disabled:opacity-50">
        <Download className="w-4 h-4" /> Excel
      </button>
    </div>
  )
}

export const matches = (q: string, ...fields: (string | null | undefined)[]) => {
  const s = q.trim().toLowerCase()
  return !s || fields.some((f) => (f ?? '').toLowerCase().includes(s))
}
