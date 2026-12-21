import type {
  CellValue,
  ColumnDataType,
  ColumnSchema,
  DataRow,
  FindingEvidence,
  FindingEvidenceRow,
  RuleType,
  Severity,
  ValidationRule,
} from '@/types/domain'
import {
  canonicalCellKey,
  inferColumnType,
  isMissingValue,
  matchesDataType,
  rowKey,
  schemaTypeMap,
} from './values'

export interface FindingDraft {
  ruleId: string | null
  ruleType: RuleType
  title: string
  explanation: string
  severity: Severity
  affectedRowCount: number
  evidence: FindingEvidence
}

export interface ValidationResult {
  rulesEvaluated: number
  rulesPassed: number
  rulesFailed: number
  findings: FindingDraft[]
  bySeverity: Record<Severity, number>
}

export interface EvaluateRulesInput {
  rules: ValidationRule[]
  rows: DataRow[]
  schema: ColumnSchema[]
  /** Schema of the preceding snapshot, used by schema_change. Null/undefined means initial version. */
  previousSchema?: ColumnSchema[] | null
}

const VALID_DATA_TYPES: ColumnDataType[] = ['string', 'number', 'boolean', 'date']
const MAX_SAMPLE_ROWS = 5

function readStringArray(config: Record<string, unknown>, key: string): string[] | null {
  const raw = config[key]
  if (!Array.isArray(raw)) return null
  if (!raw.every((item): item is string => typeof item === 'string' && item.trim() !== '')) return null
  const trimmed = raw.map((item) => item.trim())
  return [...new Set(trimmed)]
}

function sampleRow(rowNumber: number, row: DataRow): FindingEvidenceRow {
  return { rowNumber, values: { ...row } }
}

function sampleRows(rows: DataRow[], indices: number[], limit = MAX_SAMPLE_ROWS): FindingEvidenceRow[] {
  return indices.slice(0, limit).map((index) => sampleRow(index + 1, rows[index] ?? {}))
}

function schemaLabel(schema: ColumnSchema[] | null | undefined): string {
  if (!schema || schema.length === 0) return '(no columns)'
  return schema.map((column) => `${column.name}:${column.dataType}`).join(', ')
}

function misconfiguredFinding(rule: ValidationRule, message: string): FindingDraft {
  return {
    ruleId: rule.id,
    ruleType: rule.ruleType,
    title: `Invalid ${rule.ruleType} rule`,
    explanation: message,
    severity: rule.severity,
    affectedRowCount: 0,
    evidence: {
      expected: 'a valid rule configuration',
      actual: message,
      sampleRows: [],
      totalAffected: 0,
    },
  }
}

function evaluateRequiredColumns(
  rule: ValidationRule,
  schema: ColumnSchema[],
): FindingDraft[] {
  const columns = readStringArray(rule.config, 'columns')
  if (!columns || columns.length === 0) {
    return [misconfiguredFinding(rule, 'Configure "columns" with at least one required column name.')]
  }
  const actualNames = new Set(schema.map((column) => column.name))
  const missing = columns.filter((column) => !actualNames.has(column))
  if (missing.length === 0) return []

  const title =
    missing.length === 1
      ? `Missing required column "${missing[0]}"`
      : `Missing required columns: ${missing.join(', ')}`
  return [
    {
      ruleId: rule.id,
      ruleType: rule.ruleType,
      title,
      explanation: `The dataset is missing ${missing.length} required column(s): ${missing.join(', ')}.`,
      severity: rule.severity,
      affectedRowCount: 0,
      evidence: {
        column: missing.length === 1 ? missing[0] : undefined,
        expected: columns.join(', '),
        actual: schema.length === 0 ? '(no columns)' : schema.map((column) => column.name).join(', '),
        sampleRows: [],
        totalAffected: 0,
      },
    },
  ]
}

