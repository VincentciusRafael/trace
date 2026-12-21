import type { SupabaseClient } from '@supabase/supabase-js'
import type {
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
  UpdateValidationRuleInput,
  WorkspaceRepositories,
} from '../ports'
import { getSupabaseClient } from './client'
import {
  mapAuditLog,
  mapDataset,
  mapFinding,
  mapRepairProposal,
  mapScanRun,
  mapSnapshot,
  mapValidationRule,
  type AuditLogRow,
  type DatasetRow,
  type FindingRow,
  type RepairProposalRow,
  type ScanRunRow,
  type SnapshotRow,
  type ValidationRuleRow,
} from './mappers'

interface DbErrorLike {
  message: string
  code?: string
  details?: string
  hint?: string
}

const MIGRATION_HINT =
  'Apply supabase/migrations/0002_workspace_workflows.sql in the Supabase SQL editor, then retry.'

function toError(error: DbErrorLike, context: string): Error {
  let message = error.message || 'Unknown Supabase error'
  if (
    error.code === 'PGRST202' ||
    error.code === '42703' ||
    /could not find the function|archived_at|candidate_hash|function .* does not exist/i.test(message)
  ) {
    message = `${message} ${MIGRATION_HINT}`
  }
  return new Error(`${context}: ${message}`)
}

function rpcError(error: DbErrorLike | null, context: string): void {
  if (error) throw toError(error, context)
}

function assertRpcData<T>(data: unknown, context: string): T {
  if (data === null || data === undefined) {
    throw new Error(`${context}: Supabase returned an empty response.`)
  }
  return data as T
}

interface RegisterUploadRpcResult {
  dataset: DatasetRow
  snapshot: SnapshotRow
  rules?: ValidationRuleRow[]
}

interface RecordScanRpcResult {
  scanRun: ScanRunRow
  findings?: FindingRow[]
}

type PublishProposalRpcResult =
  | { status: 'published'; proposal: RepairProposalRow; snapshot: SnapshotRow }
  | { status: 'stale'; proposal: RepairProposalRow }

