import { buildXlsx } from './xlsx'
import { toCsv } from './csv'

export type ExportFormat = 'csv' | 'xlsx'

export function downloadRows(rows: (string | number)[][], baseName: string, format: ExportFormat, sheetName?: string) {
  const blob = format === 'xlsx'
    ? new Blob([buildXlsx(rows, sheetName) as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    : new Blob(['\ufeff' + toCsv(rows)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${baseName}.${format}`
  a.click()
  URL.revokeObjectURL(url)
}
