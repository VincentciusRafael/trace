import type {
  AuditLogEntry,
  ColumnSchema,
  DataRow,
  Dataset,
  DatasetProfile,
  Finding,
  FindingEvidence,
  RepairProposal,
  RuleType,
  ScanRun,
  Severity,
  Snapshot,
  ValidationRule,
  VerificationCheck,
  VerificationOutcome,
} from '@/types/domain'
import {
  encodeCsvText,
  parseCsvBytes,
  serializeCsv,
  MAX_CSV_FILE_SIZE_BYTES,
  validateCsvFileMeta,
  type CsvFileMeta,
  type FileValidationIssue,
  type ParsedCsv,
} from '@/engine/csv'
import { sha256Hex } from '@/engine/hash'
import { profileDataset } from '@/engine/profiling'
import { buildRepairCandidate, detectRepairOpportunities, repairOperationKey } from '@/engine/repair'
import { evaluateRules, type FindingDraft, type ValidationResult } from '@/engine/validation'
import { evaluateVerification } from '@/engine/verification'
import type {
  CreateValidationRuleInput,
  RegisterUploadRuleInput,
  UpdateValidationRuleInput,
  WorkspaceRepositories,
} from './ports'

export class WorkspaceError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'WorkspaceError'
    this.code = code
  }
}

export class DuplicateDatasetError extends WorkspaceError {
  readonly existingDataset: Dataset
  readonly existingSnapshot: Snapshot

  constructor(dataset: Dataset, snapshot: Snapshot) {
    super(
      'duplicate_dataset',
      `This CSV has already been uploaded as "${dataset.name}" (snapshot v${snapshot.version}). Open that dataset instead of uploading it again.`,
    )
    this.name = 'DuplicateDatasetError'
    this.existingDataset = dataset
    this.existingSnapshot = snapshot
  }
}

export interface CsvUploadFile extends CsvFileMeta {
  arrayBuffer(): Promise<ArrayBuffer>
}

export interface PreparedCsvUpload {
  fileName: string
  fileSize: number
  mimeType: string
  contentHash: string | null
  bytes: Uint8Array | null
  parsed: ParsedCsv | null
  profile: DatasetProfile | null
  fileIssues: FileValidationIssue[]
  errors: string[]
  warnings: string[]
  canImport: boolean
}

/** Validates and parses a selected CSV file locally before any network call. */
export async function prepareCsvUpload(file: CsvUploadFile): Promise<PreparedCsvUpload> {
  const fileIssues = validateCsvFileMeta(file)
  if (fileIssues.length > 0) {
    return {
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type,
      contentHash: null,
      bytes: null,
      parsed: null,
      profile: null,
      fileIssues,
      errors: fileIssues.map((issue) => issue.message),
      warnings: [],
      canImport: false,
    }
  }

  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)

  const actualSizeIssues = validateCsvFileMeta({
    name: file.name,
    size: bytes.byteLength,
    type: file.type,
  })
  if (actualSizeIssues.length > 0 || bytes.byteLength > MAX_CSV_FILE_SIZE_BYTES) {
    return {
      fileName: file.name,
      fileSize: bytes.byteLength,
      mimeType: file.type,
      contentHash: null,
      bytes: null,
      parsed: null,
      profile: null,
      fileIssues: actualSizeIssues,
      errors: actualSizeIssues.map((issue) => issue.message),
      warnings: [],
      canImport: false,
    }
  }

  const contentHash = await sha256Hex(bytes)
  const parsed = parseCsvBytes(bytes)
  const errors = parsed.errors
  const warnings = [...parsed.warnings]
  const profile = errors.length === 0 ? profileDataset(parsed.rows, parsed.schema) : null
  return {
    fileName: file.name,
    fileSize: bytes.byteLength,
    mimeType: file.type,
    contentHash,
    bytes,
    parsed,
    profile,
    fileIssues: [],
    errors,
    warnings,
    canImport: errors.length === 0,
  }
}

export interface UploadDatasetInput {
  name: string
  description?: string
  source?: string
}

export type UploadProgressStage = 'storing' | 'registering' | 'scanning' | 'done'

export interface UploadCommitResult {
  dataset: Dataset
  snapshot: Snapshot
  rules: ValidationRule[]
  scan: ScanRun | null
  scanWarning: string | null
}