function evaluateColumnType(
  rule: ValidationRule,
  rows: DataRow[],
  schema: ColumnSchema[],
): FindingDraft[] {
  if (!rule.columnName) {
    return [misconfiguredFinding(rule, 'column_type rules require a target column.')]
  }
  const expectedType = rule.config.expectedType
  if (typeof expectedType !== 'string' || !VALID_DATA_TYPES.includes(expectedType as ColumnDataType)) {
    return [
      misconfiguredFinding(
        rule,
        `Configure "expectedType" as one of: ${VALID_DATA_TYPES.join(', ')}.`,
      ),
    ]
  }
  const dataType = expectedType as ColumnDataType
  const columnSchema = schema.find((column) => column.name === rule.columnName)
  if (!columnSchema) {
    return [
      {
        ruleId: rule.id,
        ruleType: rule.ruleType,
        title: `Column "${rule.columnName}" does not exist`,
        explanation: `Cannot check the type of "${rule.columnName}" because the column is missing from the dataset.`,
        severity: rule.severity,
        affectedRowCount: 0,
        evidence: {
          column: rule.columnName,
          expected: dataType,
          actual: 'missing column',
          sampleRows: [],
          totalAffected: 0,
        },
      },
    ]
  }

  const invalidIndices: number[] = []
  let presentCount = 0
  const values: CellValue[] = []
  rows.forEach((row, index) => {
    const value = row[rule.columnName as string] ?? null
    values.push(value)
    if (isMissingValue(value)) return
    presentCount += 1
    if (!matchesDataType(value, dataType)) invalidIndices.push(index)
  })
  if (invalidIndices.length === 0) return []

  const actualType = inferColumnType(values)
  return [
    {
      ruleId: rule.id,
      ruleType: rule.ruleType,
      title: `Column "${rule.columnName}" contains invalid ${dataType} values`,
      explanation: `${invalidIndices.length} of ${presentCount} non-missing value(s) in "${rule.columnName}" are not valid ${dataType} values.`,
      severity: rule.severity,
      affectedRowCount: invalidIndices.length,
      evidence: {
        column: rule.columnName,
        expected: dataType,
        actual: actualType,
        sampleRows: sampleRows(rows, invalidIndices),
        totalAffected: invalidIndices.length,
      },
    },
  ]
}

function evaluateNotNull(rule: ValidationRule, rows: DataRow[], schema: ColumnSchema[]): FindingDraft[] {
  const columns = rule.columnName ? [rule.columnName] : (readStringArray(rule.config, 'columns') ?? [])
  if (columns.length === 0) {
    return [misconfiguredFinding(rule, 'Configure a target column for not_null.')]
  }
  const actualNames = new Set(schema.map((column) => column.name))
  const findings: FindingDraft[] = []
  for (const column of columns) {
    if (!actualNames.has(column)) {
      findings.push({
        ruleId: rule.id,
        ruleType: rule.ruleType,
        title: `Column "${column}" does not exist`,
        explanation: `Cannot check for null values in "${column}" because the column is missing from the dataset.`,
        severity: rule.severity,
        affectedRowCount: 0,
        evidence: {
          column,
          expected: 'non-null values',
          actual: 'missing column',
          sampleRows: [],
          totalAffected: 0,
        },
      })
      continue
    }
    const missingIndices: number[] = []
    rows.forEach((row, index) => {
      if (isMissingValue(row[column] ?? null)) missingIndices.push(index)
    })
    if (missingIndices.length === 0) continue
    findings.push({
      ruleId: rule.id,
      ruleType: rule.ruleType,
      title: `Missing values in column "${column}"`,
      explanation: `${missingIndices.length} row(s) have a missing value in "${column}".`,
      severity: rule.severity,
      affectedRowCount: missingIndices.length,
      evidence: {
        column,
        expected: 'non-null values',
        actual: 'null / empty value',
        sampleRows: sampleRows(rows, missingIndices),
        totalAffected: missingIndices.length,
      },
    })
  }
  return findings
}

