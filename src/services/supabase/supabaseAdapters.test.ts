import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import type { ColumnSchema } from '@/types/domain'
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
import { createSupabaseRepositories } from './repositories'

interface FakeError {
  message: string
  code?: string
  details?: string
  hint?: string
  statusCode?: string | number
}

interface FakeResult {
  data?: unknown
  error?: FakeError | null
}

type QueryOp = [string, ...unknown[]]

interface FakeClientOptions {
  table?: (table: string, ops: QueryOp[]) => FakeResult
  rpc?: (name: string, args: Record<string, unknown>) => FakeResult
  upload?: (path: string, body: ArrayBuffer, options: unknown) => FakeResult
  download?: (path: string) => FakeResult
}

function createFakeClient(options: FakeClientOptions = {}) {
  const calls = {
    tables: [] as Array<{ table: string; ops: QueryOp[] }>,
    rpcs: [] as Array<{ name: string; args: Record<string, unknown> }>,
    uploads: [] as Array<{ bucket: string; path: string; body: ArrayBuffer; options: unknown }>,
    downloads: [] as Array<{ bucket: string; path: string }>,
  }

  const client = {
    from(table: string) {
      const record: { table: string; ops: QueryOp[] } = { table, ops: [] }
      calls.tables.push(record)
      const result = () => options.table?.(table, record.ops) ?? { data: [], error: null }
      const query: Record<string, unknown> = {}
      for (const method of ['select', 'insert', 'eq', 'is', 'order', 'limit']) {
        query[method] = (...args: unknown[]) => {
          record.ops.push([method, ...args])
          return query
        }
      }
      query.maybeSingle = () => {
        record.ops.push(['maybeSingle'])
        return query
      }
      query.single = () => {
        record.ops.push(['single'])
        return query
      }
      query.then = (
        onFulfilled?: (value: FakeResult) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => Promise.resolve(result()).then(onFulfilled, onRejected)
      return query
    },
    rpc(name: string, args: Record<string, unknown>) {
      calls.rpcs.push({ name, args })
      return Promise.resolve(options.rpc?.(name, args) ?? { data: null, error: null })
    },
    storage: {
      from(bucket: string) {
        return {
          upload(path: string, body: ArrayBuffer, uploadOptions: unknown) {
            calls.uploads.push({ bucket, path, body, options: uploadOptions })
            return Promise.resolve(
              options.upload?.(path, body, uploadOptions) ?? {
                data: { path },
                error: null,
              },
            )
          },
          download(path: string) {
            calls.downloads.push({ bucket, path })
            return Promise.resolve(
              options.download?.(path) ?? { data: null, error: { message: 'not found' } },
            )
          },
        }
      },
    },
  }

  return { client: client as unknown as SupabaseClient, calls }
}

const HASH = 'a'.repeat(64)
const NOW = '2026-01-01T00:00:00.000Z'

const datasetRow: DatasetRow = {
  id: 'dataset-1',
  name: 'Sales',
  description: 'Sales data',
  source: 'csv',
  created_at: NOW,
  archived_at: null,
}

const snapshotRow: SnapshotRow = {
  id: 'snapshot-1',
  dataset_id: 'dataset-1',
  parent_snapshot_id: null,
  restored_from_snapshot_id: null,
  version: 1,
  kind: 'upload',
  content_hash: HASH,
  storage_path: `blobs/${HASH}.csv`,
  row_count: 4,
  column_schema: [{ name: 'id', dataType: 'number', nullable: false }],
  created_at: NOW,
}

const ruleRow: ValidationRuleRow = {
  id: 'rule-1',
  dataset_id: 'dataset-1',
  rule_type: 'required_columns',
  column_name: null,
  config: { columns: ['id'] },
  severity: 'error',
  enabled: true,
  created_at: NOW,
}

const scanRow: ScanRunRow = {
  id: 'scan-1',
  dataset_id: 'dataset-1',
  snapshot_id: 'snapshot-1',
  candidate_hash: null,
  ruleset_version: 1,
  status: 'passed',
  started_at: NOW,
  completed_at: NOW,
  row_count: 4,
  rules_evaluated: 3,
  rules_passed: 3,
  rules_failed: 0,
  summary: { bySeverity: { error: 0, warning: 0, info: 0 } },
}

const findingRow: FindingRow = {
  id: 'finding-1',
  scan_run_id: 'scan-1',
  rule_id: 'rule-1',
  title: 'Missing values',
  explanation: 'email is missing',
  severity: 'error',
  affected_row_count: 1,
  evidence: {
    column: 'email',
    expected: 'non-null',
    actual: 'null',
    sampleRows: [{ rowNumber: 2, values: { email: null } }],
  },
  created_at: NOW,
}

const proposalRow: RepairProposalRow = {
  id: 'proposal-1',
  dataset_id: 'dataset-1',
  base_snapshot_id: 'snapshot-1',
  operations: [{ type: 'trim_whitespace', column: 'name' }],
  candidate_hash: 'b'.repeat(64),
  status: 'verified',
  verification_scan_run_id: 'scan-2',
  published_snapshot_id: null,
  created_at: NOW,
  decided_at: null,
}

const auditRow: AuditLogRow = {
  id: 'audit-1',
  dataset_id: 'dataset-1',
  action: 'dataset.created',
  entity_type: 'dataset',
  entity_id: 'dataset-1',
  metadata: { rowCount: 4 },
  created_at: NOW,
}

describe('Supabase row mappers', () => {
  it('maps dataset, snapshot, rule, scan, finding, proposal, and audit rows', () => {
    expect(mapDataset(datasetRow)).toEqual({
      id: 'dataset-1',
      name: 'Sales',
      description: 'Sales data',
      source: 'csv',
      createdAt: NOW,
      archivedAt: null,
    })
    expect(mapDataset({ ...datasetRow, description: null as never, source: null as never })).toMatchObject({
      description: '',
      source: 'csv',
    })
    expect(mapDataset({ ...datasetRow, archived_at: NOW })).toMatchObject({ archivedAt: NOW })

    expect(mapSnapshot(snapshotRow)).toEqual({
      id: 'snapshot-1',
      datasetId: 'dataset-1',
      parentSnapshotId: null,
      restoredFromSnapshotId: null,
      version: 1,
      kind: 'upload',
      contentHash: HASH,
      storagePath: `blobs/${HASH}.csv`,
      rowCount: 4,
      columnSchema: [{ name: 'id', dataType: 'number', nullable: false }],
      createdAt: NOW,
    })
    expect(mapSnapshot({ ...snapshotRow, column_schema: null as never }).columnSchema).toEqual([])

    expect(mapValidationRule(ruleRow)).toEqual({
      id: 'rule-1',
      datasetId: 'dataset-1',
      ruleType: 'required_columns',
      columnName: null,
      config: { columns: ['id'] },
      severity: 'error',
      enabled: true,
      createdAt: NOW,
    })

    expect(mapScanRun(scanRow)).toEqual({
      id: 'scan-1',
      datasetId: 'dataset-1',
      snapshotId: 'snapshot-1',
      candidateHash: null,
      rulesetVersion: 1,
      status: 'passed',
      startedAt: NOW,
      completedAt: NOW,
      rowCount: 4,
      rulesEvaluated: 3,
      rulesPassed: 3,
      rulesFailed: 0,
      summary: { bySeverity: { error: 0, warning: 0, info: 0 } },
    })
    expect(
      mapScanRun({
        ...scanRow,
        summary: { bySeverity: { error: 2 } },
        candidate_hash: 'c'.repeat(64),
      }),
    ).toMatchObject({
      candidateHash: 'c'.repeat(64),
      summary: { bySeverity: { error: 2, warning: 0, info: 0 } },
    })

    expect(mapFinding(findingRow)).toEqual({
      id: 'finding-1',
      scanRunId: 'scan-1',
      ruleId: 'rule-1',
      title: 'Missing values',
      explanation: 'email is missing',
      severity: 'error',
      affectedRowCount: 1,
      evidence: {
        column: 'email',
        expected: 'non-null',
        actual: 'null',
        sampleRows: [{ rowNumber: 2, values: { email: null } }],
        totalAffected: 1,
      },
      createdAt: NOW,
    })
    expect(mapFinding({ ...findingRow, evidence: null }).evidence).toEqual({
      column: undefined,
      expected: undefined,
      actual: undefined,
      sampleRows: [],
      totalAffected: 1,
    })

    expect(mapRepairProposal(proposalRow)).toEqual({
      id: 'proposal-1',
      datasetId: 'dataset-1',
      baseSnapshotId: 'snapshot-1',
      operations: [{ type: 'trim_whitespace', column: 'name' }],
      candidateHash: 'b'.repeat(64),
      status: 'verified',
      verificationScanRunId: 'scan-2',
      publishedSnapshotId: null,
      createdAt: NOW,
      decidedAt: null,
    })

    expect(mapAuditLog(auditRow)).toEqual({
      id: 'audit-1',
      datasetId: 'dataset-1',
      action: 'dataset.created',
      entityType: 'dataset',
      entityId: 'dataset-1',
      metadata: { rowCount: 4 },
      createdAt: NOW,
    })
  })
})

describe('Supabase workspace repositories', () => {
  it('filters archived datasets by default and returns archived ones on request', async () => {
    const { client, calls } = createFakeClient({
      table: (table, ops) => {
        expect(table).toBe('datasets')
        expect(ops).toContainEqual(['order', 'created_at', { ascending: false }])
        return { data: [datasetRow], error: null }
      },
    })
    const repos = createSupabaseRepositories(client)

    expect(await repos.datasets.list()).toEqual([
      expect.objectContaining({ id: 'dataset-1', archivedAt: null }),
    ])
    expect(calls.tables[0]!.ops).toContainEqual(['is', 'archived_at', null])

    await repos.datasets.list({ includeArchived: true })
    expect(calls.tables[1]!.ops).not.toContainEqual(['is', 'archived_at', null])
  })

  it('registers uploads through the atomic RPC and maps duplicate and migration errors', async () => {
    const { client, calls } = createFakeClient({
      rpc: (name, args) => {
        if (name === 'register_dataset_upload') {
          if (args.p_content_hash === 'dup') {
            return { data: null, error: { message: 'duplicate key', code: '23505' } }
          }
          if (args.p_content_hash === 'old-schema') {
            return {
              data: null,
              error: { message: 'Could not find the function public.register_dataset_upload', code: 'PGRST202' },
            }
          }
          return {
            data: { dataset: datasetRow, snapshot: snapshotRow, rules: [ruleRow] },
            error: null,
          }
        }
        if (name === 'archive_dataset') {
          return { data: { ...datasetRow, archived_at: NOW }, error: null }
        }
        return { data: null, error: null }
      },
    })
    const repos = createSupabaseRepositories(client)
    const columns: ColumnSchema[] = [{ name: 'id', dataType: 'number', nullable: false }]

    const result = await repos.datasets.registerUpload({
      name: 'Sales',
      description: 'Sales data',
      source: 'csv',
      contentHash: HASH,
      storagePath: `blobs/${HASH}.csv`,
      rowCount: 4,
      columnSchema: columns,
      rules: [
        {
          ruleType: 'required_columns',
          columnName: null,
          config: { columns: ['id'] },
          severity: 'error',
        },
      ],
    })
    expect(result).toEqual({
      dataset: expect.objectContaining({ id: 'dataset-1', archivedAt: null }),
      snapshot: expect.objectContaining({ id: 'snapshot-1', contentHash: HASH }),
      rules: [expect.objectContaining({ id: 'rule-1', ruleType: 'required_columns' })],
    })
    expect(calls.rpcs[0]).toEqual({
      name: 'register_dataset_upload',
      args: expect.objectContaining({
        p_content_hash: HASH,
        p_row_count: 4,
        p_column_schema: columns,
      }),
    })

    await expect(
      repos.datasets.registerUpload({
        name: 'Dup',
        description: '',
        source: 'csv',
        contentHash: 'dup',
        storagePath: 'blobs/dup.csv',
        rowCount: 1,
        columnSchema: columns,
        rules: [],
      }),
    ).rejects.toThrow(/duplicate_content/i)

    await expect(
      repos.datasets.registerUpload({
        name: 'Old',
        description: '',
        source: 'csv',
        contentHash: 'old-schema',
        storagePath: 'blobs/old.csv',
        rowCount: 1,
        columnSchema: columns,
        rules: [],
      }),
    ).rejects.toThrow(/0002_workspace_workflows\.sql/)

    expect(await repos.datasets.archive('dataset-1')).toMatchObject({ archivedAt: NOW })
  })

  it('appends snapshots with the next version and rolls back via RPC', async () => {
    const { client, calls } = createFakeClient({
      table: (_table, ops) => {
        if (ops.some(([op]) => op === 'insert')) {
          return { data: { ...snapshotRow, version: 2, kind: 'publish' }, error: null }
        }
        return { data: { ...snapshotRow, version: 1 }, error: null }
      },
      rpc: (name, args) => {
        expect(name).toBe('rollback_dataset')
        expect(args).toEqual({ p_dataset_id: 'dataset-1', p_target_snapshot_id: 'snapshot-1' })
        return {
          data: { ...snapshotRow, version: 3, kind: 'rollback', restored_from_snapshot_id: 'snapshot-1' },
          error: null,
        }
      },
    })
    const repos = createSupabaseRepositories(client)

    const appended = await repos.snapshots.append({
      datasetId: 'dataset-1',
      parentSnapshotId: 'snapshot-1',
      restoredFromSnapshotId: null,
      kind: 'publish',
      contentHash: HASH,
      storagePath: `blobs/${HASH}.csv`,
      rowCount: 3,
      columnSchema: [{ name: 'id', dataType: 'number', nullable: false }],
    })
    expect(appended).toMatchObject({ version: 2, kind: 'publish' })
    expect(calls.tables[0]!.ops).toContainEqual(['eq', 'dataset_id', 'dataset-1'])
    expect(calls.tables[0]!.ops).toContainEqual(['maybeSingle'])
    const insert = calls.tables[1]!.ops.find(([op]) => op === 'insert')?.[1] as Record<string, unknown>
    expect(insert).toMatchObject({ version: 2, parent_snapshot_id: 'snapshot-1', kind: 'publish' })

    const rolledBack = await repos.snapshots.rollback({
      datasetId: 'dataset-1',
      targetSnapshotId: 'snapshot-1',
    })
    expect(rolledBack).toMatchObject({
      version: 3,
      kind: 'rollback',
      restoredFromSnapshotId: 'snapshot-1',
    })
  })

  it('records scans, findings, verification, decisions, and publishing results', async () => {
    const publishedSnapshot = {
      ...snapshotRow,
      id: 'snapshot-2',
      parent_snapshot_id: 'snapshot-1',
      version: 2,
      kind: 'publish',
    }
    const { client, calls } = createFakeClient({
      table: () => ({ data: [findingRow], error: null }),
      rpc: (name, args) => {
        if (name === 'record_scan_run') {
          return {
            data: { scanRun: scanRow, findings: [findingRow] },
            error: null,
          }
        }
        if (name === 'create_validation_rule' || name === 'update_validation_rule') {
          return { data: ruleRow, error: null }
        }
        if (name === 'create_repair_proposal') {
          return { data: { ...proposalRow, status: 'proposed' }, error: null }
        }
        if (name === 'record_repair_verification') {
          return { data: proposalRow, error: null }
        }
        if (name === 'decide_repair_proposal') {
          return { data: { ...proposalRow, status: 'approved' }, error: null }
        }
        if (name === 'mark_proposal_stale') {
          return { data: { ...proposalRow, status: 'stale' }, error: null }
        }
        if (name === 'publish_repair_proposal') {
          if (args.p_candidate_hash === 'stale') {
            return { data: { status: 'stale', proposal: { ...proposalRow, status: 'stale' } }, error: null }
          }
          return {
            data: {
              status: 'published',
              proposal: { ...proposalRow, status: 'published', published_snapshot_id: 'snapshot-2' },
              snapshot: publishedSnapshot,
            },
            error: null,
          }
        }
        return { data: null, error: null }
      },
    })
    const repos = createSupabaseRepositories(client)

    const scan = await repos.scans.recordScan({
      datasetId: 'dataset-1',
      snapshotId: null,
      candidateHash: null,
      rulesetVersion: 1,
      rowCount: 4,
      rulesEvaluated: 3,
      rulesPassed: 3,
      rulesFailed: 0,
      summary: { bySeverity: { error: 0, warning: 0, info: 0 } },
      findings: [
        {
          ruleId: 'rule-1',
          title: 'Missing values',
          explanation: 'email is missing',
          severity: 'error',
          affectedRowCount: 1,
          evidence: { column: 'email', sampleRows: [], totalAffected: 1 },
        },
      ],
    })
    expect(scan.scanRun).toMatchObject({ id: 'scan-1', status: 'passed' })
    expect(scan.findings).toHaveLength(1)
    expect(calls.rpcs[0]!.args).toMatchObject({ p_snapshot_id: null, p_rules_evaluated: 3 })

    expect(await repos.scans.listFindings('scan-1')).toHaveLength(1)

    expect(
      await repos.rules.create({
        datasetId: 'dataset-1',
        ruleType: 'required_columns',
        columnName: null,
        config: { columns: ['id'] },
        severity: 'error',
      }),
    ).toMatchObject({ id: 'rule-1', enabled: true })
    expect(calls.rpcs[1]!.args).toMatchObject({ p_enabled: true })

    expect(await repos.rules.update('rule-1', { enabled: false, severity: 'warning' })).toMatchObject({
      id: 'rule-1',
    })
    expect(calls.rpcs[2]).toEqual({
      name: 'update_validation_rule',
      args: {
        p_rule_id: 'rule-1',
        p_enabled: false,
        p_severity: 'warning',
        p_config: null,
      },
    })

    const created = await repos.proposals.create({
      datasetId: 'dataset-1',
      baseSnapshotId: 'snapshot-1',
      operations: [{ type: 'trim_whitespace', column: 'name' }],
      candidateHash: 'b'.repeat(64),
    })
    expect(created.status).toBe('proposed')

    const verified = await repos.proposals.recordVerification({
      proposalId: 'proposal-1',
      candidateHash: 'b'.repeat(64),
      verificationScanRunId: 'scan-2',
      verified: true,
      checks: [],
    })
    expect(verified.status).toBe('verified')

    const decided = await repos.proposals.decide({
      proposalId: 'proposal-1',
      decision: 'approved',
    })
    expect(decided.status).toBe('approved')
    expect(calls.rpcs[5]).toEqual({
      name: 'decide_repair_proposal',
      args: { p_proposal_id: 'proposal-1', p_decision: 'approved' },
    })

    expect((await repos.proposals.markStale('proposal-1')).status).toBe('stale')

    const stale = await repos.proposals.publish({
      proposalId: 'proposal-1',
      candidateHash: 'stale',
      rowCount: 3,
      columnSchema: [],
    })
    expect(stale).toEqual({
      status: 'stale',
      proposal: expect.objectContaining({ status: 'stale' }),
    })

    const published = await repos.proposals.publish({
      proposalId: 'proposal-1',
      candidateHash: 'b'.repeat(64),
      rowCount: 3,
      columnSchema: [],
    })
    expect(published).toEqual({
      status: 'published',
      proposal: expect.objectContaining({ status: 'published', publishedSnapshotId: 'snapshot-2' }),
      snapshot: expect.objectContaining({ id: 'snapshot-2', version: 2, kind: 'publish' }),
    })
  })

  it('writes and lists audit logs and appends missing migration hints', async () => {
    const { client, calls } = createFakeClient({
      table: (table, ops) => {
        if (table === 'audit_logs' && ops.some(([op]) => op === 'insert')) {
          return { data: null, error: null }
        }
        if (table === 'audit_logs') {
          return { data: [auditRow], error: null }
        }
        return { data: null, error: { message: 'column archived_at does not exist', code: '42703' } }
      },
    })
    const repos = createSupabaseRepositories(client)

    await repos.audit.append({
      datasetId: 'dataset-1',
      action: 'dataset.created',
      entityType: 'dataset',
      entityId: 'dataset-1',
      metadata: { rowCount: 4 },
    })
    expect(calls.tables[0]!.ops).toContainEqual([
      'insert',
      {
        dataset_id: 'dataset-1',
        action: 'dataset.created',
        entity_type: 'dataset',
        entity_id: 'dataset-1',
        metadata: { rowCount: 4 },
      },
    ])

    expect(await repos.audit.listByDataset('dataset-1')).toEqual([
      expect.objectContaining({ id: 'audit-1', action: 'dataset.created' }),
    ])

    await expect(repos.datasets.getById('dataset-1')).rejects.toThrow(/0002_workspace_workflows\.sql/)
  })

  it('deduplicates content-addressed blob uploads and downloads stored CSV bytes', async () => {
    const bytes = new TextEncoder().encode('id,name\n1,Ada\n')
    let uploadMode: 'ok' | '409' | 'exists' | 'fail' = 'ok'
    let stored = new Uint8Array(bytes)
    const { client, calls } = createFakeClient({
      upload: () => {
        if (uploadMode === '409') {
          return { data: null, error: { message: 'The resource already exists', statusCode: '409' } }
        }
        if (uploadMode === 'exists') {
          return { data: null, error: { message: 'Duplicate upload' } }
        }
        if (uploadMode === 'fail') {
          return { data: null, error: { message: 'storage unavailable', statusCode: '500' } }
        }
        return { data: { path: `blobs/${HASH}.csv` }, error: null }
      },
      download: () => ({
        data: { arrayBuffer: async () => stored.slice().buffer },
        error: null,
      }),
    })
    const repos = createSupabaseRepositories(client)

    const path = await repos.blobs.put(bytes, HASH)
    expect(path).toBe(`blobs/${HASH}.csv`)
    expect(calls.uploads[0]).toMatchObject({
      bucket: 'snapshots',
      path: `blobs/${HASH}.csv`,
      options: { upsert: false, contentType: 'text/csv' },
    })
    expect(Array.from(new Uint8Array(calls.uploads[0]!.body))).toEqual(Array.from(bytes))

    uploadMode = '409'
    expect(await repos.blobs.put(bytes, HASH)).toBe(`blobs/${HASH}.csv`)

    uploadMode = 'exists'
    expect(await repos.blobs.put(bytes, HASH)).toBe(`blobs/${HASH}.csv`)

    uploadMode = 'fail'
    await expect(repos.blobs.put(bytes, HASH)).rejects.toThrow(/Storage upload failed: storage unavailable/)

    const downloaded = await repos.blobs.get(`blobs/${HASH}.csv`)
    expect(new TextDecoder().decode(downloaded)).toBe('id,name\n1,Ada\n')
    expect(calls.downloads[0]).toEqual({ bucket: 'snapshots', path: `blobs/${HASH}.csv` })

    await repos.blobs.removeIfUnreferenced(`blobs/${HASH}.csv`)
    expect(calls.rpcs.at(-1)).toEqual({
      name: 'discard_unreferenced_blob',
      args: { p_storage_path: `blobs/${HASH}.csv` },
    })
  })
})