export interface DatasetWorkspace {
  dataset: Dataset
  snapshots: Snapshot[]
  latestSnapshot: Snapshot | null
  rules: ValidationRule[]
  scans: ScanRun[]
  latestScan: ScanRun | null
  proposals: RepairProposal[]
  auditLogs: AuditLogEntry[]
  profile: DatasetProfile | null
  profileError: string | null
}

export interface DatasetSummary {
  dataset: Dataset
  snapshotCount: number
  latestSnapshot: Snapshot | null
  latestScan: ScanRun | null
  errorFindings: number
  warningFindings: number
  /** History already loaded for this summary, used by dashboard charts. */
  snapshots?: Snapshot[]
  scans?: ScanRun[]
}

export interface SnapshotTable {
  headers: string[]
  rows: DataRow[]
  schema: ColumnSchema[]
}

export interface SnapshotTableResult {
  snapshot: Snapshot
  table: SnapshotTable
}

export interface ProposeRepairsResult {
  created: RepairProposal[]
  warnings: string[]
}

export interface VerifyProposalResult {
  proposal: RepairProposal
  outcome: VerificationOutcome
  scanRun: ScanRun
  findings: Finding[]
}

function sortSnapshotsDesc(snapshots: Snapshot[]): Snapshot[] {
  return [...snapshots].sort(
    (a, b) => b.version - a.version || b.createdAt.localeCompare(a.createdAt),
  )
}

function sortByDateDesc<T>(items: T[], pick: (item: T) => string | null): T[] {
  return [...items].sort((a, b) => {
    const left = pick(a) ?? ''
    const right = pick(b) ?? ''
    return right.localeCompare(left)
  })
}

function findingInputs(findings: FindingDraft[]) {
  return findings.map((finding) => ({
    ruleId: finding.ruleId,
    title: finding.title,
    explanation: finding.explanation,
    severity: finding.severity,
    affectedRowCount: finding.affectedRowCount,
    evidence: finding.evidence as FindingEvidence,
  }))
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unexpected error'
}

function validateRuleConfiguration(
  ruleType: RuleType,
  columnName: string | null,
  config: Record<string, unknown>,
): string | null {
  switch (ruleType) {
    case 'required_columns': {
      const columns = config.columns
      if (
        !Array.isArray(columns) ||
        columns.length === 0 ||
        !columns.every((item) => typeof item === 'string' && item.trim() !== '')
      ) {
        return 'required_columns needs a non-empty "columns" list.'
      }
      return null
    }
    case 'column_type': {
      if (!columnName) return 'column_type rules need a target column.'
      const expectedType = config.expectedType
      if (
        typeof expectedType !== 'string' ||
        !['string', 'number', 'boolean', 'date'].includes(expectedType)
      ) {
        return 'column_type needs "expectedType" set to string, number, boolean, or date.'
      }
      return null
    }
    case 'not_null':
    case 'unique_key': {
      const columns =
        columnName ??
        (Array.isArray(config.columns)
          ? config.columns.filter((item): item is string => typeof item === 'string')
          : [])
      if (columns.length === 0) return `${ruleType} rules need a target column.`
      return null
    }
    case 'duplicate_rows': {
      if (config.columns !== undefined) {
        const columns = config.columns
        if (
          !Array.isArray(columns) ||
          columns.length === 0 ||
          !columns.every((item) => typeof item === 'string' && item.trim() !== '')
        ) {
          return 'duplicate_rows "columns" must be a non-empty list of column names when provided.'
        }
      }
      return null
    }
    case 'schema_change':
      return null
  }
}