export function createSupabaseRepositories(
  client: SupabaseClient = getSupabaseClient(),
): WorkspaceRepositories {
  const datasets = {
    async list(options?: { includeArchived?: boolean }): Promise<Dataset[]> {
      let query = client.from('datasets').select('*').order('created_at', { ascending: false })
      if (!options?.includeArchived) {
        query = query.is('archived_at', null)
      }
      const { data, error } = await query
      if (error) throw toError(error, 'Could not load datasets')
      return ((data ?? []) as unknown as DatasetRow[]).map(mapDataset)
    },

    async getById(id: string): Promise<Dataset | null> {
      const { data, error } = await client.from('datasets').select('*').eq('id', id).maybeSingle()
      if (error) throw toError(error, 'Could not load dataset')
      return data ? mapDataset(data as unknown as DatasetRow) : null
    },

    async create(input: CreateDatasetInput): Promise<Dataset> {
      const { data, error } = await client
        .from('datasets')
        .insert({
          name: input.name,
          description: input.description,
          source: input.source,
        })
        .select('*')
        .single()
      if (error) throw toError(error, 'Could not create dataset')
      return mapDataset(data as unknown as DatasetRow)
    },

    async registerUpload(input: RegisterUploadInput): Promise<RegisterUploadResult> {
      const { data, error } = await client.rpc('register_dataset_upload', {
        p_name: input.name,
        p_description: input.description,
        p_source: input.source,
        p_content_hash: input.contentHash,
        p_storage_path: input.storagePath,
        p_row_count: input.rowCount,
        p_column_schema: input.columnSchema,
        p_rules: input.rules,
      })
      if (error) {
        if (error.code === '23505' || /duplicate_content/i.test(error.message)) {
          throw new Error(
            'duplicate_content: this CSV has already been uploaded to an active dataset.',
          )
        }
        throw toError(error, 'Could not register dataset upload')
      }
      const result = assertRpcData<RegisterUploadRpcResult>(data, 'Could not register dataset upload')
      return {
        dataset: mapDataset(result.dataset),
        snapshot: mapSnapshot(result.snapshot),
        rules: (result.rules ?? []).map(mapValidationRule),
      }
    },

    async archive(id: string): Promise<Dataset> {
      const { data, error } = await client.rpc('archive_dataset', { p_dataset_id: id })
      rpcError(error, 'Could not delete dataset')
      return mapDataset(assertRpcData<DatasetRow>(data, 'Could not delete dataset'))
    },
  }

  const snapshots = {
    async listByDataset(datasetId: string): Promise<Snapshot[]> {
      const { data, error } = await client
        .from('snapshots')
        .select('*')
        .eq('dataset_id', datasetId)
        .order('version', { ascending: false })
      if (error) throw toError(error, 'Could not load snapshots')
      return ((data ?? []) as unknown as SnapshotRow[]).map(mapSnapshot)
    },

    async getById(id: string): Promise<Snapshot | null> {
      const { data, error } = await client.from('snapshots').select('*').eq('id', id).maybeSingle()
      if (error) throw toError(error, 'Could not load snapshot')
      return data ? mapSnapshot(data as unknown as SnapshotRow) : null
    },

    async getLatest(datasetId: string): Promise<Snapshot | null> {
      const { data, error } = await client
        .from('snapshots')
        .select('*')
        .eq('dataset_id', datasetId)
        .order('version', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (error) throw toError(error, 'Could not load latest snapshot')
      return data ? mapSnapshot(data as unknown as SnapshotRow) : null
    },

    async findByContentHash(contentHash: string): Promise<Snapshot[]> {
      const { data, error } = await client
        .from('snapshots')
        .select('*')
        .eq('content_hash', contentHash)
        .order('created_at', { ascending: false })
      if (error) throw toError(error, 'Could not check for duplicate content')
      return ((data ?? []) as unknown as SnapshotRow[]).map(mapSnapshot)
    },

    async append(input: AppendSnapshotInput): Promise<Snapshot> {
      const latest = await snapshots.getLatest(input.datasetId)
      const { data, error } = await client
        .from('snapshots')
        .insert({
          dataset_id: input.datasetId,
          parent_snapshot_id: input.parentSnapshotId,
          restored_from_snapshot_id: input.restoredFromSnapshotId,
          version: (latest?.version ?? 0) + 1,
          kind: input.kind,
          content_hash: input.contentHash,
          storage_path: input.storagePath,
          row_count: input.rowCount,
          column_schema: input.columnSchema,
        })
        .select('*')
        .single()
      if (error) throw toError(error, 'Could not append snapshot')
      return mapSnapshot(data as unknown as SnapshotRow)
    },

    async rollback(input: { datasetId: string; targetSnapshotId: string }): Promise<Snapshot> {
      const { data, error } = await client.rpc('rollback_dataset', {
        p_dataset_id: input.datasetId,
        p_target_snapshot_id: input.targetSnapshotId,
      })
      rpcError(error, 'Could not roll back dataset')
      return mapSnapshot(assertRpcData<SnapshotRow>(data, 'Could not roll back dataset'))
    },
  }

  const rules = {
    async listByDataset(datasetId: string): Promise<ValidationRule[]> {
      const { data, error } = await client
        .from('validation_rules')
        .select('*')
        .eq('dataset_id', datasetId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
      if (error) throw toError(error, 'Could not load validation rules')
      return ((data ?? []) as unknown as ValidationRuleRow[]).map(mapValidationRule)
    },

    async create(input: CreateValidationRuleInput): Promise<ValidationRule> {
      const { data, error } = await client.rpc('create_validation_rule', {
        p_dataset_id: input.datasetId,
        p_rule_type: input.ruleType,
        p_column_name: input.columnName,
        p_config: input.config,
        p_severity: input.severity,
        p_enabled: input.enabled ?? true,
      })
      rpcError(error, 'Could not create validation rule')
      return mapValidationRule(
        assertRpcData<ValidationRuleRow>(data, 'Could not create validation rule'),
      )
    },

    async update(id: string, patch: UpdateValidationRuleInput): Promise<ValidationRule> {
      const { data, error } = await client.rpc('update_validation_rule', {
        p_rule_id: id,
        p_enabled: patch.enabled ?? null,
        p_severity: patch.severity ?? null,
        p_config: patch.config ?? null,
      })
      rpcError(error, 'Could not update validation rule')
      return mapValidationRule(
        assertRpcData<ValidationRuleRow>(data, 'Could not update validation rule'),
      )
    },
  }

  const scans = {
    async listByDataset(datasetId: string): Promise<ScanRun[]> {
      const { data, error } = await client
        .from('scan_runs')
        .select('*')
        .eq('dataset_id', datasetId)
        .order('started_at', { ascending: false })
      if (error) throw toError(error, 'Could not load scan runs')
      return ((data ?? []) as unknown as ScanRunRow[]).map(mapScanRun)
    },

    async getById(id: string): Promise<ScanRun | null> {
      const { data, error } = await client.from('scan_runs').select('*').eq('id', id).maybeSingle()
      if (error) throw toError(error, 'Could not load scan run')
      return data ? mapScanRun(data as unknown as ScanRunRow) : null
    },

    async listFindings(scanRunId: string): Promise<Finding[]> {
      const { data, error } = await client
        .from('findings')
        .select('*')
        .eq('scan_run_id', scanRunId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
      if (error) throw toError(error, 'Could not load findings')
      return ((data ?? []) as unknown as FindingRow[]).map(mapFinding)
    },

    async recordScan(input: RecordScanInput): Promise<RecordScanResult> {
      const { data, error } = await client.rpc('record_scan_run', {
        p_dataset_id: input.datasetId,
        p_snapshot_id: input.snapshotId,
        p_candidate_hash: input.candidateHash,
        p_ruleset_version: input.rulesetVersion,
        p_row_count: input.rowCount,
        p_rules_evaluated: input.rulesEvaluated,
        p_rules_passed: input.rulesPassed,
        p_rules_failed: input.rulesFailed,
        p_summary: input.summary,
        p_findings: input.findings,
      })
      rpcError(error, 'Could not record validation scan')
      const result = assertRpcData<RecordScanRpcResult>(data, 'Could not record validation scan')
      return {
        scanRun: mapScanRun(result.scanRun),
        findings: (result.findings ?? []).map(mapFinding),
      }
    },
  }

  const proposals = {
    async listByDataset(datasetId: string): Promise<RepairProposal[]> {
      const { data, error } = await client
        .from('repair_proposals')
        .select('*')
        .eq('dataset_id', datasetId)
        .order('created_at', { ascending: false })
      if (error) throw toError(error, 'Could not load repair proposals')
      return ((data ?? []) as unknown as RepairProposalRow[]).map(mapRepairProposal)
    },

    async getById(id: string): Promise<RepairProposal | null> {
      const { data, error } = await client
        .from('repair_proposals')
        .select('*')
        .eq('id', id)
        .maybeSingle()
      if (error) throw toError(error, 'Could not load repair proposal')
      return data ? mapRepairProposal(data as unknown as RepairProposalRow) : null
    },

    async create(input: CreateRepairProposalInput): Promise<RepairProposal> {
      const { data, error } = await client.rpc('create_repair_proposal', {
        p_dataset_id: input.datasetId,
        p_base_snapshot_id: input.baseSnapshotId,
        p_operations: input.operations,
        p_candidate_hash: input.candidateHash,
      })
      rpcError(error, 'Could not create repair proposal')
      return mapRepairProposal(
        assertRpcData<RepairProposalRow>(data, 'Could not create repair proposal'),
      )
    },

    async recordVerification(input: RecordVerificationInput): Promise<RepairProposal> {
      const { data, error } = await client.rpc('record_repair_verification', {
        p_proposal_id: input.proposalId,
        p_candidate_hash: input.candidateHash,
        p_verification_scan_run_id: input.verificationScanRunId,
        p_verified: input.verified,
        p_checks: input.checks,
      })
      rpcError(error, 'Could not record repair verification')
      return mapRepairProposal(
        assertRpcData<RepairProposalRow>(data, 'Could not record repair verification'),
      )
    },

    async decide(input: DecideProposalInput): Promise<RepairProposal> {
      const { data, error } = await client.rpc('decide_repair_proposal', {
        p_proposal_id: input.proposalId,
        p_decision: input.decision,
      })
      rpcError(error, 'Could not update repair proposal')
      return mapRepairProposal(
        assertRpcData<RepairProposalRow>(data, 'Could not update repair proposal'),
      )
    },

    async markStale(proposalId: string): Promise<RepairProposal> {
      const { data, error } = await client.rpc('mark_proposal_stale', {
        p_proposal_id: proposalId,
      })
      rpcError(error, 'Could not mark repair proposal stale')
      return mapRepairProposal(
        assertRpcData<RepairProposalRow>(data, 'Could not mark repair proposal stale'),
      )
    },

    async publish(input: PublishProposalInput): Promise<PublishProposalResult> {
      const { data, error } = await client.rpc('publish_repair_proposal', {
        p_proposal_id: input.proposalId,
        p_candidate_hash: input.candidateHash,
        p_row_count: input.rowCount,
        p_column_schema: input.columnSchema,
      })
      rpcError(error, 'Could not publish repair proposal')
      const result = assertRpcData<PublishProposalRpcResult>(data, 'Could not publish repair proposal')
      if (result.status === 'stale') {
        return { status: 'stale', proposal: mapRepairProposal(result.proposal) }
      }
      return {
        status: 'published',
        proposal: mapRepairProposal(result.proposal),
        snapshot: mapSnapshot(result.snapshot),
      }
    },
  }

  const audit = {
    async append(input: AppendAuditEntryInput): Promise<void> {
      const { error } = await client.from('audit_logs').insert({
        dataset_id: input.datasetId,
        action: input.action,
        entity_type: input.entityType,
        entity_id: input.entityId,
        metadata: input.metadata ?? {},
      })
      if (error) throw toError(error, 'Could not write audit log')
    },

    async listByDataset(datasetId: string): Promise<AuditLogEntry[]> {
      const { data, error } = await client
        .from('audit_logs')
        .select('*')
        .eq('dataset_id', datasetId)
        .order('created_at', { ascending: false })
      if (error) throw toError(error, 'Could not load audit logs')
      return ((data ?? []) as unknown as AuditLogRow[]).map(mapAuditLog)
    },
  }

  const storageBucket = client.storage.from('snapshots')

  const blobs = {
    async put(content: Uint8Array, contentHash: string): Promise<string> {
      const storagePath = `blobs/${contentHash}.csv`
      const body = content.slice().buffer as ArrayBuffer
      const { error } = await storageBucket.upload(storagePath, body, {
        upsert: false,
        contentType: 'text/csv',
      })
      if (error) {
        const statusCode = (error as { statusCode?: number | string }).statusCode
        const message = (error.message ?? '').toLowerCase()
        if (
          String(statusCode) === '409' ||
          message.includes('already exists') ||
          message.includes('duplicate') ||
          message.includes('resource already exists')
        ) {
          // Content-addressed blobs are stored once and reused by hash.
          return storagePath
        }
        throw new Error(`Supabase Storage upload failed: ${error.message}`)
      }
      return storagePath
    },

    async get(storagePath: string): Promise<Uint8Array> {
      const { data, error } = await storageBucket.download(storagePath)
      if (error || !data) {
        throw new Error(
          `Could not download stored CSV at "${storagePath}": ${error?.message ?? 'no data returned'}`,
        )
      }
      return new Uint8Array(await data.arrayBuffer())
    },

    async removeIfUnreferenced(storagePath: string): Promise<void> {
      const { error } = await client.rpc('discard_unreferenced_blob', {
        p_storage_path: storagePath,
      })
      if (error) throw toError(error, 'Could not discard unreferenced blob')
    },
  }

  return { datasets, snapshots, rules, scans, proposals, audit, blobs }
}
