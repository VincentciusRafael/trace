import type {
  AuditLogEntry,
  ColumnSchema,
  Dataset,
  Finding,
  FindingEvidence,
  RepairOperation,
  RepairProposal,
  RuleType,
  ScanRun,
  ScanSummary,
  Severity,
  Snapshot,
  ValidationRule,
  VerificationCheck,
} from '@/types/domain'

export interface CreateDatasetInput {
  name: string
  description: string
  source: string
}

export interface AppendSnapshotInput {
  datasetId: string
  parentSnapshotId: string | null
  restoredFromSnapshotId: string | null
  kind: Snapshot['kind']
  contentHash: string
  storagePath: string
  rowCount: number
  columnSchema: Snapshot['columnSchema']
}

export interface AppendAuditEntryInput {
  datasetId: string
  action: AuditLogEntry['action']
  entityType: string
  entityId: string | null
  metadata?: Record<string, unknown>
}

export interface RegisterUploadRuleInput {
  ruleType: RuleType
  columnName: string | null
  config: Record<string, unknown>
  severity: Severity
}

export interface RegisterUploadInput {
  name: string
  description: string
  source: string
  contentHash: string
  storagePath: string
  rowCount: number
  columnSchema: ColumnSchema[]
  rules: RegisterUploadRuleInput[]
}

export interface RegisterUploadResult {
  dataset: Dataset
  snapshot: Snapshot
  rules: ValidationRule[]
}

export interface DatasetRepository {
  list(options?: { includeArchived?: boolean }): Promise<Dataset[]>
  getById(id: string): Promise<Dataset | null>
  create(input: CreateDatasetInput): Promise<Dataset>
  /** Atomically creates the dataset, its initial snapshot, default rules, and audit entries. */
  registerUpload(input: RegisterUploadInput): Promise<RegisterUploadResult>
  /** Soft-deletes a dataset (retains immutable history) and writes an audit log entry. */
  archive(id: string): Promise<Dataset>
}

export interface RollbackSnapshotInput {
  datasetId: string
  targetSnapshotId: string
}

export interface SnapshotRepository {
  listByDataset(datasetId: string): Promise<Snapshot[]>
  getById(id: string): Promise<Snapshot | null>
  getLatest(datasetId: string): Promise<Snapshot | null>
  findByContentHash(contentHash: string): Promise<Snapshot[]>
  /** Assigns the next per-dataset version inside the adapter. */
  append(input: AppendSnapshotInput): Promise<Snapshot>
  /** Atomically appends a rollback snapshot and marks outdated proposals stale. */
  rollback(input: RollbackSnapshotInput): Promise<Snapshot>
}

export interface AuditRepository {
  append(input: AppendAuditEntryInput): Promise<void>
  listByDataset(datasetId: string): Promise<AuditLogEntry[]>
}

export interface CreateValidationRuleInput {
  datasetId: string
  ruleType: RuleType
  columnName: string | null
  config: Record<string, unknown>
  severity: Severity
  enabled?: boolean
}

export interface UpdateValidationRuleInput {
  enabled?: boolean
  severity?: Severity
  config?: Record<string, unknown>
}

export interface ValidationRuleRepository {
  listByDataset(datasetId: string): Promise<ValidationRule[]>
  create(input: CreateValidationRuleInput): Promise<ValidationRule>
  update(id: string, patch: UpdateValidationRuleInput): Promise<ValidationRule>
}

export interface RecordScanFindingInput {
  ruleId: string | null
  title: string
  explanation: string
  severity: Severity
  affectedRowCount: number
  evidence: FindingEvidence
}

export interface RecordScanInput {
  datasetId: string
  snapshotId: string | null
  candidateHash: string | null
  rulesetVersion: number
  rowCount: number
  rulesEvaluated: number
  rulesPassed: number
  rulesFailed: number
  summary: ScanSummary
  findings: RecordScanFindingInput[]
}

export interface RecordScanResult {
  scanRun: ScanRun
  findings: Finding[]
}

export interface ScanRunRepository {
  listByDataset(datasetId: string): Promise<ScanRun[]>
  getById(id: string): Promise<ScanRun | null>
  listFindings(scanRunId: string): Promise<Finding[]>
  /** Atomically records a completed scan run, its findings, and audit entries. */
  recordScan(input: RecordScanInput): Promise<RecordScanResult>
}

export interface CreateRepairProposalInput {
  datasetId: string
  baseSnapshotId: string
  operations: RepairOperation[]
  candidateHash: string
}

export interface RecordVerificationInput {
  proposalId: string
  candidateHash: string
  verificationScanRunId: string
  verified: boolean
  checks: VerificationCheck[]
}

export interface DecideProposalInput {
  proposalId: string
  decision: 'approved' | 'rejected'
}

export interface PublishProposalInput {
  proposalId: string
  candidateHash: string
  rowCount: number
  columnSchema: ColumnSchema[]
}

export type PublishProposalResult =
  | { status: 'published'; proposal: RepairProposal; snapshot: Snapshot }
  | { status: 'stale'; proposal: RepairProposal }

export interface RepairProposalRepository {
  listByDataset(datasetId: string): Promise<RepairProposal[]>
  getById(id: string): Promise<RepairProposal | null>
  /** Creates a proposal against the current head snapshot and writes an audit entry. */
  create(input: CreateRepairProposalInput): Promise<RepairProposal>
  recordVerification(input: RecordVerificationInput): Promise<RepairProposal>
  decide(input: DecideProposalInput): Promise<RepairProposal>
  markStale(proposalId: string): Promise<RepairProposal>
  /** Atomically publishes an approved proposal if its base snapshot is still the head. */
  publish(input: PublishProposalInput): Promise<PublishProposalResult>
}

export interface BlobStore {
  /** Stores bytes once per content hash and returns the storage path. */
  put(content: Uint8Array, contentHash: string): Promise<string>
  get(storagePath: string): Promise<Uint8Array>
  /** Best-effort cleanup: removes a stored blob only if no snapshot references it. */
  removeIfUnreferenced(storagePath: string): Promise<void>
}

export interface WorkspaceRepositories {
  datasets: DatasetRepository
  snapshots: SnapshotRepository
  rules: ValidationRuleRepository
  scans: ScanRunRepository
  proposals: RepairProposalRepository
  audit: AuditRepository
  blobs: BlobStore
}
