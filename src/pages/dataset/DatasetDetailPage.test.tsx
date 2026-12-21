import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { InMemoryWorkspace } from '@/test/inMemoryRepositories'
import {
  createWorkspaceService,
  prepareCsvUpload,
  type CsvUploadFile,
  type WorkspaceService,
} from '@/services/workspace'
import { DatasetDetailPage } from './DatasetDetailPage'

const holder = vi.hoisted(() => ({
  current: null as Record<string, unknown> | null,
}))

vi.mock('@/services/supabase/client', () => ({
  isSupabaseConfigured: true,
}))

vi.mock('@/services', () => ({
  getWorkspaceService: () => holder.current,
}))

const SAMPLE_CSV = [
  'id,name,amount,date,email',
  '1, Ada ,10,2024/1/5,ada@example.com',
  '2,Bob,20,2024-01-06,',
  '3,Cy,30,2024/1/7,cy@example.com',
  '1, Ada ,10,2024/1/5,ada@example.com',
].join('\n')

function makeFile(name: string, content: string): CsvUploadFile {
  const bytes = new TextEncoder().encode(content)
  return {
    name,
    size: bytes.byteLength,
    type: 'text/csv',
    arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer,
  }
}

async function setupWorkspace() {
  const store = new InMemoryWorkspace()
  const service: WorkspaceService = createWorkspaceService(store.repos)
  const prepared = await prepareCsvUpload(makeFile('customers.csv', SAMPLE_CSV))
  const upload = await service.commitCsvUpload(prepared, {
    name: 'Customers',
    description: 'Customer master list',
    source: 'csv',
  })
  await service.createRule({
    datasetId: upload.dataset.id,
    ruleType: 'not_null',
    columnName: 'email',
    config: {},
    severity: 'error',
  })
  await service.runScan(upload.dataset.id)
  holder.current = service as unknown as Record<string, unknown>
  return { store, service, upload, datasetId: upload.dataset.id }
}

