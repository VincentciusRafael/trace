import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { DashboardPage } from './DashboardPage'

vi.mock('@/services/supabase/client', () => ({ isSupabaseConfigured: true }))
vi.mock('@/services', () => ({
  getWorkspaceService: () => ({ listDatasetSummaries: async () => [] }),
}))

describe('CSV upload popup', () => {
  it('opens from the dashboard button and closes with Cancel', async () => {
    render(<MemoryRouter><DashboardPage /></MemoryRouter>)
    await screen.findByText('No datasets yet')
    fireEvent.click(screen.getByRole('button', { name: 'Upload CSV' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Browse file' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
