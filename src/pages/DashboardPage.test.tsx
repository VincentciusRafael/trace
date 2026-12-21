import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatasetSummary } from '@/services/workspace'
import { DashboardPage } from './DashboardPage'

const listDatasetSummaries = vi.fn<() => Promise<DatasetSummary[]>>()

vi.mock('@/services/supabase/client', () => ({
  isSupabaseConfigured: true,
}))

vi.mock('@/services', () => ({
  getWorkspaceService: () => ({ listDatasetSummaries }),
}))

function renderDashboard() {
  return render(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  )
}

describe('DashboardPage', () => {
  beforeEach(() => {
    listDatasetSummaries.mockReset()
  })

  it('renders the datasets workspace heading', async () => {
    listDatasetSummaries.mockResolvedValue([])
    renderDashboard()

    expect(
      screen.getByRole('heading', { level: 1, name: 'Datasets' }),
    ).toBeInTheDocument()
    await waitFor(() => expect(listDatasetSummaries).toHaveBeenCalled())
  })

  it('shows an empty state before any dataset exists', async () => {
    listDatasetSummaries.mockResolvedValue([])
    renderDashboard()

    expect(await screen.findByText('No datasets yet')).toBeInTheDocument()
  })

  it('lists dataset summaries with scan status and findings', async () => {
    listDatasetSummaries.mockResolvedValue([
      {
        dataset: {
          id: 'dataset-1',
          name: 'Customers',
          description: 'Customer master list',
          source: 'csv',
          createdAt: '2026-01-01T00:00:00.000Z',
          archivedAt: null,
        },
        snapshotCount: 2,
        latestSnapshot: {
          id: 'snapshot-2',
          datasetId: 'dataset-1',
          parentSnapshotId: 'snapshot-1',
          restoredFromSnapshotId: null,
          version: 2,
          kind: 'publish',
          contentHash: 'a'.repeat(64),
          storagePath: `blobs/${'a'.repeat(64)}.csv`,
          rowCount: 3,
          columnSchema: [
            { name: 'id', dataType: 'number', nullable: false },
            { name: 'email', dataType: 'string', nullable: true },
          ],
          createdAt: '2026-01-02T00:00:00.000Z',
        },
        latestScan: {
          id: 'scan-1',
          datasetId: 'dataset-1',
          snapshotId: 'snapshot-2',
          candidateHash: null,
          rulesetVersion: 1,
          status: 'failed',
          startedAt: '2026-01-02T00:00:00.000Z',
          completedAt: '2026-01-02T00:00:01.000Z',
          rowCount: 3,
          rulesEvaluated: 3,
          rulesPassed: 2,
          rulesFailed: 1,
          summary: { bySeverity: { error: 1, warning: 0, info: 0 } },
        },
        errorFindings: 1,
        warningFindings: 0,
      },
    ])
    renderDashboard()

    expect(await screen.findByRole('link', { name: 'Customers' })).toHaveAttribute(
      'href',
      '/datasets/dataset-1',
    )
    expect(screen.getByText('2 snapshots')).toBeInTheDocument()
    expect(screen.getByText('Latest scan failed')).toBeInTheDocument()
    expect(screen.getByText('1 error')).toBeInTheDocument()
  })

  it('shows an error state with retry when loading fails', async () => {
    listDatasetSummaries.mockRejectedValueOnce(new Error('network down'))
    renderDashboard()

    expect(await screen.findByText('network down')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })
})
