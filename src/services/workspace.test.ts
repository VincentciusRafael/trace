// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { encodeCsvText, serializeCsv } from '@/engine/csv'
import { sha256Hex } from '@/engine/hash'
import { InMemoryWorkspace } from '@/test/inMemoryRepositories'
import {
  DuplicateDatasetError,
  WorkspaceError,
  createWorkspaceService,
  prepareCsvUpload,
  type CsvUploadFile,
} from './workspace'

function makeFile(name: string, content: string, type = 'text/csv'): CsvUploadFile {
  const bytes = encodeCsvText(content)
  return {
    name,
    size: bytes.byteLength,
    type,
    arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer,
  }
}

const SAMPLE_CSV = [
  'id,name,amount,date,email',
  '1, Ada ,10,2024/1/5,ada@example.com',
  '2,Bob,20,2024-01-06,',
  '3,Cy,30,2024/1/7,cy@example.com',
  '1, Ada ,10,2024/1/5,ada@example.com',
].join('\n')

function setup() {
  const store = new InMemoryWorkspace()
  const service = createWorkspaceService(store.repos)
  return { store, service }
}

describe('prepareCsvUpload', () => {
  it('validates files locally and computes hash, schema, and profile preview', async () => {
    const prepared = await prepareCsvUpload(makeFile('sales.csv', SAMPLE_CSV))
    expect(prepared.canImport).toBe(true)
    expect(prepared.errors).toEqual([])
    expect(prepared.contentHash).toBe(await sha256Hex(encodeCsvText(SAMPLE_CSV)))
    expect(prepared.parsed?.headers).toEqual(['id', 'name', 'amount', 'date', 'email'])
    expect(prepared.parsed?.schema.map((column) => column.dataType)).toEqual([
      'number',
      'string',
      'number',
      'date',
      'string',
    ])
    expect(prepared.profile).toMatchObject({
      rowCount: 4,
      columnCount: 5,
      duplicateRowCount: 1,
      missingCells: 1,
    })
  })

  it('rejects invalid extensions, MIME types, and empty files without importing', async () => {
    const wrongExtension = await prepareCsvUpload(makeFile('sales.txt', SAMPLE_CSV))
    expect(wrongExtension.canImport).toBe(false)
    expect(wrongExtension.errors.join(' ')).toContain('.csv')

    const wrongMime = await prepareCsvUpload(makeFile('sales.csv', SAMPLE_CSV, 'image/png'))
    expect(wrongMime.canImport).toBe(false)
    expect(wrongMime.errors.join(' ')).toContain('Unsupported file type')

    const empty = await prepareCsvUpload(makeFile('empty.csv', ''))
    expect(empty.canImport).toBe(false)
    expect(empty.errors.join(' ')).toContain('empty')
  })

  it('surfaces CSV parse errors and warnings before submission', async () => {
    const malformed = await prepareCsvUpload(makeFile('bad.csv', 'a,b\n1,"oops\n'))
    expect(malformed.canImport).toBe(false)
    expect(malformed.errors.join(' ')).toContain('CSV syntax error')

    const headerOnly = await prepareCsvUpload(makeFile('header.csv', 'a,b\n'))
    expect(headerOnly.canImport).toBe(false)
    expect(headerOnly.errors.join(' ')).toContain('no data rows')

    const ragged = await prepareCsvUpload(makeFile('ragged.csv', 'a,b\n1\n2,3,4\n'))
    expect(ragged.canImport).toBe(true)
    expect(ragged.warnings).toHaveLength(2)
  })
})

