import type {
  AuditAction,
  AuditLogEntry,
  Dataset,
  Finding,
  RepairProposal,
  ScanRun,
  Snapshot,
  ValidationRule,
} from '@/types/domain'
import type {
  AppendAuditEntryInput,
  AppendSnapshotInput,
  CreateDatasetInput,
  CreateRepairProposalInput,
  CreateValidationRuleInput,
  DecideProposalInput,
  PublishProposalInput,
  PublishProposalResult,
  RecordScanInput,
  RecordScanResult,
  RecordVerificationInput,
  RegisterUploadInput,
  RegisterUploadResult,
  RollbackSnapshotInput,
  UpdateValidationRuleInput,
  WorkspaceRepositories,
} from '@/services/ports'

function copy<T>(value: T): T {
  return structuredClone(value)
}

/**
 * In-memory implementation of the workspace ports used by workflow tests.
 * Mirrors the atomic transitions and invariants of migration 0002.
 */
export class InMemoryWorkspace {
  readonly datasetsById = new Map<string, Dataset>()
  readonly snapshotsById = new Map<string, Snapshot>()
  readonly rulesById = new Map<string, ValidationRule>()
  readonly scansById = new Map<string, ScanRun>()
  readonly findingsById = new Map<string, Finding>()
  readonly proposalsById = new Map<string, RepairProposal>()
  readonly auditEntries: AuditLogEntry[] = []
  readonly blobs = new Map<string, Uint8Array>()

  failNextRegisterUpload = false
  failNextBlobPut = false
  blobPutCount = 0

  private idCounter = 0
  private clockCounter = 0

  private nextId(prefix: string): string {
    this.idCounter += 1
    return `${prefix}-${this.idCounter}`
  }

  private now(): string {
    this.clockCounter += 1
    return new Date(Date.UTC(2026, 0, 1, 0, 0, this.clockCounter)).toISOString()
  }

  private writeAudit(
    datasetId: string,
    action: AuditAction,
    entityType: string,
    entityId: string | null,
    metadata: Record<string, unknown> = {},
  ): void {
    this.auditEntries.push({
      id: this.nextId('audit'),
      datasetId,
      action,
      entityType,
      entityId,
      metadata,
      createdAt: this.now(),
    })
  }

  private headSnapshot(datasetId: string): Snapshot | null {
    const list = [...this.snapshotsById.values()]
      .filter((snapshot) => snapshot.datasetId === datasetId)
      .sort((a, b) => b.version - a.version)
    return list[0] ?? null
  }

  private markOtherProposalsStale(datasetId: string, reason: string, newHeadId: string): void {
    for (const proposal of this.proposalsById.values()) {
      if (
        proposal.datasetId === datasetId &&
        ['proposed', 'verified', 'approved'].includes(proposal.status)
      ) {
        proposal.status = 'stale'
        proposal.decidedAt = this.now()
        this.writeAudit(datasetId, 'repair.stale', 'repair_proposal', proposal.id, {
          reason,
          snapshotId: newHeadId,
        })
      }
    }
  }

