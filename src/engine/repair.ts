import type {
  CellValue,
  ColumnSchema,
  DataRow,
  RepairCellChange,
  RepairOperation,
  RepairPreview,
} from '@/types/domain'
import { inferColumnSchema, parseDateValue, rowKey } from './values'

export function repairOperationKey(operation: RepairOperation): string {
  switch (operation.type) {
    case 'trim_whitespace':
      return `trim_whitespace:${operation.column}`
    case 'normalize_date':
      return `normalize_date:${operation.column}`
    case 'remove_exact_duplicates':
      return 'remove_exact_duplicates'
  }
}

export function describeRepairOperation(operation: RepairOperation): string {
  switch (operation.type) {
    case 'trim_whitespace':
      return `Trim leading and trailing whitespace in "${operation.column}"`
    case 'normalize_date':
      return `Normalize dates in "${operation.column}" to YYYY-MM-DD`
    case 'remove_exact_duplicates':
      return 'Remove exact duplicate rows (keeping the first occurrence)'
  }
}

interface WorkingRow {
  rowNumber: number
  row: DataRow
}

function applyOperationToWorkingRows(
  working: WorkingRow[],
  schema: ColumnSchema[],
  operation: RepairOperation,
): WorkingRow[] {
  switch (operation.type) {
    case 'trim_whitespace':
      return working.map((entry) => {
        const value = entry.row[operation.column]
        if (typeof value !== 'string') return entry
        const trimmed = value.trim()
        if (trimmed === value) return entry
        return {
          rowNumber: entry.rowNumber,
          row: { ...entry.row, [operation.column]: trimmed === '' ? null : trimmed },
        }
      })
    case 'normalize_date':
      return working.map((entry) => {
        const value = entry.row[operation.column]
        if (typeof value !== 'string') return entry
        const parsed = parseDateValue(value)
        if (parsed === null || parsed === value) return entry
        return {
          rowNumber: entry.rowNumber,
          row: { ...entry.row, [operation.column]: parsed },
        }
      })
    case 'remove_exact_duplicates': {
      const columns = schema.map((column) => column.name)
      const seen = new Set<string>()
      const kept: WorkingRow[] = []
      for (const entry of working) {
        const key = rowKey(entry.row, columns)
        if (seen.has(key)) continue
        seen.add(key)
        kept.push(entry)
      }
      return kept
    }
  }
}

function applyToWorkingRows(
  rows: DataRow[],
  schema: ColumnSchema[],
  operations: RepairOperation[],
): WorkingRow[] {
  let working: WorkingRow[] = rows.map((row, index) => ({
    rowNumber: index + 1,
    row: { ...row },
  }))
  for (const operation of operations) {
    working = applyOperationToWorkingRows(working, schema, operation)
  }
  return working
}

/** Applies allowlisted operations to cloned rows. Original rows are never mutated. */
export function applyRepairOperations(
  rows: DataRow[],
  schema: ColumnSchema[],
  operations: RepairOperation[],
): DataRow[] {
  return applyToWorkingRows(rows, schema, operations).map((entry) => entry.row)
}

/** Builds a deterministic before/after view of applying operations to the base rows. */
export function buildRepairPreview(
  originalRows: DataRow[],
  schema: ColumnSchema[],
  operations: RepairOperation[],
): RepairPreview {
  const working = applyToWorkingRows(originalRows, schema, operations)
  const keptByRowNumber = new Map<number, DataRow>()
  for (const entry of working) keptByRowNumber.set(entry.rowNumber, entry.row)

  const removedRowNumbers: number[] = []
  const cellChanges: RepairCellChange[] = []
  const headers = schema.map((column) => column.name)

  originalRows.forEach((originalRow, index) => {
    const rowNumber = index + 1
    const finalRow = keptByRowNumber.get(rowNumber)
    if (!finalRow) {
      removedRowNumbers.push(rowNumber)
      return
    }
    for (const column of headers) {
      const original: CellValue = originalRow[column] ?? null
      const proposed: CellValue = finalRow[column] ?? null
      if (original !== proposed) {
        cellChanges.push({ rowNumber, column, original, proposed })
      }
    }
  })

  return {
    operations: operations.map((operation) => ({ ...operation })),
    cellChanges,
    removedRowNumbers,
    rowCountBefore: originalRows.length,
    rowCountAfter: working.length,
    rowCountDelta: working.length - originalRows.length,
  }
}