describe('CSV upload and verified repair workflow', () => {
  it('uploads, scans, proposes repairs, verifies, publishes, rolls back, and archives', async () => {
    const { store, service } = setup()
    expect(await service.listDatasetSummaries()).toEqual([])

    const prepared = await prepareCsvUpload(makeFile('customers.csv', SAMPLE_CSV))
    expect(await service.findDuplicateByHash(prepared.contentHash as string)).toBeNull()

    const upload = await service.commitCsvUpload(prepared, {
      name: 'Customers',
      description: 'Customer master list',
      source: 'csv',
    })
    expect(upload.dataset.name).toBe('Customers')
    expect(upload.snapshot).toMatchObject({
      version: 1,
      kind: 'upload',
      rowCount: 4,
      contentHash: prepared.contentHash,
      storagePath: `blobs/${prepared.contentHash}.csv`,
      parentSnapshotId: null,
    })
    expect(upload.rules.map((rule) => rule.ruleType)).toEqual([
      'required_columns',
      'duplicate_rows',
      'schema_change',
    ])
    expect(upload.scan?.status).toBe('failed')
    expect(upload.scan?.summary.bySeverity.error).toBe(1)
    expect(upload.scanWarning).toBeNull()

    const uploadedAuditActions = store.auditEntries.map((entry) => entry.action)
    expect(uploadedAuditActions).toContain('dataset.created')
    expect(uploadedAuditActions).toContain('snapshot.uploaded')
    expect(uploadedAuditActions).toContain('scan.started')
    expect(uploadedAuditActions).toContain('scan.completed')

    // Duplicate dataset registration is prevented.
    await expect(
      service.commitCsvUpload(prepared, { name: 'Customers copy' }),
    ).rejects.toBeInstanceOf(DuplicateDatasetError)
    const duplicateError = await service.commitCsvUpload(prepared, { name: 'Customers copy' }).catch(
      (error: unknown) => error,
    )
    expect(duplicateError).toBeInstanceOf(DuplicateDatasetError)
    expect((duplicateError as DuplicateDatasetError).existingDataset.id).toBe(upload.dataset.id)
    expect(store.datasetsById.size).toBe(1)
    expect(store.snapshotsById.size).toBe(1)

    // Add a not_null rule then re-run validation.
    const notNullRule = await service.createRule({
      datasetId: upload.dataset.id,
      ruleType: 'not_null',
      columnName: 'email',
      config: {},
      severity: 'error',
    })
    expect(notNullRule.enabled).toBe(true)

    await expect(
      service.createRule({
        datasetId: upload.dataset.id,
        ruleType: 'not_null',
        columnName: 'email',
        config: {},
        severity: 'warning',
      }),
    ).rejects.toMatchObject({ code: 'duplicate_rule' })

    await expect(
      service.createRule({
        datasetId: upload.dataset.id,
        ruleType: 'column_type',
        columnName: 'missing_column',
        config: { expectedType: 'number' },
        severity: 'error',
      }),
    ).rejects.toMatchObject({ code: 'invalid_rule' })

    const scan = await service.runScan(upload.dataset.id)
    expect(scan.scanRun.status).toBe('failed')
    expect(scan.scanRun.snapshotId).toBe(upload.snapshot.id)
    expect(scan.scanRun.candidateHash).toBeNull()
    expect(scan.findings.map((finding) => finding.title).sort()).toEqual([
      'Duplicate rows detected',
      'Missing values in column "email"',
    ])

    // Disable the not_null rule, verify scan skips it, then re-enable.
    await service.updateRule(upload.dataset.id, notNullRule.id, { enabled: false })
    const scanWithoutRule = await service.runScan(upload.dataset.id)
    expect(scanWithoutRule.findings).toHaveLength(1)
    await service.updateRule(upload.dataset.id, notNullRule.id, { enabled: true })
    await service.runScan(upload.dataset.id)
    expect(store.auditEntries.some((entry) => entry.action === 'rule.updated')).toBe(true)

    const proposed = await service.generateRepairProposals(upload.dataset.id)
    expect(proposed.warnings).toEqual([])
    expect(proposed.created).toHaveLength(3)
    const proposals = await store.repos.proposals.listByDataset(upload.dataset.id)
    expect(proposals.map((proposal) => proposal.operations[0]?.type).sort()).toEqual([
      'normalize_date',
      'remove_exact_duplicates',
      'trim_whitespace',
    ])
    expect(proposals.every((proposal) => proposal.status === 'verified')).toBe(true)
    expect(proposals.every((proposal) => proposal.verificationScanRunId !== null)).toBe(true)

    // Generating again does not create duplicate proposals for the same base snapshot.
    const again = await service.generateRepairProposals(upload.dataset.id)
    expect(again.created).toEqual([])

    // Verification scan runs are recorded against the candidate hash, not a snapshot.
    const verificationScans = (await store.repos.scans.listByDataset(upload.dataset.id)).filter(
      (scanRun) => scanRun.candidateHash !== null,
    )
    expect(verificationScans).toHaveLength(3)
    expect(verificationScans.every((scanRun) => scanRun.snapshotId === null)).toBe(true)

    const trimProposal = proposals.find(
      (proposal) => proposal.operations[0]?.type === 'trim_whitespace',
    )
    const dateProposal = proposals.find(
      (proposal) => proposal.operations[0]?.type === 'normalize_date',
    )
    const dedupeProposal = proposals.find(
      (proposal) => proposal.operations[0]?.type === 'remove_exact_duplicates',
    )
    expect(trimProposal && dateProposal && dedupeProposal).toBeTruthy()

    // Reject one proposal: it cannot be approved or published.
    const rejected = await service.rejectProposal(dateProposal!.id)
    expect(rejected.status).toBe('rejected')
    await expect(service.approveProposal(dateProposal!.id)).rejects.toBeInstanceOf(WorkspaceError)

    // Approve and publish deduplication.
    const approved = await service.approveProposal(dedupeProposal!.id)
    expect(approved.status).toBe('approved')
    const published = await service.publishProposal(dedupeProposal!.id)
    expect(published.status).toBe('published')
    if (published.status !== 'published') throw new Error('expected publish')
    expect(published.snapshot).toMatchObject({
      version: 2,
      kind: 'publish',
      parentSnapshotId: upload.snapshot.id,
      rowCount: 3,
      contentHash: dedupeProposal!.candidateHash,
    })
    expect(published.proposal.status).toBe('published')
    expect(published.proposal.publishedSnapshotId).toBe(published.snapshot.id)

    // Original snapshot and blob remain untouched.
    expect(store.snapshotsById.get(upload.snapshot.id)).toEqual(upload.snapshot)
    expect(store.blobs.has(upload.snapshot.storagePath)).toBe(true)
    expect(store.blobs.has(published.snapshot.storagePath)).toBe(true)

    // Publishing marked the remaining open proposal stale.
    const trimAfterPublish = await store.repos.proposals.getById(trimProposal!.id)
    expect(trimAfterPublish?.status).toBe('stale')

    const postPublishScan = await service.runScan(upload.dataset.id)
    expect(postPublishScan.scanRun.snapshotId).toBe(published.snapshot.id)
    expect(postPublishScan.findings.map((finding) => finding.title)).toEqual([
      'Missing values in column "email"',
    ])

    // Workspace aggregates everything needed by the UI.
    const workspace = await service.loadWorkspace(upload.dataset.id)
    expect(workspace?.snapshots.map((snapshot) => snapshot.version)).toEqual([2, 1])
    expect(workspace?.latestSnapshot?.id).toBe(published.snapshot.id)
    expect(workspace?.profile?.rowCount).toBe(3)
    expect(workspace?.auditLogs.some((entry) => entry.action === 'snapshot.published')).toBe(true)
    expect(workspace?.auditLogs.some((entry) => entry.action === 'repair.verified')).toBe(true)
    expect(workspace?.auditLogs.some((entry) => entry.action === 'repair.approved')).toBe(true)
    expect(workspace?.auditLogs.some((entry) => entry.action === 'repair.rejected')).toBe(true)

    // Rollback appends a new snapshot instead of mutating history.
    const rollback = await service.rollbackDataset(upload.dataset.id, upload.snapshot.id)
    expect(rollback).toMatchObject({
      version: 3,
      kind: 'rollback',
      parentSnapshotId: published.snapshot.id,
      restoredFromSnapshotId: upload.snapshot.id,
      contentHash: upload.snapshot.contentHash,
    })

    // Delete archives the dataset while retaining immutable history.
    const archived = await service.archiveDataset(upload.dataset.id)
    expect(archived.archivedAt).not.toBeNull()
    expect(await service.listDatasetSummaries()).toEqual([])
    expect(await service.loadWorkspace(upload.dataset.id)).toBeNull()
    expect(store.snapshotsById.size).toBe(3)
    expect(store.auditEntries.some((entry) => entry.action === 'dataset.archived')).toBe(true)
  })

  it('rejects actions from invalid proposal states', async () => {
    const { store, service } = setup()
    const prepared = await prepareCsvUpload(makeFile('simple.csv', SAMPLE_CSV))
    const upload = await service.commitCsvUpload(prepared, { name: 'Simple' })

    const proposal = await store.repos.proposals.create({
      datasetId: upload.dataset.id,
      baseSnapshotId: upload.snapshot.id,
      operations: [{ type: 'trim_whitespace', column: 'name' }],
      candidateHash: 'a'.repeat(64),
    })
    await expect(service.approveProposal(proposal.id)).rejects.toMatchObject({
      code: 'invalid_state',
    })
    await expect(service.publishProposal(proposal.id)).rejects.toMatchObject({
      code: 'invalid_state',
    })
    await expect(
      service.rollbackDataset(upload.dataset.id, upload.snapshot.id),
    ).rejects.toThrow('already the latest version')
  })

  it('records failed verification and does not mark the proposal verified', async () => {
    const { store, service } = setup()
    const canonicalCsv = serializeCsv(
      ['id', 'name'],
      [
        { id: '1', name: 'Ada' },
        { id: '2', name: 'Bob' },
      ],
    )
    const prepared = await prepareCsvUpload(makeFile('plain.csv', canonicalCsv))
    const upload = await service.commitCsvUpload(prepared, { name: 'Plain' })
    expect(upload.scan?.status).toBe('passed')

    // A no-op trim operation produces identical candidate bytes, so verification must fail.
    const baseHash = prepared.contentHash as string
    const proposal = await store.repos.proposals.create({
      datasetId: upload.dataset.id,
      baseSnapshotId: upload.snapshot.id,
      operations: [{ type: 'trim_whitespace', column: 'name' }],
      candidateHash: baseHash,
    })
    const verified = await service.verifyProposal(proposal.id)
    expect(verified.outcome.verified).toBe(false)
    expect(verified.outcome.checks.find((check) => check.id === 'candidate-changed')?.passed).toBe(
      false,
    )
    expect(verified.proposal.status).toBe('proposed')
    expect(verified.proposal.verificationScanRunId).toBe(verified.scanRun.id)
    expect(store.auditEntries.some((entry) => entry.action === 'repair.verification_failed')).toBe(
      true,
    )
    await expect(service.approveProposal(proposal.id)).rejects.toMatchObject({
      code: 'invalid_state',
    })
  })
})

