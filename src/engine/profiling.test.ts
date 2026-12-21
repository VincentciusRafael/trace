// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { ColumnSchema, DataRow } from '@/types/domain'
import { profileDataset } from './profiling'

const schema: ColumnSchema[] = [
  { name: 'id', dataType: 'number', nullable: false },
  { name: 'name', dataType: 'string', nullable: true },
  { name: 'amount', dataType: 'number', nullable: true },
  { name: 'active', dataType: 'boolean', nullable: false },
  { name: 'date', dataType: 'date', nullable: false },
]

const rows: DataRow[] = [
  { id: '1', name: 'Ada', amount: '10', active: 'true', date: '2024-01-01' },
  { id: '2', name: 'Grace', amount: '20', active: 'false', date: '2024-01-02' },
  { id: '3', name: '', amount: '30', active: 'true', date: '2024-01-03' },
  { id: '1', name: 'Ada', amount: '10', active: 'true', date: '2024-01-01' },
  { id: '4', name: '  ', amount: null, active: 'false', date: '2024-01-05' },
]

describe('profileDataset', () => {
  it('computes missing values, duplicates, unique counts, and numeric statistics', () => {
    const profile = profileDataset(rows, schema)

    expect(profile.rowCount).toBe(5)
    expect(profile.columnCount).toBe(5)
    expect(profile.totalCells).toBe(25)
    expect(profile.missingCells).toBe(3)
    expect(profile.completenessRate).toBeCloseTo(22 / 25)
    expect(profile.completeRows).toBe(3)
    expect(profile.incompleteRows).toBe(2)
    expect(profile.uniqueRowCount).toBe(4)
    expect(profile.duplicateRowCount).toBe(1)
    expect(profile.duplicateGroupCount).toBe(1)
    expect(profile.schemaConsistency.consistent).toBe(true)

    const idColumn = profile.columns.find((column) => column.name === 'id')
    expect(idColumn).toMatchObject({
      dataType: 'number',
      presentCount: 5,
      missingCount: 0,
      uniqueCount: 4,
      missingRate: 0,
    })

    const nameColumn = profile.columns.find((column) => column.name === 'name')
    expect(nameColumn).toMatchObject({ presentCount: 3, missingCount: 2, uniqueCount: 2 })
    expect(nameColumn?.missingRate).toBeCloseTo(0.4)

    const amountColumn = profile.columns.find((column) => column.name === 'amount')
    expect(amountColumn?.missingCount).toBe(1)
    expect(amountColumn?.numeric).toEqual({
      count: 4,
      min: 10,
      max: 30,
      sum: 70,
      mean: 17.5,
      median: 15,
    })
  })

  it('is deterministic for identical input', () => {
    expect(JSON.stringify(profileDataset(rows, schema))).toBe(
      JSON.stringify(profileDataset(rows, schema)),
    )
  })

  it('reports schema inconsistencies when rows do not match the schema', () => {
    const inconsistent = profileDataset(
      [{ id: '1', extra: 'x' }, { id: '2', name: 'ok' }],
      [
        { name: 'id', dataType: 'number', nullable: false },
        { name: 'name', dataType: 'string', nullable: true },
      ],
    )
    expect(inconsistent.schemaConsistency.consistent).toBe(false)
    expect(inconsistent.schemaConsistency.issues.join(' ')).toContain('unexpected column "extra"')
    expect(inconsistent.schemaConsistency.issues.join(' ')).toContain('missing expected column "name"')
  })

  it('handles empty rows without dividing by zero', () => {
    const profile = profileDataset([], schema)
    expect(profile.rowCount).toBe(0)
    expect(profile.completenessRate).toBe(1)
    expect(profile.duplicateRowCount).toBe(0)
    expect(profile.columns.every((column) => column.missingRate === 0)).toBe(true)
  })
})