/**
 * Suggests deterministic, allowlisted repairs based on the current rows.
 * Order: schema column order (trim, then date normalization), then deduplication.
 */
export function detectRepairOpportunities(
  rows: DataRow[],
  schema: ColumnSchema[],
): RepairOperation[] {
  const operations: RepairOperation[] = []
  for (const column of schema) {
    const values = rows.map((row) => row[column.name] ?? null)
    const hasWhitespace = values.some(
      (value) => typeof value === 'string' && value !== value.trim(),
    )
    if (hasWhitespace) {
      operations.push({ type: 'trim_whitespace', column: column.name })
    }

    const needsDateNormalization = values.some((value) => {
      if (typeof value !== 'string') return false
      const parsed = parseDateValue(value)
      if (parsed === null) return false
      const trimmed = value.trim()
      return trimmed !== parsed
    })
    if (needsDateNormalization) {
      operations.push({ type: 'normalize_date', column: column.name })
    }
  }

  const headers = schema.map((column) => column.name)
  const uniqueCount = new Set(rows.map((row) => rowKey(row, headers))).size
  if (uniqueCount < rows.length) {
    operations.push({ type: 'remove_exact_duplicates' })
  }
  return operations
}

export interface PostconditionResult {
  passed: boolean
  detail: string
}

/** Checks that the operation's own normalization postcondition holds on candidate rows. */
export function checkRepairPostcondition(
  rows: DataRow[],
  schema: ColumnSchema[],
  operation: RepairOperation,
): PostconditionResult {
  switch (operation.type) {
    case 'trim_whitespace': {
      if (!schema.some((column) => column.name === operation.column)) {
        return { passed: false, detail: `Column "${operation.column}" is missing from the candidate.` }
      }
      const violations = rows.filter((row) => {
        const value = row[operation.column]
        return typeof value === 'string' && value !== value.trim()
      }).length
      return {
        passed: violations === 0,
        detail:
          violations === 0
            ? `No value in "${operation.column}" has leading or trailing whitespace.`
            : `${violations} value(s) in "${operation.column}" still have leading or trailing whitespace.`,
      }
    }
    case 'normalize_date': {
      if (!schema.some((column) => column.name === operation.column)) {
        return { passed: false, detail: `Column "${operation.column}" is missing from the candidate.` }
      }
      let violations = 0
      for (const row of rows) {
        const value = row[operation.column]
        if (typeof value !== 'string') continue
        const parsed = parseDateValue(value)
        if (parsed !== null && parsed !== value) violations += 1
      }
      return {
        passed: violations === 0,
        detail:
          violations === 0
            ? `All parseable dates in "${operation.column}" are canonical YYYY-MM-DD values.`
            : `${violations} date value(s) in "${operation.column}" are not normalized.`,
      }
    }
    case 'remove_exact_duplicates': {
      const headers = schema.map((column) => column.name)
      const uniqueCount = new Set(rows.map((row) => rowKey(row, headers))).size
      const duplicates = rows.length - uniqueCount
      return {
        passed: duplicates === 0,
        detail:
          duplicates === 0
            ? 'The candidate contains no exact duplicate rows.'
            : `${duplicates} exact duplicate row(s) remain in the candidate.`,
      }
    }
  }
}

export interface RepairCandidate {
  rows: DataRow[]
  schema: ColumnSchema[]
  preview: RepairPreview
}

/** Applies operations and derives the candidate schema from the resulting rows. */
export function buildRepairCandidate(
  rows: DataRow[],
  schema: ColumnSchema[],
  operations: RepairOperation[],
): RepairCandidate {
  const repairedRows = applyRepairOperations(rows, schema, operations)
  return {
    rows: repairedRows,
    schema: inferColumnSchema(
      schema.map((column) => column.name),
      repairedRows,
    ),
    preview: buildRepairPreview(rows, schema, operations),
  }
}
