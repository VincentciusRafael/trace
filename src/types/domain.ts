export type Severity = 'error' | 'warning' | 'info'

export type SnapshotKind = 'upload' | 'publish' | 'rollback'

export type RuleType =
  | 'required_columns'
  | 'column_type'
  | 'not_null'
  | 'duplicate_rows'
  | 'unique_key'
  | 'schema_change'

export type ScanStatus = 'queued' | 'running' | 'passed' | 'failed' | 'error'

export type RepairProposalStatus =
  | 'proposed'
  | 'verified'
  | 'approved'
  | 'published'
  | 'rejected'
  | 'stale'

export type AuditAction =
  | 'dataset.created'
  | 'dataset.archived'
  | 'snapshot.uploaded'
  | 'scan.started'
  | 'scan.completed'
  | 'repair.proposed'
  | 'repair.verified'
  | 'repair.verification_failed'
  | 'repair.approved'
  | 'repair.rejected'
  | 'repair.stale'
  | 'snapshot.published'
  | 'snapshot.rolled_back'
  | 'rule.created'
  | 'rule.updated'

/** A single parsed cell. Missing values are represented as null, never as ''. */
export type CellValue = string | number | boolean | null

export type DataRow = Record<string, CellValue>

export type ColumnDataType = 'string' | 'number' | 'date' | 'boolean'

export interface ColumnSchema {
  name: string
  dataType: ColumnDataType
  nullable: boolean
}

export interface Dataset {
  id: string
  name: string
  description: string
  source: string
  createdAt: string
  /** Soft-delete marker. Archived datasets are hidden from the workspace but keep their immutable history. */
  archivedAt: string | null
}

export interface Snapshot {
  id: string
  datasetId: string
  parentSnapshotId: string | null
  /** Set only for rollback snapshots: the historical snapshot being restored. */
  restoredFromSnapshotId: string | null
  version: number
  kind: SnapshotKind
  /** SHA-256 of the raw CSV bytes, hex encoded. */
  contentHash: string
  storagePath: string
  rowCount: number
  columnSchema: ColumnSchema[]
  createdAt: string
}

export interface ValidationRule {
  id: string
  datasetId: string
  ruleType: RuleType
  columnName: string | null
  config: Record<string, unknown>
  severity: Severity
  enabled: boolean
  createdAt: string
}

export interface ScanSummary {
  bySeverity: Record<Severity, number>
}

export interface ScanRun {
  id: string
  datasetId: string
  /** Null for verification scans of a repair candidate (which is not a snapshot yet). */
  snapshotId: string | null
  /** SHA-256 of the candidate CSV bytes for candidate verification scans. */
  candidateHash: string | null
  rulesetVersion: number
  status: ScanStatus
  startedAt: string
  completedAt: string | null
  rowCount: number
  rulesEvaluated: number
  rulesPassed: number
  rulesFailed: number
  summary: ScanSummary
}

export interface FindingEvidenceRow {
  rowNumber: number
  values: Record<string, CellValue>
}

export interface FindingEvidence {
  column?: string
  expected?: string
  actual?: string
  sampleRows: FindingEvidenceRow[]
  totalAffected: number
}

export interface ColumnProfile {
  name: string
  dataType: ColumnDataType
  nullable: boolean
  presentCount: number
  missingCount: number
  missingRate: number
  uniqueCount: number
  numeric: NumericColumnStats | null
}

export interface NumericColumnStats {
  count: number
  min: number
  max: number
  sum: number
  mean: number
  median: number
}

export interface SchemaConsistency {
  consistent: boolean
  issues: string[]
}

export interface DatasetProfile {
  rowCount: number
  columnCount: number
  totalCells: number
  missingCells: number
  completenessRate: number
  completeRows: number
  incompleteRows: number
  uniqueRowCount: number
  duplicateRowCount: number
  duplicateGroupCount: number
  columns: ColumnProfile[]
  schemaConsistency: SchemaConsistency
}

export interface Finding {
  id: string
  scanRunId: string
  /** Null for structural findings that are not produced by a configured rule. */
  ruleId: string | null
  title: string
  explanation: string
  severity: Severity
  affectedRowCount: number
  evidence: FindingEvidence
  createdAt: string
}

export type RepairOperation =
  | { type: 'trim_whitespace'; column: string }
  | { type: 'normalize_date'; column: string }
  | { type: 'remove_exact_duplicates' }

export interface RepairProposal {
  id: string
  datasetId: string
  baseSnapshotId: string
  operations: RepairOperation[]
  /** SHA-256 of the repaired candidate, so verification and publish refer to the same bytes. */
  candidateHash: string | null
  status: RepairProposalStatus
  verificationScanRunId: string | null
  publishedSnapshotId: string | null
  createdAt: string
  decidedAt: string | null
}

export interface RepairCellChange {
  rowNumber: number
  column: string
  original: CellValue
  proposed: CellValue
}

export interface RepairPreview {
  operations: RepairOperation[]
  cellChanges: RepairCellChange[]
  removedRowNumbers: number[]
  rowCountBefore: number
  rowCountAfter: number
  rowCountDelta: number
}

export interface VerificationCheck {
  id: string
  label: string
  passed: boolean
  detail: string
}

export interface VerificationOutcome {
  verified: boolean
  checks: VerificationCheck[]
  candidateHash: string
  candidateRowCount: number
  candidateSchema: ColumnSchema[]
}

export interface AuditLogEntry {
  id: string
  datasetId: string
  action: AuditAction
  entityType: string
  entityId: string | null
  metadata: Record<string, unknown>
  createdAt: string
}