export function createWorkspaceService(repos: WorkspaceRepositories) {
  async function requireDataset(datasetId: string): Promise<Dataset> {
    const dataset = await repos.datasets.getById(datasetId)
    if (!dataset || dataset.archivedAt !== null) {
      throw new WorkspaceError('dataset_not_found', 'Dataset not found or has been deleted.')
    }
    return dataset
  }

  async function loadSnapshotTable(snapshot: Snapshot): Promise<SnapshotTable> {
    const bytes = await repos.blobs.get(snapshot.storagePath)
    const parsed = parseCsvBytes(bytes)
    if (parsed.errors.length > 0) {
      throw new WorkspaceError(
        'corrupt_snapshot',
        `Stored snapshot v${snapshot.version} could not be parsed: ${parsed.errors.join(' ')}`,
      )
    }
    return { headers: parsed.headers, rows: parsed.rows, schema: parsed.schema }
  }

  async function findDuplicateByHash(contentHash: string): Promise<{
    dataset: Dataset
    snapshot: Snapshot
  } | null> {
    const snapshots = await repos.snapshots.findByContentHash(contentHash)
    for (const snapshot of snapshots) {
      const dataset = await repos.datasets.getById(snapshot.datasetId)
      if (dataset && dataset.archivedAt === null) {
        return { dataset, snapshot }
      }
    }
    return null
  }

  async function evaluateSnapshotScan(
    datasetId: string,
    snapshot: Snapshot,
  ): Promise<{ scanRun: ScanRun; findings: Finding[]; result: ValidationResult }> {
    const table = await loadSnapshotTable(snapshot)
    const rules = await repos.rules.listByDataset(datasetId)
    const previous = snapshot.parentSnapshotId
      ? await repos.snapshots.getById(snapshot.parentSnapshotId)
      : null
    const schema = snapshot.columnSchema.length > 0 ? snapshot.columnSchema : table.schema
    const result = evaluateRules({
      rules,
      rows: table.rows,
      schema,
      previousSchema: previous?.columnSchema ?? null,
    })
    const recorded = await repos.scans.recordScan({
      datasetId,
      snapshotId: snapshot.id,
      candidateHash: null,
      rulesetVersion: 1,
      rowCount: snapshot.rowCount,
      rulesEvaluated: result.rulesEvaluated,
      rulesPassed: result.rulesPassed,
      rulesFailed: result.rulesFailed,
      summary: { bySeverity: result.bySeverity },
      findings: findingInputs(result.findings),
    })
    return { scanRun: recorded.scanRun, findings: recorded.findings, result }
  }

  async function findBaselineScan(
    datasetId: string,
    snapshot: Snapshot,
  ): Promise<{ scanRun: ScanRun; findings: Finding[] }> {
    const scans = sortByDateDesc(await repos.scans.listByDataset(datasetId), (scan) => scan.startedAt)
    const existing = scans.find(
      (scan) =>
        scan.snapshotId === snapshot.id &&
        scan.candidateHash === null &&
        (scan.status === 'passed' || scan.status === 'failed'),
    )
    if (existing) {
      return { scanRun: existing, findings: await repos.scans.listFindings(existing.id) }
    }
    const run = await evaluateSnapshotScan(datasetId, snapshot)
    return { scanRun: run.scanRun, findings: run.findings }
  }

  async function verifyProposalById(proposalId: string): Promise<VerifyProposalResult> {
    const proposal = await repos.proposals.getById(proposalId)
    if (!proposal) throw new WorkspaceError('proposal_not_found', 'Repair proposal not found.')
    if (proposal.status !== 'proposed') {
      throw new WorkspaceError(
        'invalid_state',
        `Only proposed repairs can be verified (current status: ${proposal.status}).`,
      )
    }
    await requireDataset(proposal.datasetId)
    const baseSnapshot = await repos.snapshots.getById(proposal.baseSnapshotId)
    if (!baseSnapshot) {
      throw new WorkspaceError('snapshot_not_found', 'The base snapshot for this proposal no longer exists.')
    }

    const table = await loadSnapshotTable(baseSnapshot)
    const candidate = buildRepairCandidate(table.rows, table.schema, proposal.operations)
    const candidateBytes = encodeCsvText(serializeCsv(table.headers, candidate.rows))
    const candidateHash = await sha256Hex(candidateBytes)
    if (proposal.candidateHash !== null && proposal.candidateHash !== candidateHash) {
      throw new WorkspaceError(
        'candidate_mismatch',
        'The recomputed candidate bytes do not match the hash recorded for this proposal.',
      )
    }

    const baseline = await findBaselineScan(proposal.datasetId, baseSnapshot)
    const rules = await repos.rules.listByDataset(proposal.datasetId)
    const candidateEvaluation = evaluateRules({
      rules,
      rows: candidate.rows,
      schema: candidate.schema,
      previousSchema: baseSnapshot.columnSchema.length > 0 ? baseSnapshot.columnSchema : table.schema,
    })

    const recordedScan = await repos.scans.recordScan({
      datasetId: proposal.datasetId,
      snapshotId: null,
      candidateHash,
      rulesetVersion: 1,
      rowCount: candidate.rows.length,
      rulesEvaluated: candidateEvaluation.rulesEvaluated,
      rulesPassed: candidateEvaluation.rulesPassed,
      rulesFailed: candidateEvaluation.rulesFailed,
      summary: { bySeverity: candidateEvaluation.bySeverity },
      findings: findingInputs(candidateEvaluation.findings),
    })

    const outcome = evaluateVerification({
      baseHash: baseSnapshot.contentHash,
      candidateHash,
      operations: proposal.operations,
      candidateRows: candidate.rows,
      candidateSchema: candidate.schema,
      baselineFindings: baseline.findings,
      candidateFindings: candidateEvaluation.findings,
    })

    const updatedProposal = await repos.proposals.recordVerification({
      proposalId: proposal.id,
      candidateHash,
      verificationScanRunId: recordedScan.scanRun.id,
      verified: outcome.verified,
      checks: outcome.checks,
    })

    return {
      proposal: updatedProposal,
      outcome,
      scanRun: recordedScan.scanRun,
      findings: recordedScan.findings,
    }
  }

  return {
    findDuplicateByHash,

    async listDatasetSummaries(): Promise<DatasetSummary[]> {
      const datasets = await repos.datasets.list()
      return Promise.all(
        datasets.map(async (dataset) => {
          const [snapshotsRaw, scansRaw] = await Promise.all([
            repos.snapshots.listByDataset(dataset.id),
            repos.scans.listByDataset(dataset.id),
          ])
          const snapshots = sortSnapshotsDesc(snapshotsRaw)
          const latestSnapshot = snapshots[0] ?? null
          const scans = sortByDateDesc(scansRaw, (scan) => scan.startedAt)
          const latestScan = latestSnapshot
            ? (scans.find(
                (scan) => scan.snapshotId === latestSnapshot.id && scan.candidateHash === null,
              ) ?? null)
            : null
          return {
            dataset,
            snapshotCount: snapshots.length,
            latestSnapshot,
            latestScan,
            errorFindings: latestScan?.summary.bySeverity.error ?? 0,
            warningFindings: latestScan?.summary.bySeverity.warning ?? 0,
            snapshots,
            scans,
          }
        }),
      )
    },

    async commitCsvUpload(
      prepared: PreparedCsvUpload,
      input: UploadDatasetInput,
      onProgress?: (stage: UploadProgressStage) => void,
    ): Promise<UploadCommitResult> {
      if (
        !prepared.canImport ||
        prepared.errors.length > 0 ||
        prepared.bytes === null ||
        prepared.contentHash === null ||
        prepared.parsed === null
      ) {
        throw new WorkspaceError(
          'invalid_csv',
          prepared.errors.join(' ') || 'The selected file is not ready to import.',
        )
      }
      const name = input.name.trim()
      if (name.length === 0) {
        throw new WorkspaceError('invalid_name', 'Dataset name is required.')
      }
      if (name.length > 120) {
        throw new WorkspaceError('invalid_name', 'Dataset name must be 120 characters or fewer.')
      }
      const description = (input.description ?? '').trim()
      const source = (input.source ?? '').trim() || 'csv'

      onProgress?.('storing')
      const duplicate = await findDuplicateByHash(prepared.contentHash)
      if (duplicate) {
        throw new DuplicateDatasetError(duplicate.dataset, duplicate.snapshot)
      }

      const storagePath = `blobs/${prepared.contentHash}.csv`
      await repos.blobs.put(prepared.bytes, prepared.contentHash)
      onProgress?.('registering')

      const headers = prepared.parsed.schema.map((column) => column.name)
      const defaultRules: RegisterUploadRuleInput[] = [
        {
          ruleType: 'required_columns',
          columnName: null,
          config: { columns: headers },
          severity: 'error',
        },
        {
          ruleType: 'duplicate_rows',
          columnName: null,
          config: {},
          severity: 'error',
        },
        {
          ruleType: 'schema_change',
          columnName: null,
          config: {},
          severity: 'warning',
        },
      ]

      let registered
      try {
        registered = await repos.datasets.registerUpload({
          name,
          description,
          source,
          contentHash: prepared.contentHash,
          storagePath,
          rowCount: prepared.parsed.rows.length,
          columnSchema: prepared.parsed.schema,
          rules: defaultRules,
        })
      } catch (error) {
        await repos.blobs.removeIfUnreferenced(storagePath).catch(() => undefined)
        if (error instanceof Error && /duplicate_content/i.test(error.message)) {
          const duplicateAfterRace = await findDuplicateByHash(prepared.contentHash)
          if (duplicateAfterRace) {
            throw new DuplicateDatasetError(duplicateAfterRace.dataset, duplicateAfterRace.snapshot)
          }
        }
        throw error
      }

      let scan: ScanRun | null = null
      let scanWarning: string | null = null
      onProgress?.('scanning')
      try {
        const initialScan = await evaluateSnapshotScan(registered.dataset.id, registered.snapshot)
        scan = initialScan.scanRun
      } catch (error) {
        scanWarning = `Dataset uploaded, but the initial validation scan could not be recorded: ${errorMessage(error)}`
      }
      onProgress?.('done')

      return {
        dataset: registered.dataset,
        snapshot: registered.snapshot,
        rules: registered.rules,
        scan,
        scanWarning,
      }
    },

    async loadWorkspace(datasetId: string): Promise<DatasetWorkspace | null> {
      const dataset = await repos.datasets.getById(datasetId)
      if (!dataset || dataset.archivedAt !== null) return null

      const [snapshotsRaw, rules, scansRaw, proposalsRaw, auditLogsRaw] = await Promise.all([
        repos.snapshots.listByDataset(datasetId),
        repos.rules.listByDataset(datasetId),
        repos.scans.listByDataset(datasetId),
        repos.proposals.listByDataset(datasetId),
        repos.audit.listByDataset(datasetId),
      ])
      const snapshots = sortSnapshotsDesc(snapshotsRaw)
      const latestSnapshot = snapshots[0] ?? null
      const scans = sortByDateDesc(scansRaw, (scan) => scan.startedAt)
      const latestScan = latestSnapshot
        ? (scans.find(
            (scan) => scan.snapshotId === latestSnapshot.id && scan.candidateHash === null,
          ) ?? null)
        : null
      const proposals = sortByDateDesc(proposalsRaw, (proposal) => proposal.createdAt)
      const auditLogs = sortByDateDesc(auditLogsRaw, (entry) => entry.createdAt)

      let profile: DatasetProfile | null = null
      let profileError: string | null = null
      if (latestSnapshot) {
        try {
          const table = await loadSnapshotTable(latestSnapshot)
          const schema =
            latestSnapshot.columnSchema.length > 0 ? latestSnapshot.columnSchema : table.schema
          profile = profileDataset(table.rows, schema)
        } catch (error) {
          profileError = errorMessage(error)
        }
      }

      return {
        dataset,
        snapshots,
        latestSnapshot,
        rules,
        scans,
        latestScan,
        proposals,
        auditLogs,
        profile,
        profileError,
      }
    },

    async archiveDataset(datasetId: string): Promise<Dataset> {
      await requireDataset(datasetId)
      return repos.datasets.archive(datasetId)
    },

    async runScan(datasetId: string): Promise<{ scanRun: ScanRun; findings: Finding[] }> {
      await requireDataset(datasetId)
      const snapshots = sortSnapshotsDesc(await repos.snapshots.listByDataset(datasetId))
      const latest = snapshots[0]
      if (!latest) {
        throw new WorkspaceError('no_snapshot', 'This dataset has no snapshot to validate.')
      }
      const run = await evaluateSnapshotScan(datasetId, latest)
      return { scanRun: run.scanRun, findings: run.findings }
    },

    async getFindings(scanRunId: string): Promise<Finding[]> {
      return repos.scans.listFindings(scanRunId)
    },

    async getSnapshotTable(snapshotId: string): Promise<SnapshotTableResult> {
      const snapshot = await repos.snapshots.getById(snapshotId)
      if (!snapshot) throw new WorkspaceError('snapshot_not_found', 'Snapshot not found.')
      return { snapshot, table: await loadSnapshotTable(snapshot) }
    },

    async getSnapshotCsv(
      snapshotId: string,
    ): Promise<{ snapshot: Snapshot; bytes: Uint8Array }> {
      const snapshot = await repos.snapshots.getById(snapshotId)
      if (!snapshot) throw new WorkspaceError('snapshot_not_found', 'Snapshot not found.')
      const bytes = await repos.blobs.get(snapshot.storagePath)
      return { snapshot, bytes }
    },

    async createRule(input: CreateValidationRuleInput): Promise<ValidationRule> {
      await requireDataset(input.datasetId)
      const columnName = input.columnName?.trim() ? input.columnName.trim() : null
      const configError = validateRuleConfiguration(input.ruleType, columnName, input.config)
      if (configError) throw new WorkspaceError('invalid_rule', configError)

      const existingRules = await repos.rules.listByDataset(input.datasetId)
      if (
        existingRules.some(
          (rule) =>
            rule.ruleType === input.ruleType && (rule.columnName ?? null) === columnName,
        )
      ) {
        throw new WorkspaceError(
          'duplicate_rule',
          `A ${input.ruleType} rule already exists${columnName ? ` for column "${columnName}"` : ''}.`,
        )
      }

      if (columnName) {
        const snapshots = sortSnapshotsDesc(await repos.snapshots.listByDataset(input.datasetId))
        const latest = snapshots[0]
        if (latest && latest.columnSchema.length > 0) {
          const columns = new Set(latest.columnSchema.map((column) => column.name))
          if (!columns.has(columnName)) {
            throw new WorkspaceError(
              'invalid_rule',
              `Column "${columnName}" does not exist in the latest snapshot.`,
            )
          }
        }
      }

      return repos.rules.create({
        datasetId: input.datasetId,
        ruleType: input.ruleType,
        columnName,
        config: input.config,
        severity: input.severity,
        enabled: input.enabled ?? true,
      })
    },

    async updateRule(
      datasetId: string,
      ruleId: string,
      patch: UpdateValidationRuleInput,
    ): Promise<ValidationRule> {
      await requireDataset(datasetId)
      const rules = await repos.rules.listByDataset(datasetId)
      const existing = rules.find((rule) => rule.id === ruleId)
      if (!existing) throw new WorkspaceError('rule_not_found', 'Validation rule not found.')
      if (patch.config) {
        const configError = validateRuleConfiguration(
          existing.ruleType,
          existing.columnName,
          patch.config,
        )
        if (configError) throw new WorkspaceError('invalid_rule', configError)
      }
      return repos.rules.update(ruleId, patch)
    },

    async generateRepairProposals(datasetId: string): Promise<ProposeRepairsResult> {
      await requireDataset(datasetId)
      const snapshots = sortSnapshotsDesc(await repos.snapshots.listByDataset(datasetId))
      const latest = snapshots[0]
      if (!latest) {
        throw new WorkspaceError('no_snapshot', 'This dataset has no snapshot to repair.')
      }
      const table = await loadSnapshotTable(latest)
      const opportunities = detectRepairOpportunities(table.rows, table.schema)
      if (opportunities.length === 0) return { created: [], warnings: [] }

      const existing = await repos.proposals.listByDataset(datasetId)
      const existingKeys = new Set(
        existing
          .filter((proposal) => proposal.baseSnapshotId === latest.id)
          .flatMap((proposal) => proposal.operations.map(repairOperationKey)),
      )
      const pending = opportunities.filter(
        (operation) => !existingKeys.has(repairOperationKey(operation)),
      )

      const created: RepairProposal[] = []
      const warnings: string[] = []
      for (const operation of pending) {
        const candidate = buildRepairCandidate(table.rows, table.schema, [operation])
        const candidateHash = await sha256Hex(
          encodeCsvText(serializeCsv(table.headers, candidate.rows)),
        )
        const proposal = await repos.proposals.create({
          datasetId,
          baseSnapshotId: latest.id,
          operations: [operation],
          candidateHash,
        })
        created.push(proposal)
        try {
          await verifyProposalById(proposal.id)
        } catch (error) {
          warnings.push(
            `Proposal created, but verification could not complete: ${errorMessage(error)}`,
          )
        }
      }
      return { created, warnings }
    },

    async verifyProposal(proposalId: string): Promise<VerifyProposalResult> {
      return verifyProposalById(proposalId)
    },

    async approveProposal(proposalId: string): Promise<RepairProposal> {
      const proposal = await repos.proposals.getById(proposalId)
      if (!proposal) throw new WorkspaceError('proposal_not_found', 'Repair proposal not found.')
      if (proposal.status !== 'verified' || !proposal.verificationScanRunId) {
        throw new WorkspaceError(
          'invalid_state',
          'Only proposals that passed verification can be approved.',
        )
      }
      await requireDataset(proposal.datasetId)
      return repos.proposals.decide({ proposalId, decision: 'approved' })
    },

    async rejectProposal(proposalId: string): Promise<RepairProposal> {
      const proposal = await repos.proposals.getById(proposalId)
      if (!proposal) throw new WorkspaceError('proposal_not_found', 'Repair proposal not found.')
      if (proposal.status === 'published') {
        throw new WorkspaceError('invalid_state', 'Published proposals cannot be rejected.')
      }
      if (proposal.status === 'rejected' || proposal.status === 'stale') {
        throw new WorkspaceError('invalid_state', `This proposal is already ${proposal.status}.`)
      }
      await requireDataset(proposal.datasetId)
      return repos.proposals.decide({ proposalId, decision: 'rejected' })
    },

    async publishProposal(proposalId: string) {
      const proposal = await repos.proposals.getById(proposalId)
      if (!proposal) throw new WorkspaceError('proposal_not_found', 'Repair proposal not found.')
      if (proposal.status !== 'approved') {
        throw new WorkspaceError('invalid_state', 'Only approved proposals can be published.')
      }
      await requireDataset(proposal.datasetId)
      const snapshots = sortSnapshotsDesc(await repos.snapshots.listByDataset(proposal.datasetId))
      const head = snapshots[0]
      if (!head || head.id !== proposal.baseSnapshotId) {
        return {
          status: 'stale' as const,
          proposal: await repos.proposals.markStale(proposal.id),
        }
      }
      const baseSnapshot = await repos.snapshots.getById(proposal.baseSnapshotId)
      if (!baseSnapshot) {
        throw new WorkspaceError('snapshot_not_found', 'The base snapshot no longer exists.')
      }
      const table = await loadSnapshotTable(baseSnapshot)
      const candidate = buildRepairCandidate(table.rows, table.schema, proposal.operations)
      const candidateBytes = encodeCsvText(serializeCsv(table.headers, candidate.rows))
      const candidateHash = await sha256Hex(candidateBytes)
      if (proposal.candidateHash === null || proposal.candidateHash !== candidateHash) {
        throw new WorkspaceError(
          'candidate_mismatch',
          'The repaired candidate no longer matches the verified candidate hash.',
        )
      }

      const storagePath = `blobs/${candidateHash}.csv`
      await repos.blobs.put(candidateBytes, candidateHash)
      try {
        const result = await repos.proposals.publish({
          proposalId: proposal.id,
          candidateHash,
          rowCount: candidate.rows.length,
          columnSchema: candidate.schema,
        })
        if (result.status === 'stale') {
          await repos.blobs.removeIfUnreferenced(storagePath).catch(() => undefined)
        }
        return result
      } catch (error) {
        await repos.blobs.removeIfUnreferenced(storagePath).catch(() => undefined)
        throw error
      }
    },

    async rollbackDataset(datasetId: string, targetSnapshotId: string): Promise<Snapshot> {
      await requireDataset(datasetId)
      const snapshots = await repos.snapshots.listByDataset(datasetId)
      const target = snapshots.find((snapshot) => snapshot.id === targetSnapshotId)
      if (!target) {
        throw new WorkspaceError('snapshot_not_found', 'The selected snapshot does not belong to this dataset.')
      }
      return repos.snapshots.rollback({ datasetId, targetSnapshotId })
    },
  }
}

export type WorkspaceService = ReturnType<typeof createWorkspaceService>

export function summarizeChecks(checks: VerificationCheck[]): string {
  const passed = checks.filter((check) => check.passed).length
  return `${passed}/${checks.length} verification checks passed`
}

export function formatSeverityLabel(severity: Severity): string {
  return severity.charAt(0).toUpperCase() + severity.slice(1)
}