describe('upload failure recovery', () => {
  it('cleans up the stored blob and leaves no partial dataset when registration fails', async () => {
    const { store, service } = setup()
    const prepared = await prepareCsvUpload(makeFile('failure.csv', SAMPLE_CSV))
    store.failNextRegisterUpload = true
    await expect(
      service.commitCsvUpload(prepared, { name: 'Failure case' }),
    ).rejects.toThrow('Simulated database failure')
    expect(store.datasetsById.size).toBe(0)
    expect(store.snapshotsById.size).toBe(0)
    expect(store.blobs.size).toBe(0)
    expect(store.auditEntries).toHaveLength(0)

    const retry = await service.commitCsvUpload(prepared, { name: 'Failure case' })
    expect(retry.dataset.name).toBe('Failure case')
    expect(store.snapshotsById.size).toBe(1)
    expect(store.blobs.has(`blobs/${prepared.contentHash}.csv`)).toBe(true)
  })

  it('does not create database records when storage upload fails', async () => {
    const { store, service } = setup()
    const prepared = await prepareCsvUpload(makeFile('storage.csv', SAMPLE_CSV))
    store.failNextBlobPut = true
    await expect(service.commitCsvUpload(prepared, { name: 'Storage failure' })).rejects.toThrow(
      'Simulated storage upload failure',
    )
    expect(store.datasetsById.size).toBe(0)
    expect(store.snapshotsById.size).toBe(0)
    expect(store.blobs.size).toBe(0)
  })

  it('validates dataset metadata before uploading', async () => {
    const { store, service } = setup()
    const prepared = await prepareCsvUpload(makeFile('meta.csv', SAMPLE_CSV))
    await expect(service.commitCsvUpload(prepared, { name: '   ' })).rejects.toMatchObject({
      code: 'invalid_name',
    })
    expect(store.blobPutCount).toBe(0)
    const invalid = { ...prepared, canImport: false, errors: ['broken'] }
    await expect(service.commitCsvUpload(invalid, { name: 'Broken' })).rejects.toMatchObject({
      code: 'invalid_csv',
    })
  })
})