function groupRowsByKey(rows: DataRow[], keyForRow: (row: DataRow) => string): number[][] {
  const groups = new Map<string, number[]>()
  rows.forEach((row, index) => {
    const key = keyForRow(row)
    const existing = groups.get(key)
    if (existing) existing.push(index)
    else groups.set(key, [index])
  })
  return [...groups.values()].filter((indices) => indices.length > 1)
}

function evaluateDuplicateRows(
  rule: ValidationRule,
  rows: DataRow[],
  schema: ColumnSchema[],
): FindingDraft[] {
  const configuredColumns = rule.config.columns
  let columns: string[]
  if (configuredColumns === undefined) {
    columns = schema.map((column) => column.name)
  } else {
    const parsed = readStringArray(rule.config, 'columns')
    if (!parsed || parsed.length === 0) {
      return [misconfiguredFinding(rule, 'Configure "columns" with at least one column name, or omit it to compare all columns.')]
    }
    const unknown = parsed.filter((column) => !schema.some((item) => item.name === column))
    if (unknown.length > 0) {
      return [misconfiguredFinding(rule, `Unknown column(s) in duplicate_rows rule: ${unknown.join(', ')}.`)]
    }
    columns = parsed
  }
  if (columns.length === 0) return []

  const duplicateGroups = groupRowsByKey(rows, (row) => rowKey(row, columns))
  if (duplicateGroups.length === 0) return []

  const extraRows = duplicateGroups.reduce((total, group) => total + group.length - 1, 0)
  const involvedIndices = duplicateGroups.flatMap((group) => group).sort((a, b) => a - b)
  return [
    {
      ruleId: rule.id,
      ruleType: rule.ruleType,
      title: 'Duplicate rows detected',
      explanation: `${extraRows} duplicate row(s) found across ${duplicateGroups.length} duplicate group(s).`,
      severity: rule.severity,
      affectedRowCount: extraRows,
      evidence: {
        expected: 'one row per unique record',
        actual: `${extraRows} duplicate row(s) in ${duplicateGroups.length} group(s)`,
        sampleRows: sampleRows(rows, involvedIndices),
        totalAffected: extraRows,
      },
    },
  ]
}

function evaluateUniqueKey(
  rule: ValidationRule,
  rows: DataRow[],
  schema: ColumnSchema[],
): FindingDraft[] {
  const columns = rule.columnName ? [rule.columnName] : (readStringArray(rule.config, 'columns') ?? [])
  if (columns.length === 0) {
    return [misconfiguredFinding(rule, 'unique_key rules require a target column or a list of columns.')]
  }
  const actualNames = new Set(schema.map((column) => column.name))
  const unknown = columns.filter((column) => !actualNames.has(column))
  if (unknown.length > 0) {
    return [misconfiguredFinding(rule, `Unknown column(s) in unique_key rule: ${unknown.join(', ')}.`)]
  }

  const typeByColumn = schemaTypeMap(schema)
  const eligible = rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => columns.every((column) => !isMissingValue(row[column] ?? null)))

  const keyFor = (row: DataRow): string =>
    JSON.stringify(columns.map((column) => canonicalCellKey(row[column] ?? null, typeByColumn.get(column))))

  const groups = new Map<string, number[]>()
  for (const { row, index } of eligible) {
    const key = keyFor(row)
    const existing = groups.get(key)
    if (existing) existing.push(index)
    else groups.set(key, [index])
  }
  const duplicateGroups = [...groups.values()].filter((indices) => indices.length > 1)
  if (duplicateGroups.length === 0) return []

  const duplicateOccurrences = duplicateGroups.reduce((total, group) => total + group.length - 1, 0)
  const involvedIndices = duplicateGroups.flatMap((group) => group).sort((a, b) => a - b)
  const keyLabel = columns.length === 1 ? `"${columns[0]}"` : `(${columns.join(', ')})`
  return [
    {
      ruleId: rule.id,
      ruleType: rule.ruleType,
      title: `Duplicate values in unique key ${keyLabel}`,
      explanation: `${duplicateOccurrences} duplicate occurrence(s) found in ${duplicateGroups.length} duplicated key value(s) for ${keyLabel}.`,
      severity: rule.severity,
      affectedRowCount: duplicateOccurrences,
      evidence: {
        column: columns.length === 1 ? columns[0] : undefined,
        expected: `unique values in ${keyLabel}`,
        actual: `${duplicateOccurrences} duplicate occurrence(s)`,
        sampleRows: sampleRows(rows, involvedIndices, 10),
        totalAffected: duplicateOccurrences,
      },
    },
  ]
}

