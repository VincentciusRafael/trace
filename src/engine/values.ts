import type { CellValue, ColumnDataType, ColumnSchema, DataRow } from '@/types/domain'

const NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const ISO_DATE_PATTERN = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/
const US_DATE_PATTERN = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/

export function isMissingValue(value: CellValue | undefined): boolean {
  if (value === null || value === undefined) return true
  if (typeof value === 'string') return value.trim() === ''
  return false
}

/** Converts a raw CSV field to the domain cell representation. Empty strings are missing (null). */
export function normalizeRawCell(raw: string): string | null {
  return raw === '' ? null : raw
}

export function parseStrictNumber(value: CellValue): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!NUMBER_PATTERN.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

export function parseStrictBoolean(value: CellValue): boolean | null {
  if (typeof value === 'boolean') return value
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  if (normalized === 'true') return true
  if (normalized === 'false') return false
  return null
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function buildIsoDate(year: number, month: number, day: number): string | null {
  if (year < 1000 || year > 9999) return null
  if (month < 1 || month > 12) return null
  if (day < 1 || day > daysInMonth(year, month)) return null
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * Parses deterministic date-only formats into canonical ISO (YYYY-MM-DD).
 * Supported: YYYY-MM-DD, YYYY/MM/DD (with optional single-digit month/day), and US M/D/YYYY.
 */
export function parseDateValue(value: CellValue): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '') return null

  const isoMatch = ISO_DATE_PATTERN.exec(trimmed)
  if (isoMatch) {
    const year = Number(isoMatch[1])
    const month = Number(isoMatch[2])
    const day = Number(isoMatch[3])
    return buildIsoDate(year, month, day)
  }

  const usMatch = US_DATE_PATTERN.exec(trimmed)
  if (usMatch) {
    const month = Number(usMatch[1])
    const day = Number(usMatch[2])
    const year = Number(usMatch[3])
    return buildIsoDate(year, month, day)
  }

  return null
}

export function matchesDataType(value: CellValue, dataType: ColumnDataType): boolean {
  if (isMissingValue(value)) return true
  switch (dataType) {
    case 'number':
      return parseStrictNumber(value) !== null
    case 'boolean':
      return parseStrictBoolean(value) !== null
    case 'date':
      return parseDateValue(value) !== null
    case 'string':
      return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
  }
}

export function inferColumnType(values: CellValue[]): ColumnDataType {
  const present = values.filter((value) => !isMissingValue(value))
  if (present.length === 0) return 'string'
  if (present.every((value) => parseStrictBoolean(value) !== null)) return 'boolean'
  if (present.every((value) => parseStrictNumber(value) !== null)) return 'number'
  if (present.every((value) => parseDateValue(value) !== null)) return 'date'
  return 'string'
}

export function inferColumnSchema(headers: string[], rows: DataRow[]): ColumnSchema[] {
  return headers.map((name) => {
    const values = rows.map((row) => row[name] ?? null)
    const nullable = values.some((value) => isMissingValue(value))
    return {
      name,
      dataType: inferColumnType(values),
      nullable,
    }
  })
}

export function canonicalCellKey(value: CellValue, dataType?: ColumnDataType): string | null {
  if (isMissingValue(value)) return null
  switch (dataType) {
    case 'number': {
      const parsed = parseStrictNumber(value)
      return parsed === null ? String(value) : String(parsed)
    }
    case 'boolean': {
      const parsed = parseStrictBoolean(value)
      return parsed === null ? String(value) : String(parsed)
    }
    case 'date': {
      const parsed = parseDateValue(value)
      return parsed ?? String(value)
    }
    case 'string':
    case undefined:
      return String(value)
  }
}

export function rowKey(
  row: DataRow,
  columns: string[],
  typeByColumn?: Map<string, ColumnDataType>,
): string {
  return JSON.stringify(columns.map((column) => canonicalCellKey(row[column] ?? null, typeByColumn?.get(column))))
}

export function schemaTypeMap(schema: ColumnSchema[]): Map<string, ColumnDataType> {
  return new Map(schema.map((column) => [column.name, column.dataType]))
}
