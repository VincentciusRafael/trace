import Papa from 'papaparse'
import type { ColumnSchema, DataRow } from '@/types/domain'
import { inferColumnSchema, normalizeRawCell } from './values'

export const MAX_CSV_FILE_SIZE_BYTES = 10 * 1024 * 1024

const ACCEPTED_CSV_MIME_TYPES = new Set([
  '',
  'text/csv',
  'application/csv',
  'text/x-csv',
  'application/x-csv',
  'text/plain',
  'text/comma-separated-values',
  'application/vnd.ms-excel',
  'application/octet-stream',
])

export interface CsvFileMeta {
  name: string
  size: number
  type: string
}

export interface FileValidationIssue {
  code: 'extension' | 'mime' | 'empty' | 'too_large'
  message: string
}

export interface ParsedCsv {
  headers: string[]
  rows: DataRow[]
  schema: ColumnSchema[]
  /** Blocking structural errors. A CSV with errors must not be imported. */
  errors: string[]
  /** Non-blocking anomalies surfaced in the preview. */
  warnings: string[]
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function validateCsvFileMeta(file: CsvFileMeta): FileValidationIssue[] {
  const issues: FileValidationIssue[] = []
  if (!file.name.toLowerCase().endsWith('.csv')) {
    issues.push({
      code: 'extension',
      message: `Only .csv files are supported. "${file.name || 'Unnamed file'}" has an unsupported extension.`,
    })
  }

  const mimeType = file.type.split(';')[0]?.trim().toLowerCase() ?? ''
  if (!ACCEPTED_CSV_MIME_TYPES.has(mimeType)) {
    issues.push({
      code: 'mime',
      message: `Unsupported file type "${mimeType}". Upload a plain-text CSV file.`,
    })
  }

  if (file.size <= 0) {
    issues.push({
      code: 'empty',
      message: 'The file is empty (0 bytes). Add a header row and at least one data row.',
    })
  } else if (file.size > MAX_CSV_FILE_SIZE_BYTES) {
    issues.push({
      code: 'too_large',
      message: `File is too large (${formatBytes(file.size)}). Maximum supported size is ${formatBytes(MAX_CSV_FILE_SIZE_BYTES)}.`,
    })
  }

  return issues
}

export interface DecodeResult {
  text: string | null
  error: string | null
}

export function decodeCsvBytes(bytes: Uint8Array): DecodeResult {
  if (bytes.byteLength === 0) {
    return { text: null, error: 'The file is empty (0 bytes). Add a header row and at least one data row.' }
  }

  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return { text: null, error: 'The file is not valid UTF-8 text and cannot be parsed as CSV.' }
  }

  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1)
  }
  if (text.includes('\u0000')) {
    return { text: null, error: 'The file contains binary data and cannot be parsed as CSV.' }
  }
  return { text, error: null }
}

/** Parses decoded CSV text into a normalized table. Never invents values for malformed rows beyond padding/truncating. */
export function parseCsvText(rawText: string): ParsedCsv {
  const emptyResult = (message: string): ParsedCsv => ({
    headers: [],
    rows: [],
    schema: [],
    errors: [message],
    warnings: [],
  })

  let text = rawText
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  if (text.trim() === '') {
    return emptyResult('The CSV file is empty. Add a header row and at least one data row.')
  }

  const parsed = Papa.parse<string[]>(text, {
    skipEmptyLines: 'greedy',
    dynamicTyping: false,
  })

  const errors: string[] = []
  const warnings: string[] = []

  for (const error of parsed.errors) {
    if (error.code === 'UndetectableDelimiter') continue
    const rowHint = typeof error.row === 'number' ? ` near row ${error.row + 1}` : ''
    errors.push(`CSV syntax error${rowHint}: ${error.message}. Check for unclosed quotes or malformed quoting.`)
  }

  const records = parsed.data
  if (records.length === 0) {
    errors.push('The CSV file does not contain a header row.')
    return { headers: [], rows: [], schema: [], errors, warnings }
  }

  const rawHeader = records[0] ?? []
  const headers = rawHeader.map((name) => String(name ?? '').trim())
  if (headers.length === 0) {
    errors.push('The CSV file does not contain any columns.')
  }

  const seenHeaders = new Set<string>()
  const duplicateHeaders = new Set<string>()
  headers.forEach((name, index) => {
    if (name === '') {
      errors.push(`Header column ${index + 1} is empty. Every column needs a name.`)
      return
    }
    if (seenHeaders.has(name)) {
      duplicateHeaders.add(name)
    }
    seenHeaders.add(name)
  })
  if (duplicateHeaders.size > 0) {
    errors.push(`Duplicate column name(s): ${[...duplicateHeaders].map((name) => `"${name}"`).join(', ')}.`)
  }

  const rows: DataRow[] = []
  if (errors.length === 0) {
    for (let index = 1; index < records.length; index += 1) {
      const record = records[index] ?? []
      const rowNumber = index
      let cells = record
      if (record.length > headers.length) {
        warnings.push(
          `Row ${rowNumber} has ${record.length} fields; expected ${headers.length}. Extra fields were ignored.`,
        )
        cells = record.slice(0, headers.length)
      } else if (record.length < headers.length) {
        warnings.push(
          `Row ${rowNumber} has ${record.length} fields; expected ${headers.length}. Missing fields were treated as empty.`,
        )
        cells = [...record, ...Array<string>(headers.length - record.length).fill('')]
      }

      const row: DataRow = {}
      headers.forEach((header, columnIndex) => {
        row[header] = normalizeRawCell(cells[columnIndex] ?? '')
      })
      rows.push(row)
    }

    if (rows.length === 0) {
      errors.push('The CSV file has a header row but no data rows.')
    }
  }

  const schema = errors.length === 0 ? inferColumnSchema(headers, rows) : []

  return { headers, rows, schema, errors, warnings }
}

export function parseCsvBytes(bytes: Uint8Array): ParsedCsv {
  const decoded = decodeCsvBytes(bytes)
  if (decoded.error !== null || decoded.text === null) {
    return { headers: [], rows: [], schema: [], errors: [decoded.error ?? 'Unable to decode CSV.'], warnings: [] }
  }
  return parseCsvText(decoded.text)
}

/** Serializes rows to deterministic UTF-8 CSV text with a fixed column order and LF line endings. */
export function serializeCsv(headers: string[], rows: DataRow[]): string {
  const data: string[][] = [headers]
  for (const row of rows) {
    data.push(
      headers.map((header) => {
        const value = row[header]
        return value === null || value === undefined ? '' : String(value)
      }),
    )
  }
  return `${Papa.unparse(data, { newline: '\n' })}\n`
}

export function encodeCsvText(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}
