import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DashboardCharts } from './DashboardCharts'

describe('DashboardCharts states', () => {
  it('shows an empty message in every card', () => {
    render(<DashboardCharts summaries={[]} />)
    expect(screen.getAllByText('No data yet. Upload a CSV to start.')).toHaveLength(6)
  })
  it('shows loading placeholders', () => {
    render(<DashboardCharts summaries={[]} loading />)
    expect(screen.getAllByRole('status')).toHaveLength(6)
  })
  it('shows an error message', () => {
    render(<DashboardCharts summaries={[]} failed />)
    expect(screen.getAllByText(/could not be loaded/)).toHaveLength(6)
  })
})
