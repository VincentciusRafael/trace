import type {
  CellValue,
  ColumnProfile,
  ColumnSchema,
  DataRow,
  DatasetProfile,
  NumericColumnStats,
  SchemaConsistency,
} from '@/types/domain'
import {
  canonicalCellKey,
  isMissingValue,
  parseStrictNumber,
  rowKey,
} from './values'

function median(sorted: number[]): number {
  if (sorted.length === 0) return 0
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0
  const left = sorted[middle - 1] ?? 0
  const right = sorted[middle] ?? 0
  return (left + right) / 2
}

function computeNumericStats(values: CellValue[]): NumericColumnStats | null {
  const numbers: number[] = []
  for (const value of values) {
    if (isMissingValue(value)) continue
    const parsed = parseStrictNumber(value)
    if (parsed !== null) numbers.push(parsed)
  }
  if (numbers.length === 0) return null
  const sorted = [...numbers].sort((a, b) => a - b)
  const sum = numbers.reduce((total, value) => total + value, 0)
  return {
    count: numbers.length,
    min: sorted[0] ?? 0,
    max: sorted[sorted.length - 1] ?? 0,
    sum,
    mean: sum / numbers.length,
    median: median(sorted),
  }
}

export function checkSchemaConsistency(rows: DataRow[], schema: ColumnSchema[]): SchemaConsistency {
  const issues: string[] = []
  const maxIssues = 20
  const expected = schema.map((column) => column.name)
  const expectedSet = new Set(expected)

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index] ?? {}
    for (const column of expected) {
      if (!(column in row)) {
        issues.push(`Row ${index + 1} is missing expected column "${column}".`)
      }
    }
    for (const key of Object.keys(row)) {
      if (!expectedSet.has(key)) {
        issues.push(`Row ${index + 1} contains unexpected column "${key}".`)
      }
    }
    if (issues.length >= maxIssues) {
      issues.push(`Additional schema issues were truncated after ${maxIssues} entries.`)
      break
    }
  }

  return { consistent: issues.length === 0, issues }
}

/**
 * Deterministically profiles parsed rows against a column schema.
 * The same rows and schema always produce the same profile.
 */
export function profileDataset(rows: DataRow[], schema: ColumnSchema[]): DatasetProfile {
  const headers = schema.map((column) => column.name)
  const rowCount = rows.length
  const columnCount = schema.length
  const totalCells = rowCount * columnCount

  let missingCells = 0
  let completeRows = 0
  const rowKeys: string[] = []

  for (const row of rows) {
    let rowHasMissing = false
    for (const column of schema) {
      if (isMissingValue(row[column.name])) {
        missingCells += 1
        rowHasMissing = true
      }
    }
    if (!rowHasMissing) completeRows += 1
    rowKeys.push(rowKey(row, headers))
  }

  const keyCounts = new Map<string, number>()
  for (const key of rowKeys) {
    keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1)
  }
  let duplicateGroupCount = 0
  for (const count of keyCounts.values()) {
    if (count > 1) duplicateGroupCount += 1
  }
  const uniqueRowCount = keyCounts.size
  const duplicateRowCount = rowCount - uniqueRowCount

  const columns: ColumnProfile[] = schema.map((column) => {
    const values = rows.map((row) => row[column.name] ?? null)
    let missingCount = 0
    let presentCount = 0
    const uniqueKeys = new Set<string>()
    for (const value of values) {
      if (isMissingValue(value)) {
        missingCount += 1
      } else {
        presentCount += 1
        uniqueKeys.add(canonicalCellKey(value, column.dataType) ?? '')
      }
    }
    return {
      name: column.name,
      dataType: column.dataType,
      nullable: column.nullable || missingCount > 0,
      presentCount,
      missingCount,
      missingRate: rowCount === 0 ? 0 : missingCount / rowCount,
      uniqueCount: uniqueKeys.size,
      numeric: column.dataType === 'number' ? computeNumericStats(values) : null,
    }
  })

  return {
    rowCount,
    columnCount,
    totalCells,
    missingCells,
    completenessRate: totalCells === 0 ? 1 : (totalCells - missingCells) / totalCells,
    completeRows,
    incompleteRows: rowCount - completeRows,
    uniqueRowCount,
    duplicateRowCount,
    duplicateGroupCount,
    columns,
    schemaConsistency: checkSchemaConsistency(rows, schema),
  }
}
