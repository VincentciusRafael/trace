import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Dataset, RuleType, ScanRun, Snapshot, ValidationRule } from '@/types/domain'
import type { PreparedCsvUpload, UploadCommitResult } from '@/services/workspace'
import { UploadPage } from './UploadPage'

const mocks = vi.hoisted(() => ({
  findDuplicateByHash: vi.fn(),
  commitCsvUpload: vi.fn(),
}))

vi.mock('@/services/supabase/client', () => ({
  isSupabaseConfigured: true,
}))

vi.mock('@/services', () => ({
  getWorkspaceService: () => ({
    findDuplicateByHash: mocks.findDuplicateByHash,
    commitCsvUpload: mocks.commitCsvUpload,
  }),
}))

const SAMPLE_CSV = [
  'id,name,amount,date,email',
  '1, Ada ,10,2024/1/5,ada@example.com',
  '2,Bob,20,2024-01-06,',
  '3,Cy,30,2024/1/7,cy@example.com',
  '1, Ada ,10,2024/1/5,ada@example.com',
].join('\n')

function csvFile(name = 'sales.csv', content = SAMPLE_CSV, type = 'text/csv'): File {
  const bytes = new TextEncoder().encode(content)
  const file = new File([bytes], name, { type })
  if (typeof file.arrayBuffer !== 'function') {
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => bytes.slice().buffer,
    })
  }
  return file
}

function uploadFile(file: File) {
  const input = screen.getByLabelText('CSV file')
  fireEvent.change(input, { target: { files: [file] } })
}

function renderUploadPage() {
  return render(
    <MemoryRouter initialEntries={['/upload']}>
      <UploadPage />
    </MemoryRouter>,
  )
}

function makeDataset(id = 'dataset-1', name = 'Sales'): Dataset {
  return {
    id,
    name,
    description: '',
    source: 'csv',
    createdAt: '2026-01-01T00:00:00.000Z',
    archivedAt: null,
  }
}

function makeSnapshot(datasetId = 'dataset-1'): Snapshot {
  const hash = 'a'.repeat(64)
  return {
    id: 'snapshot-1',
    datasetId,
    parentSnapshotId: null,
    restoredFromSnapshotId: null,
    version: 1,
    kind: 'upload',
    contentHash: hash,
    storagePath: `blobs/${hash}.csv`,
    rowCount: 4,
    columnSchema: [
      { name: 'id', dataType: 'number', nullable: false },
      { name: 'name', dataType: 'string', nullable: false },
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

function makeRule(id: string, ruleType: RuleType): ValidationRule {
  return {
    id,
    datasetId: 'dataset-1',
    ruleType,
    columnName: null,
    config: {},
    severity: 'error',
    enabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

function makeScan(): ScanRun {
  return {
    id: 'scan-1',
    datasetId: 'dataset-1',
    snapshotId: 'snapshot-1',
    candidateHash: null,
    rulesetVersion: 1,
    status: 'passed',
    startedAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:00:01.000Z',
    rowCount: 4,
    rulesEvaluated: 3,
    rulesPassed: 3,
    rulesFailed: 0,
    summary: { bySeverity: { error: 0, warning: 0, info: 0 } },
  }
}

describe('UploadPage', () => {
  beforeEach(() => {
    mocks.findDuplicateByHash.mockReset()
    mocks.commitCsvUpload.mockReset()
  })

  it('parses a CSV locally, previews schema and data, and commits the import', async () => {
    const user = userEvent.setup()
    mocks.findDuplicateByHash.mockResolvedValue(null)
    const result: UploadCommitResult = {
      dataset: makeDataset(),
      snapshot: makeSnapshot(),
      rules: [
        makeRule('rule-1', 'required_columns'),
        makeRule('rule-2', 'duplicate_rows'),
        makeRule('rule-3', 'schema_change'),
      ],
      scan: makeScan(),
      scanWarning: null,
    }
    mocks.commitCsvUpload.mockImplementation(
      async (
        _prepared: PreparedCsvUpload,
        _input: { name: string; description?: string; source?: string },
        onProgress?: (stage: 'storing' | 'registering' | 'scanning' | 'done') => void,
      ) => {
        onProgress?.('storing')
        onProgress?.('scanning')
        return result
      },
    )

    renderUploadPage()
    uploadFile(csvFile())

    expect(await screen.findByText('Ready to import')).toBeInTheDocument()
    expect(await screen.findByText('Detected schema')).toBeInTheDocument()
    expect(screen.getByText('Data preview (first 4 of 4 rows)')).toBeInTheDocument()
    expect(screen.getByText('Duplicate rows')).toBeInTheDocument()
    expect(screen.getByLabelText(/Dataset name/)).toHaveValue('sales')
    await waitFor(() =>
      expect(mocks.findDuplicateByHash).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]{64}$/)),
    )

    const importButton = screen.getByRole('button', { name: 'Import dataset' })
    expect(importButton).toBeEnabled()
    await user.click(importButton)

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Dataset registered' }),
    ).toBeInTheDocument()
    expect(mocks.commitCsvUpload).toHaveBeenCalledTimes(1)
    const [prepared, input] = mocks.commitCsvUpload.mock.calls[0] as [
      PreparedCsvUpload,
      { name: string; description: string; source: string },
    ]
    expect(prepared.canImport).toBe(true)
    expect(prepared.parsed?.headers).toEqual(['id', 'name', 'amount', 'date', 'email'])
    expect(prepared.profile?.duplicateRowCount).toBe(1)
    expect(input).toEqual({ name: 'sales', description: '', source: 'csv' })
    expect(screen.getByRole('link', { name: 'Open dataset workspace' })).toHaveAttribute(
      'href',
      '/datasets/dataset-1',
    )
    expect(screen.getByText('Initial scan passed')).toBeInTheDocument()
  })

  it('disables import and links to the existing dataset for duplicate content', async () => {
    mocks.findDuplicateByHash.mockResolvedValue({
      dataset: makeDataset('dataset-existing', 'Existing data'),
      snapshot: makeSnapshot('dataset-existing'),
    })
    renderUploadPage()
    uploadFile(csvFile())

    expect(await screen.findByText('Duplicate CSV detected')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Existing data' })).toHaveAttribute(
      'href',
      '/datasets/dataset-existing',
    )
    expect(screen.getByRole('button', { name: 'Import dataset' })).toBeDisabled()
  })

  it('shows blocking errors for invalid files without checking for duplicates', async () => {
    mocks.findDuplicateByHash.mockResolvedValue(null)
    renderUploadPage()
    uploadFile(csvFile('notes.txt'))

    expect(await screen.findByText('This file has blocking errors')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Import dataset' })).toBeDisabled()
    expect(mocks.findDuplicateByHash).not.toHaveBeenCalled()
  })

  it('shows parse errors for empty or malformed CSV files', async () => {
    mocks.findDuplicateByHash.mockResolvedValue(null)
    renderUploadPage()
    uploadFile(csvFile('empty.csv', ''))
    expect(await screen.findByText('This file has blocking errors')).toBeInTheDocument()
    expect(
      await screen.findByText(
        'The file is empty (0 bytes). Add a header row and at least one data row.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Import dataset' })).toBeDisabled()

    uploadFile(csvFile('broken.csv', 'a,b\n1,"unclosed\n'))
    expect(await screen.findByText(/CSV syntax error/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Import dataset' })).toBeDisabled()
  })
})