function evaluateSchemaChange(
  rule: ValidationRule,
  schema: ColumnSchema[],
  previousSchema: ColumnSchema[] | null | undefined,
): FindingDraft[] {
  if (!previousSchema) return []

  const allowAdded = rule.config.allowAddedColumns === true
  const allowRemoved = rule.config.allowRemovedColumns === true
  const allowTypeChanges = rule.config.allowTypeChanges === true

  const previousByName = new Map(previousSchema.map((column) => [column.name, column]))
  const currentByName = new Map(schema.map((column) => [column.name, column]))

  const removed = previousSchema
    .filter((column) => !currentByName.has(column.name))
    .map((column) => column.name)
  const added = schema
    .filter((column) => !previousByName.has(column.name))
    .map((column) => column.name)
  const typeChanges: string[] = []
  for (const current of schema) {
    const previous = previousByName.get(current.name)
    if (previous && previous.dataType !== current.dataType) {
      typeChanges.push(`${current.name} (${previous.dataType} → ${current.dataType})`)
    }
  }

  const changes: string[] = []
  if (!allowRemoved && removed.length > 0) changes.push(`removed column(s): ${removed.join(', ')}`)
  if (!allowAdded && added.length > 0) changes.push(`added column(s): ${added.join(', ')}`)
  if (!allowTypeChanges && typeChanges.length > 0) changes.push(`type change(s): ${typeChanges.join(', ')}`)
  if (changes.length === 0) return []

  return [
    {
      ruleId: rule.id,
      ruleType: rule.ruleType,
      title: 'Schema differs from the previous snapshot',
      explanation: `Schema change detected — ${changes.join('; ')}.`,
      severity: rule.severity,
      affectedRowCount: 0,
      evidence: {
        expected: schemaLabel(previousSchema),
        actual: schemaLabel(schema),
        sampleRows: [],
        totalAffected: 0,
      },
    },
  ]
}

/**
 * Runs enabled validation rules deterministically against rows/schema.
 * Output order follows rule order and row order.
 */
export function evaluateRules({
  rules,
  rows,
  schema,
  previousSchema,
}: EvaluateRulesInput): ValidationResult {
  const findings: FindingDraft[] = []
  let rulesEvaluated = 0
  let rulesPassed = 0
  let rulesFailed = 0

  for (const rule of rules) {
    if (!rule.enabled) continue
    rulesEvaluated += 1

    let ruleFindings: FindingDraft[] = []
    switch (rule.ruleType) {
      case 'required_columns':
        ruleFindings = evaluateRequiredColumns(rule, schema)
        break
      case 'column_type':
        ruleFindings = evaluateColumnType(rule, rows, schema)
        break
      case 'not_null':
        ruleFindings = evaluateNotNull(rule, rows, schema)
        break
      case 'duplicate_rows':
        ruleFindings = evaluateDuplicateRows(rule, rows, schema)
        break
      case 'unique_key':
        ruleFindings = evaluateUniqueKey(rule, rows, schema)
        break
      case 'schema_change':
        ruleFindings = evaluateSchemaChange(rule, schema, previousSchema)
        break
    }

    if (ruleFindings.length === 0) {
      rulesPassed += 1
    } else {
      rulesFailed += 1
      findings.push(...ruleFindings)
    }
  }

  const bySeverity: Record<Severity, number> = { error: 0, warning: 0, info: 0 }
  for (const finding of findings) {
    bySeverity[finding.severity] += 1
  }

  return { rulesEvaluated, rulesPassed, rulesFailed, findings, bySeverity }
}
