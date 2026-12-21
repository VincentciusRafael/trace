import type {
  CellValue,
  DataRow,
  RepairProposalStatus,
  RuleType,
  ScanStatus,
  Severity,
  SnapshotKind,
  ValidationRule,
} from '@/types/domain'
import type { BadgeTone } from '@/components/ui/Badge'

const numberFormatter = new Intl.NumberFormat()

export function formatNumber(value: number): string {
  return numberFormatter.format(value)
}

export function formatDecimal(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '—'
  return value.toLocaleString(undefined, {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  })
}

export function formatPercent(rate: number, digits = 1): string {
  if (!Number.isFinite(rate)) return '—'
  return `${(rate * 100).toFixed(digits)}%`
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function shortHash(hash: string | null | undefined, length = 12): string {
  if (!hash) return '—'
  return hash.length > length ? `${hash.slice(0, length)}…` : hash
}

export function cellText(value: CellValue | undefined): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'string' && value.trim() === '') return '␣'
  return String(value)
}

/** Renders quoted values so leading/trailing whitespace is visible in repair diffs. */
export function repairValueText(value: CellValue | undefined): string {
  if (value === null || value === undefined) return '(missing)'
  if (typeof value === 'string') return JSON.stringify(value)
  return String(value)
}

export function schemaColumns(sampleValues: Record<string, CellValue> | undefined): string[] {
  return Object.keys(sampleValues ?? {})
}

export function formatRowValues(row: DataRow, columns: string[]): string {
  return columns
    .map((column) => `${column}=${repairValueText(row[column] ?? null)}`)
    .join(', ')
}

export function severityTone(severity: Severity): BadgeTone {
  switch (severity) {
    case 'error':
      return 'danger'
    case 'warning':
      return 'warning'
    case 'info':
      return 'info'
  }
}

export function scanStatusTone(status: ScanStatus): BadgeTone {
  switch (status) {
    case 'passed':
      return 'success'
    case 'failed':
      return 'danger'
    case 'error':
      return 'danger'
    case 'running':
    case 'queued':
      return 'info'
  }
}

export function proposalStatusTone(status: RepairProposalStatus): BadgeTone {
  switch (status) {
    case 'verified':
    case 'published':
      return 'success'
    case 'approved':
      return 'accent'
    case 'proposed':
      return 'info'
    case 'rejected':
      return 'danger'
    case 'stale':
      return 'warning'
  }
}

export function snapshotKindTone(kind: SnapshotKind): BadgeTone {
  switch (kind) {
    case 'upload':
      return 'accent'
    case 'publish':
      return 'success'
    case 'rollback':
      return 'warning'
  }
}

export function ruleTypeLabel(ruleType: RuleType): string {
  switch (ruleType) {
    case 'required_columns':
      return 'Required columns'
    case 'column_type':
      return 'Column type'
    case 'not_null':
      return 'Not null'
    case 'duplicate_rows':
      return 'Duplicate rows'
    case 'unique_key':
      return 'Unique key'
    case 'schema_change':
      return 'Schema change'
  }
}

export function summarizeRule(rule: ValidationRule): string {
  switch (rule.ruleType) {
    case 'required_columns': {
      const columns = rule.config.columns
      return Array.isArray(columns) ? `Requires: ${columns.join(', ')}` : 'No columns configured'
    }
    case 'column_type': {
      const expected = rule.config.expectedType
      return `Expects ${typeof expected === 'string' ? expected : 'unknown type'} values`
    }
    case 'not_null':
      return rule.columnName ? `Column "${rule.columnName}" must be present` : 'Target column missing'
    case 'duplicate_rows': {
      const columns = rule.config.columns
      return Array.isArray(columns) && columns.length > 0
        ? `Compare: ${columns.join(', ')}`
        : 'Compare full rows'
    }
    case 'unique_key': {
      const columns = rule.columnName
        ? [rule.columnName]
        : Array.isArray(rule.config.columns)
          ? rule.config.columns.map(String)
          : []
      return columns.length > 0 ? `Key: ${columns.join(', ')}` : 'No key configured'
    }
    case 'schema_change': {
      const allowances: string[] = []
      if (rule.config.allowAddedColumns === true) allowances.push('added columns')
      if (rule.config.allowRemovedColumns === true) allowances.push('removed columns')
      if (rule.config.allowTypeChanges === true) allowances.push('type changes')
      return allowances.length > 0 ? `Allows: ${allowances.join(', ')}` : 'Strict schema match'
    }
  }
}

export function filenameFromDataset(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'dataset'
}

export function truncate(value: string, length: number): string {
  return value.length > length ? `${value.slice(0, length)}…` : value
}