function renderDetail(datasetId: string) {
  return render(
    <MemoryRouter initialEntries={[`/datasets/${datasetId}`]}>
      <Routes>
        <Route path="/" element={<div>Home dashboard</div>} />
        <Route path="/datasets/:datasetId" element={<DatasetDetailPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('DatasetDetailPage', () => {
  beforeEach(() => {
    holder.current = null
  })

  it('runs the full review, repair publish, rollback, audit, and delete workflow', async () => {
    const user = userEvent.setup()
    const { store, upload, datasetId } = await setupWorkspace()
    renderDetail(datasetId)

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Customers' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Deterministic quality profile')).toBeInTheDocument()
    expect(screen.getByText('Schema consistent')).toBeInTheDocument()

    // Validation tab: latest scan findings and evidence load automatically.
    await user.click(screen.getByRole('tab', { name: 'Validation' }))
    expect(await screen.findByText(/Missing values in column "email"/)).toBeInTheDocument()
    expect(screen.getByText('Duplicate rows detected')).toBeInTheDocument()
    expect(screen.getAllByText('Evidence values').length).toBeGreaterThan(0)

    // Running a new scan records a new scan run and shows its findings.
    const scansBefore = store.scansById.size
    await user.click(screen.getByRole('button', { name: 'Run validation scan' }))
    await waitFor(() => expect(store.scansById.size).toBe(scansBefore + 1))
    expect(await screen.findByText(/Missing values in column "email"/)).toBeInTheDocument()

    // Repairs tab: generate proposals, inspect side-by-side diff, approve and publish.
    await user.click(screen.getByRole('tab', { name: 'Repairs' }))
    await user.click(screen.getByRole('button', { name: 'Generate repair proposals' }))
    expect(await screen.findAllByText('Original vs proposed values')).toHaveLength(3)
    await waitFor(() => expect(screen.getAllByText('Original value')).toHaveLength(2))
    expect(screen.getAllByText('Proposed value')).toHaveLength(2)
    expect(screen.getByText('Rows removed by exact deduplication')).toBeInTheDocument()
    expect(screen.getByText('Row 4')).toBeInTheDocument()
    expect(
      screen.getAllByText(/Trim leading and trailing whitespace in "name"/).length,
    ).toBeGreaterThan(0)
    expect(store.proposalsById.size).toBe(3)

    const approveButton = await screen.findByRole('button', {
      name: /Approve proposal: Remove exact duplicate rows/,
    })
    expect(approveButton).toBeEnabled()
    await user.click(approveButton)

    const publishButton = await screen.findByRole('button', {
      name: /Publish proposal: Remove exact duplicate rows/,
    })
    await user.click(publishButton)
    expect(await screen.findByText(/Published as immutable snapshot v2/)).toBeInTheDocument()
    expect(store.snapshotsById.size).toBe(2)
    const headAfterPublish = [...store.snapshotsById.values()].find(
      (snapshot) => snapshot.version === 2,
    )
    expect(headAfterPublish?.kind).toBe('publish')

    // Snapshots tab: history, rollback confirmation, and appended rollback snapshot.
    await user.click(screen.getByRole('tab', { name: 'Snapshots' }))
    expect(screen.getByText('Immutable snapshot history')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Roll back to snapshot v1' }))
    const rollbackDialog = screen.getByRole('dialog')
    expect(within(rollbackDialog).getByText('Roll back to snapshot v1?')).toBeInTheDocument()
    await user.click(within(rollbackDialog).getByRole('button', { name: /Roll back to v1/ }))
    expect(
      await screen.findByText(/Rolled back to v1 by appending immutable snapshot v3/),
    ).toBeInTheDocument()
    expect(store.snapshotsById.size).toBe(3)
    const headAfterRollback = [...store.snapshotsById.values()].find(
      (snapshot) => snapshot.version === 3,
    )
    expect(headAfterRollback).toMatchObject({
      kind: 'rollback',
      restoredFromSnapshotId: upload.snapshot.id,
      contentHash: upload.snapshot.contentHash,
    })

    // Activity tab: append-only audit trail includes all major transitions.
    await user.click(screen.getByRole('tab', { name: 'Activity' }))
    expect(screen.getByText('Audit trail')).toBeInTheDocument()
    expect(screen.getAllByText('Snapshot published').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Dataset rolled back').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Repair approved').length).toBeGreaterThan(0)

    // Delete dataset: confirmation archives the dataset and returns to the dashboard.
    await user.click(screen.getByRole('button', { name: 'Delete dataset' }))
    const deleteDialog = screen.getByRole('dialog')
    expect(within(deleteDialog).getByText('Delete this dataset?')).toBeInTheDocument()
    expect(within(deleteDialog).getByText(/immutable snapshot/)).toBeInTheDocument()
    await user.click(within(deleteDialog).getByRole('button', { name: 'Delete dataset' }))
    expect(await screen.findByText('Home dashboard')).toBeInTheDocument()
    expect(store.datasetsById.get(datasetId)?.archivedAt).not.toBeNull()
    expect(store.snapshotsById.size).toBe(3)
  })

  it('creates, validates, toggles, and changes severity of validation rules', async () => {
    const user = userEvent.setup()
    const { store, datasetId } = await setupWorkspace()
    renderDetail(datasetId)
    await screen.findByRole('heading', { level: 1, name: 'Customers' })

    await user.click(screen.getByRole('tab', { name: 'Validation' }))
    await screen.findByText('Validation rules')

    // Add a unique_key rule.
    const rulesBefore = store.rulesById.size
    await user.selectOptions(screen.getByLabelText('Rule type'), 'unique_key')
    await user.selectOptions(screen.getByLabelText('Target column'), 'id')
    await user.click(screen.getByRole('button', { name: 'Add rule' }))
    await waitFor(() => expect(store.rulesById.size).toBe(rulesBefore + 1))
    expect(screen.getByRole('rowheader', { name: /Unique key/ })).toBeInTheDocument()

    // Adding the same rule again surfaces the service validation error.
    await user.selectOptions(screen.getByLabelText('Rule type'), 'unique_key')
    await user.selectOptions(screen.getByLabelText('Target column'), 'id')
    await user.click(screen.getByRole('button', { name: 'Add rule' }))
    expect(await screen.findByText('Rule not created')).toBeInTheDocument()
    expect(screen.getByText(/already exists/)).toBeInTheDocument()

    // Select a different rule type first, since selecting a new type resets the form.
    await user.selectOptions(screen.getByLabelText('Rule type'), 'column_type')
    await user.selectOptions(screen.getByLabelText('Target column'), 'amount')
    await user.selectOptions(screen.getByLabelText('Expected type'), 'number')
    await user.click(screen.getByRole('button', { name: 'Add rule' }))
    await waitFor(() => expect(store.rulesById.size).toBe(rulesBefore + 2))
    expect(screen.getByText(/Expects number values/)).toBeInTheDocument()

    // Disable the most recently created rule and change a severity.
    const newestRule = [...store.rulesById.values()].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
    )[0]
    if (!newestRule) throw new Error('Expected the created rule to exist')
    const row = screen.getByLabelText(/Severity for Column type on amount/).closest('tr')
    if (!row) throw new Error('Expected the rule row to exist')
    await user.selectOptions(
      within(row).getByLabelText(/Severity for Column type on amount/),
      'warning',
    )
    await waitFor(() => expect(store.rulesById.get(newestRule.id)?.severity).toBe('warning'))

    const disableButton = within(row).getByRole('button', { name: 'Disable' })
    await user.click(disableButton)
    await waitFor(() => expect(store.rulesById.get(newestRule.id)?.enabled).toBe(false))
    expect(within(row).getByRole('button', { name: 'Enable' })).toBeInTheDocument()
  })

  it('shows a not-found state for unknown or deleted datasets', async () => {
    const store = new InMemoryWorkspace()
    holder.current = createWorkspaceService(store.repos) as unknown as Record<string, unknown>
    renderDetail('missing-dataset')

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Dataset not found' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Dataset unavailable')).toBeInTheDocument()
  })
})