  readonly repos: WorkspaceRepositories = {
    datasets: {
      list: async (options) => {
        const items = [...this.datasetsById.values()]
          .filter((dataset) => options?.includeArchived || dataset.archivedAt === null)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        return items.map(copy)
      },
      getById: async (id) => {
        const dataset = this.datasetsById.get(id)
        return dataset ? copy(dataset) : null
      },
      create: async (input: CreateDatasetInput) => {
        const dataset: Dataset = {
          id: this.nextId('dataset'),
          name: input.name,
          description: input.description,
          source: input.source,
          createdAt: this.now(),
          archivedAt: null,
        }
        this.datasetsById.set(dataset.id, dataset)
        return copy(dataset)
      },
      registerUpload: async (input: RegisterUploadInput): Promise<RegisterUploadResult> => {
        if (this.failNextRegisterUpload) {
          this.failNextRegisterUpload = false
          throw new Error('Simulated database failure during dataset registration')
        }
        const duplicate = [...this.snapshotsById.values()].some((snapshot) => {
          const dataset = this.datasetsById.get(snapshot.datasetId)
          return dataset?.archivedAt === null && snapshot.contentHash === input.contentHash
        })
        if (duplicate) {
          throw new Error('duplicate_content')
        }
        const createdAt = this.now()
        const dataset: Dataset = {
          id: this.nextId('dataset'),
          name: input.name,
          description: input.description,
          source: input.source,
          createdAt,
          archivedAt: null,
        }
        this.datasetsById.set(dataset.id, dataset)
        const snapshot: Snapshot = {
          id: this.nextId('snapshot'),
          datasetId: dataset.id,
          parentSnapshotId: null,
          restoredFromSnapshotId: null,
          version: 1,
          kind: 'upload',
          contentHash: input.contentHash,
          storagePath: input.storagePath,
          rowCount: input.rowCount,
          columnSchema: copy(input.columnSchema),
          createdAt: this.now(),
        }
        this.snapshotsById.set(snapshot.id, snapshot)
        const rules: ValidationRule[] = []
        for (const ruleInput of input.rules) {
          const rule: ValidationRule = {
            id: this.nextId('rule'),
            datasetId: dataset.id,
            ruleType: ruleInput.ruleType,
            columnName: ruleInput.columnName,
            config: copy(ruleInput.config),
            severity: ruleInput.severity,
            enabled: true,
            createdAt: this.now(),
          }
          this.rulesById.set(rule.id, rule)
          rules.push(rule)
          this.writeAudit(dataset.id, 'rule.created', 'validation_rule', rule.id, {
            ruleType: rule.ruleType,
            columnName: rule.columnName,
            severity: rule.severity,
            source: 'default',
          })
        }
        this.writeAudit(dataset.id, 'dataset.created', 'dataset', dataset.id, {
          name: dataset.name,
          source: dataset.source,
        })
        this.writeAudit(dataset.id, 'snapshot.uploaded', 'snapshot', snapshot.id, {
          version: snapshot.version,
          contentHash: snapshot.contentHash,
          rowCount: snapshot.rowCount,
        })
        return { dataset: copy(dataset), snapshot: copy(snapshot), rules: rules.map(copy) }
      },
      archive: async (id) => {
        const dataset = this.datasetsById.get(id)
        if (!dataset) throw new Error('Dataset not found')
        if (dataset.archivedAt === null) {
          dataset.archivedAt = this.now()
          const snapshotCount = [...this.snapshotsById.values()].filter(
            (snapshot) => snapshot.datasetId === id,
          ).length
          this.writeAudit(id, 'dataset.archived', 'dataset', id, {
            name: dataset.name,
            snapshotsRetained: snapshotCount,
          })
        }
        return copy(dataset)
      },
    },

    snapshots: {
      listByDataset: async (datasetId) =>
        [...this.snapshotsById.values()]
          .filter((snapshot) => snapshot.datasetId === datasetId)
          .sort((a, b) => b.version - a.version)
          .map(copy),
      getById: async (id) => {
        const snapshot = this.snapshotsById.get(id)
        return snapshot ? copy(snapshot) : null
      },
      getLatest: async (datasetId) => {
        const head = this.headSnapshot(datasetId)
        return head ? copy(head) : null
      },
      findByContentHash: async (contentHash) =>
        [...this.snapshotsById.values()]
          .filter((snapshot) => snapshot.contentHash === contentHash)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map(copy),
      append: async (input: AppendSnapshotInput) => {
        const head = this.headSnapshot(input.datasetId)
        const snapshot: Snapshot = {
          id: this.nextId('snapshot'),
          datasetId: input.datasetId,
          parentSnapshotId: input.parentSnapshotId,
          restoredFromSnapshotId: input.restoredFromSnapshotId,
          version: (head?.version ?? 0) + 1,
          kind: input.kind,
          contentHash: input.contentHash,
          storagePath: input.storagePath,
          rowCount: input.rowCount,
          columnSchema: copy(input.columnSchema),
          createdAt: this.now(),
        }
        this.snapshotsById.set(snapshot.id, snapshot)
        return copy(snapshot)
      },
      rollback: async ({ datasetId, targetSnapshotId }: RollbackSnapshotInput) => {
        const head = this.headSnapshot(datasetId)
        if (!head) throw new Error('Dataset has no snapshots')
        const target = this.snapshotsById.get(targetSnapshotId)
        if (!target || target.datasetId !== datasetId) {
          throw new Error('Target snapshot does not belong to dataset')
        }
        if (target.id === head.id) {
          throw new Error('Target snapshot is already the latest version')
        }
        const snapshot: Snapshot = {
          id: this.nextId('snapshot'),
          datasetId,
          parentSnapshotId: head.id,
          restoredFromSnapshotId: target.id,
          version: head.version + 1,
          kind: 'rollback',
          contentHash: target.contentHash,
          storagePath: target.storagePath,
          rowCount: target.rowCount,
          columnSchema: copy(target.columnSchema),
          createdAt: this.now(),
        }
        this.snapshotsById.set(snapshot.id, snapshot)
        this.markOtherProposalsStale(datasetId, 'dataset rolled back', snapshot.id)
        this.writeAudit(datasetId, 'snapshot.rolled_back', 'snapshot', snapshot.id, {
          version: snapshot.version,
          restoredFromSnapshotId: target.id,
          restoredFromVersion: target.version,
          contentHash: target.contentHash,
        })
        return copy(snapshot)
      },
    },

    rules: {
      listByDataset: async (datasetId) =>
        [...this.rulesById.values()]
          .filter((rule) => rule.datasetId === datasetId)
          .sort(
            (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
          )
          .map(copy),
      create: async (input: CreateValidationRuleInput) => {
        const rule: ValidationRule = {
          id: this.nextId('rule'),
          datasetId: input.datasetId,
          ruleType: input.ruleType,
          columnName: input.columnName,
          config: copy(input.config),
          severity: input.severity,
          enabled: input.enabled ?? true,
          createdAt: this.now(),
        }
        this.rulesById.set(rule.id, rule)
        this.writeAudit(input.datasetId, 'rule.created', 'validation_rule', rule.id, {
          ruleType: rule.ruleType,
          columnName: rule.columnName,
          severity: rule.severity,
          config: rule.config,
        })
        return copy(rule)
      },
      update: async (id: string, patch: UpdateValidationRuleInput) => {
        const rule = this.rulesById.get(id)
        if (!rule) throw new Error('Validation rule not found')
        if (patch.enabled !== undefined) rule.enabled = patch.enabled
        if (patch.severity !== undefined) rule.severity = patch.severity
        if (patch.config !== undefined) rule.config = copy(patch.config)
        this.writeAudit(rule.datasetId, 'rule.updated', 'validation_rule', rule.id, {
          ruleType: rule.ruleType,
          columnName: rule.columnName,
          severity: rule.severity,
          enabled: rule.enabled,
        })
        return copy(rule)
      },
    },

    scans: {
      listByDataset: async (datasetId) =>
        [...this.scansById.values()]
          .filter((scan) => scan.datasetId === datasetId)
          .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
          .map(copy),
      getById: async (id) => {
        const scan = this.scansById.get(id)
        return scan ? copy(scan) : null
      },
      listFindings: async (scanRunId) =>
        [...this.findingsById.values()]
          .filter((finding) => finding.scanRunId === scanRunId)
          .sort(
            (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
          )
          .map(copy),
      recordScan: async (input: RecordScanInput): Promise<RecordScanResult> => {
        if (!this.datasetsById.has(input.datasetId)) throw new Error('Dataset not found')
        if ((input.snapshotId === null) === (input.candidateHash === null)) {
          throw new Error('Scan must target exactly one snapshot or candidate hash')
        }
        const startedAt = this.now()
        const scan: ScanRun = {
          id: this.nextId('scan'),
          datasetId: input.datasetId,
          snapshotId: input.snapshotId,
          candidateHash: input.candidateHash,
          rulesetVersion: input.rulesetVersion,
          status: input.findings.length === 0 ? 'passed' : 'failed',
          startedAt,
          completedAt: this.now(),
          rowCount: input.rowCount,
          rulesEvaluated: input.rulesEvaluated,
          rulesPassed: input.rulesPassed,
          rulesFailed: input.rulesFailed,
          summary: copy(input.summary),
        }
        this.scansById.set(scan.id, scan)
        const findings: Finding[] = input.findings.map((findingInput) => {
          const finding: Finding = {
            id: this.nextId('finding'),
            scanRunId: scan.id,
            ruleId: findingInput.ruleId,
            title: findingInput.title,
            explanation: findingInput.explanation,
            severity: findingInput.severity,
            affectedRowCount: findingInput.affectedRowCount,
            evidence: copy(findingInput.evidence),
            createdAt: this.now(),
          }
          this.findingsById.set(finding.id, finding)
          return finding
        })
        this.writeAudit(input.datasetId, 'scan.started', 'scan_run', scan.id, {
          snapshotId: input.snapshotId,
          candidateHash: input.candidateHash,
        })
        this.writeAudit(input.datasetId, 'scan.completed', 'scan_run', scan.id, {
          status: scan.status,
          rulesEvaluated: scan.rulesEvaluated,
          rulesFailed: scan.rulesFailed,
          findings: findings.length,
          candidateHash: input.candidateHash,
        })
        return { scanRun: copy(scan), findings: findings.map(copy) }
      },
    },

    proposals: {
      listByDataset: async (datasetId) =>
        [...this.proposalsById.values()]
          .filter((proposal) => proposal.datasetId === datasetId)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map(copy),
      getById: async (id) => {
        const proposal = this.proposalsById.get(id)
        return proposal ? copy(proposal) : null
      },
      create: async (input: CreateRepairProposalInput) => {
        const head = this.headSnapshot(input.datasetId)
        if (!head) throw new Error('Dataset has no snapshots')
        if (head.id !== input.baseSnapshotId) {
          throw new Error('base snapshot is no longer the current head')
        }
        const proposal: RepairProposal = {
          id: this.nextId('proposal'),
          datasetId: input.datasetId,
          baseSnapshotId: input.baseSnapshotId,
          operations: copy(input.operations),
          candidateHash: input.candidateHash,
          status: 'proposed',
          verificationScanRunId: null,
          publishedSnapshotId: null,
          createdAt: this.now(),
          decidedAt: null,
        }
        this.proposalsById.set(proposal.id, proposal)
        this.writeAudit(input.datasetId, 'repair.proposed', 'repair_proposal', proposal.id, {
          baseSnapshotId: input.baseSnapshotId,
          operations: proposal.operations,
          candidateHash: input.candidateHash,
        })
        return copy(proposal)
      },
      recordVerification: async (input: RecordVerificationInput) => {
        const proposal = this.proposalsById.get(input.proposalId)
        if (!proposal) throw new Error('Repair proposal not found')
        if (proposal.status !== 'proposed') {
          throw new Error('Only proposed repairs can be verified')
        }
        const scan = this.scansById.get(input.verificationScanRunId)
        if (
          !scan ||
          scan.datasetId !== proposal.datasetId ||
          scan.snapshotId !== null ||
          scan.candidateHash !== input.candidateHash
        ) {
          throw new Error('Verification scan does not match candidate')
        }
        if (proposal.candidateHash !== null && proposal.candidateHash !== input.candidateHash) {
          throw new Error('candidate_mismatch')
        }
        proposal.candidateHash = input.candidateHash
        proposal.verificationScanRunId = input.verificationScanRunId
        proposal.status = input.verified ? 'verified' : 'proposed'
        this.writeAudit(
          proposal.datasetId,
          input.verified ? 'repair.verified' : 'repair.verification_failed',
          'repair_proposal',
          proposal.id,
          {
            candidateHash: input.candidateHash,
            verificationScanRunId: input.verificationScanRunId,
            verified: input.verified,
            checks: input.checks,
          },
        )
        return copy(proposal)
      },
      decide: async (input: DecideProposalInput) => {
        const proposal = this.proposalsById.get(input.proposalId)
        if (!proposal) throw new Error('Repair proposal not found')
        if (input.decision === 'approved' && proposal.status !== 'verified') {
          throw new Error('Only verified proposals can be approved')
        }
        if (
          input.decision === 'rejected' &&
          !['proposed', 'verified', 'approved'].includes(proposal.status)
        ) {
          throw new Error(`Proposal cannot be rejected from status ${proposal.status}`)
        }
        proposal.status = input.decision
        proposal.decidedAt = this.now()
        this.writeAudit(
          proposal.datasetId,
          input.decision === 'approved' ? 'repair.approved' : 'repair.rejected',
          'repair_proposal',
          proposal.id,
          {
            decidedAt: proposal.decidedAt,
            operations: proposal.operations,
            candidateHash: proposal.candidateHash,
          },
        )
        return copy(proposal)
      },
      markStale: async (proposalId: string) => {
        const proposal = this.proposalsById.get(proposalId)
        if (!proposal) throw new Error('Repair proposal not found')
        if (['stale', 'rejected', 'published'].includes(proposal.status)) {
          return copy(proposal)
        }
        proposal.status = 'stale'
        proposal.decidedAt = this.now()
        this.writeAudit(proposal.datasetId, 'repair.stale', 'repair_proposal', proposal.id, {
          reason: 'base snapshot is no longer the current head',
        })
        return copy(proposal)
      },
      publish: async (input: PublishProposalInput): Promise<PublishProposalResult> => {
        const proposal = this.proposalsById.get(input.proposalId)
        if (!proposal) throw new Error('Repair proposal not found')
        if (proposal.status !== 'approved') {
          throw new Error('Only approved proposals can be published')
        }
        if (proposal.candidateHash === null || proposal.candidateHash !== input.candidateHash) {
          throw new Error('candidate_mismatch')
        }
        const head = this.headSnapshot(proposal.datasetId)
        if (!head) throw new Error('Dataset has no snapshots')
        if (head.id !== proposal.baseSnapshotId) {
          proposal.status = 'stale'
          proposal.decidedAt = this.now()
          this.writeAudit(proposal.datasetId, 'repair.stale', 'repair_proposal', proposal.id, {
            reason: 'base snapshot is no longer the current head',
            headSnapshotId: head.id,
          })
          return { status: 'stale', proposal: copy(proposal) }
        }
        const snapshot: Snapshot = {
          id: this.nextId('snapshot'),
          datasetId: proposal.datasetId,
          parentSnapshotId: head.id,
          restoredFromSnapshotId: null,
          version: head.version + 1,
          kind: 'publish',
          contentHash: input.candidateHash,
          storagePath: `blobs/${input.candidateHash}.csv`,
          rowCount: input.rowCount,
          columnSchema: copy(input.columnSchema),
          createdAt: this.now(),
        }
        this.snapshotsById.set(snapshot.id, snapshot)
        proposal.status = 'published'
        proposal.publishedSnapshotId = snapshot.id
        proposal.decidedAt = proposal.decidedAt ?? this.now()
        this.markOtherProposalsStale(proposal.datasetId, 'new snapshot published', snapshot.id)
        this.writeAudit(proposal.datasetId, 'snapshot.published', 'snapshot', snapshot.id, {
          version: snapshot.version,
          contentHash: input.candidateHash,
          proposalId: proposal.id,
          rowCount: snapshot.rowCount,
          parentSnapshotId: head.id,
        })
        return { status: 'published', proposal: copy(proposal), snapshot: copy(snapshot) }
      },
    },

    audit: {
      append: async (input: AppendAuditEntryInput) => {
        this.writeAudit(
          input.datasetId,
          input.action,
          input.entityType,
          input.entityId,
          input.metadata ?? {},
        )
      },
      listByDataset: async (datasetId) =>
        this.auditEntries
          .filter((entry) => entry.datasetId === datasetId)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map(copy),
    },

    blobs: {
      put: async (content: Uint8Array, contentHash: string) => {
        if (this.failNextBlobPut) {
          this.failNextBlobPut = false
          throw new Error('Simulated storage upload failure')
        }
        this.blobPutCount += 1
        const storagePath = `blobs/${contentHash}.csv`
        if (!this.blobs.has(storagePath)) {
          this.blobs.set(storagePath, content.slice())
        }
        return storagePath
      },
      get: async (storagePath: string) => {
        const bytes = this.blobs.get(storagePath)
        if (!bytes) throw new Error(`Blob not found: ${storagePath}`)
        return bytes.slice()
      },
      removeIfUnreferenced: async (storagePath: string) => {
        const referenced = [...this.snapshotsById.values()].some(
          (snapshot) => snapshot.storagePath === storagePath,
        )
        if (!referenced) this.blobs.delete(storagePath)
      },
    },
  }
}
