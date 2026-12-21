import type {
  AuditAction,
  AuditLogEntry,
  ColumnSchema,
  Dataset,
  Finding,
  FindingEvidence,
  RepairOperation,
  RepairProposal,
  ScanRun,
  ScanStatus,
  Severity,
  Snapshot,
  SnapshotKind,
  ValidationRule,
} from '@/types/domain'
import type { RuleType } from '@/types/domain'

export interface DatasetRow {
  id: string
  name: string
  description: string
  source: string
  created_at: string
  archived_at?: string | null
}

export interface SnapshotRow {
  id: string
  dataset_id: string
  parent_snapshot_id: string | null
  restored_from_snapshot_id: string | null
  version: number
  kind: SnapshotKind
  content_hash: string
  storage_path: string
  row_count: number
  column_schema: ColumnSchema[]
  created_at: string
}

export interface ValidationRuleRow {
  id: string
  dataset_id: string
  rule_type: RuleType
  column_name: string | null
  config: Record<string, unknown>
  severity: Severity
  enabled: boolean
  created_at: string
}

export interface ScanRunRow {
  id: string
  dataset_id: string
  snapshot_id: string | null
  candidate_hash?: string | null
  ruleset_version: number
  status: ScanStatus
  started_at: string
  completed_at: string | null
  row_count: number
  rules_evaluated: number
  rules_passed: number
  rules_failed: number
  summary: { bySeverity?: Partial<Record<Severity, number>> } | null
}

export interface FindingRow {
  id: string
  scan_run_id: string
  rule_id: string | null
  title: string
  explanation: string
  severity: Severity
  affected_row_count: number
  evidence: Partial<FindingEvidence> | null
  created_at: string
}

export interface RepairProposalRow {
  id: string
  dataset_id: string
  base_snapshot_id: string
  operations: RepairOperation[]
  candidate_hash: string | null
  status: RepairProposal['status']
  verification_scan_run_id: string | null
  published_snapshot_id: string | null
  created_at: string
  decided_at: string | null
}

export interface AuditLogRow {
  id: string
  dataset_id: string
  action: string
  entity_type: string
  entity_id: string | null
  metadata: Record<string, unknown> | null
  created_at: string
}

export function mapDataset(row: DatasetRow): Dataset {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    source: row.source ?? 'csv',
    createdAt: row.created_at,
    archivedAt: row.archived_at ?? null,
  }
}

export function mapSnapshot(row: SnapshotRow): Snapshot {
  return {
    id: row.id,
    datasetId: row.dataset_id,
    parentSnapshotId: row.parent_snapshot_id,
    restoredFromSnapshotId: row.restored_from_snapshot_id,
    version: row.version,
    kind: row.kind,
    contentHash: row.content_hash,
    storagePath: row.storage_path,
    rowCount: row.row_count,
    columnSchema: Array.isArray(row.column_schema) ? row.column_schema : [],
    createdAt: row.created_at,
  }
}

export function mapValidationRule(row: ValidationRuleRow): ValidationRule {
  return {
    id: row.id,
    datasetId: row.dataset_id,
    ruleType: row.rule_type,
    columnName: row.column_name,
    config: row.config ?? {},
    severity: row.severity,
    enabled: row.enabled,
    createdAt: row.created_at,
  }
}

export function mapScanRun(row: ScanRunRow): ScanRun {
  const bySeverity = row.summary?.bySeverity ?? {}
  return {
    id: row.id,
    datasetId: row.dataset_id,
    snapshotId: row.snapshot_id,
    candidateHash: row.candidate_hash ?? null,
    rulesetVersion: row.ruleset_version,
    status: row.status,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    rowCount: row.row_count,
    rulesEvaluated: row.rules_evaluated,
    rulesPassed: row.rules_passed,
    rulesFailed: row.rules_failed,
    summary: {
      bySeverity: {
        error: bySeverity.error ?? 0,
        warning: bySeverity.warning ?? 0,
        info: bySeverity.info ?? 0,
      },
    },
  }
}

export function mapFinding(row: FindingRow): Finding {
  const evidence = row.evidence ?? {}
  return {
    id: row.id,
    scanRunId: row.scan_run_id,
    ruleId: row.rule_id,
    title: row.title,
    explanation: row.explanation ?? '',
    severity: row.severity,
    affectedRowCount: row.affected_row_count,
    evidence: {
      column: typeof evidence.column === 'string' ? evidence.column : undefined,
      expected: typeof evidence.expected === 'string' ? evidence.expected : undefined,
      actual: typeof evidence.actual === 'string' ? evidence.actual : undefined,
      sampleRows: Array.isArray(evidence.sampleRows) ? evidence.sampleRows : [],
      totalAffected:
        typeof evidence.totalAffected === 'number'
          ? evidence.totalAffected
          : row.affected_row_count,
    },
    createdAt: row.created_at,
  }
}

export function mapRepairProposal(row: RepairProposalRow): RepairProposal {
  return {
    id: row.id,
    datasetId: row.dataset_id,
    baseSnapshotId: row.base_snapshot_id,
    operations: Array.isArray(row.operations) ? row.operations : [],
    candidateHash: row.candidate_hash,
    status: row.status,
    verificationScanRunId: row.verification_scan_run_id,
    publishedSnapshotId: row.published_snapshot_id,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  }
}

export function mapAuditLog(row: AuditLogRow): AuditLogEntry {
  return {
    id: row.id,
    datasetId: row.dataset_id,
    action: row.action as AuditAction,
    entityType: row.entity_type,
    entityId: row.entity_id,
    metadata: row.metadata ?? {},
    createdAt: row.created_at,
  }
}
