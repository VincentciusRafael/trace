// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { ColumnSchema, DataRow, RepairOperation } from '@/types/domain'
import {
  applyRepairOperations,
  buildRepairCandidate,
  buildRepairPreview,
  checkRepairPostcondition,
  detectRepairOpportunities,
} from './repair'
import { evaluateVerification } from './verification'

const schema: ColumnSchema[] = [
  { name: 'id', dataType: 'number', nullable: false },
  { name: 'name', dataType: 'string', nullable: false },
  { name: 'date', dataType: 'date', nullable: false },
]

const rows: DataRow[] = [
  { id: '1', name: ' Ada ', date: '2024/1/5' },
  { id: '2', name: 'Grace', date: '2024-01-06' },
  { id: '1', name: ' Ada ', date: '2024/1/5' },
]

describe('repair engine', () => {
  it('detects allowlisted repair opportunities in deterministic order', () => {
    expect(detectRepairOpportunities(rows, schema)).toEqual([
      { type: 'trim_whitespace', column: 'name' },
      { type: 'normalize_date', column: 'date' },
      { type: 'remove_exact_duplicates' },
    ])
  })

  it('applies operations without mutating original rows and reports row changes', () => {
    const operations: RepairOperation[] = [
      { type: 'trim_whitespace', column: 'name' },
      { type: 'normalize_date', column: 'date' },
      { type: 'remove_exact_duplicates' },
    ]
    const before = JSON.stringify(rows)
    const repaired = applyRepairOperations(rows, schema, operations)
    expect(JSON.stringify(rows)).toBe(before)
    expect(repaired).toEqual([
      { id: '1', name: 'Ada', date: '2024-01-05' },
      { id: '2', name: 'Grace', date: '2024-01-06' },
    ])

    const preview = buildRepairPreview(rows, schema, operations)
    expect(preview.rowCountBefore).toBe(3)
    expect(preview.rowCountAfter).toBe(2)
    expect(preview.rowCountDelta).toBe(-1)
    expect(preview.removedRowNumbers).toEqual([3])
    expect(preview.cellChanges).toEqual([
      { rowNumber: 1, column: 'name', original: ' Ada ', proposed: 'Ada' },
      { rowNumber: 1, column: 'date', original: '2024/1/5', proposed: '2024-01-05' },
    ])
  })

  it('checks operation postconditions and candidate schema', () => {
    const candidate = buildRepairCandidate(rows, schema, [
      { type: 'trim_whitespace', column: 'name' },
      { type: 'normalize_date', column: 'date' },
      { type: 'remove_exact_duplicates' },
    ])
    expect(candidate.rows).toHaveLength(2)
    expect(candidate.schema).toEqual(schema)
    for (const operation of candidate.preview.operations) {
      expect(checkRepairPostcondition(candidate.rows, candidate.schema, operation).passed).toBe(true)
    }
    const unnormalized = buildRepairCandidate(rows, schema, [{ type: 'trim_whitespace', column: 'name' }])
    expect(
      checkRepairPostcondition(unnormalized.rows, unnormalized.schema, {
        type: 'normalize_date',
        column: 'date',
      }).passed,
    ).toBe(false)
  })

  it('marks verification passed only when all deterministic criteria pass', () => {
    const operations: RepairOperation[] = [
      { type: 'trim_whitespace', column: 'name' },
      { type: 'normalize_date', column: 'date' },
      { type: 'remove_exact_duplicates' },
    ]
    const candidate = buildRepairCandidate(rows, schema, operations)

    const passed = evaluateVerification({
      baseHash: 'a'.repeat(64),
      candidateHash: 'b'.repeat(64),
      operations,
      candidateRows: candidate.rows,
      candidateSchema: candidate.schema,
      baselineFindings: [{ ruleId: 'dupes', severity: 'warning' }],
      candidateFindings: [],
    })
    expect(passed.verified).toBe(true)
    expect(passed.checks.every((check) => check.passed)).toBe(true)

    const unchanged = evaluateVerification({
      baseHash: 'a'.repeat(64),
      candidateHash: 'a'.repeat(64),
      operations,
      candidateRows: candidate.rows,
      candidateSchema: candidate.schema,
      baselineFindings: [],
      candidateFindings: [],
    })
    expect(unchanged.verified).toBe(false)
    expect(unchanged.checks.find((check) => check.id === 'candidate-changed')?.passed).toBe(false)

    const regression = evaluateVerification({
      baseHash: 'a'.repeat(64),
      candidateHash: 'b'.repeat(64),
      operations,
      candidateRows: candidate.rows,
      candidateSchema: candidate.schema,
      baselineFindings: [],
      candidateFindings: [{ ruleId: 'required', severity: 'error' }],
    })
    expect(regression.verified).toBe(false)
    expect(regression.checks.find((check) => check.id === 'no-new-errors')?.passed).toBe(false)

    const failedPostcondition = evaluateVerification({
      baseHash: 'a'.repeat(64),
      candidateHash: 'b'.repeat(64),
      operations,
      candidateRows: rows,
      candidateSchema: schema,
      baselineFindings: [],
      candidateFindings: [],
    })
    expect(failedPostcondition.verified).toBe(false)
  })
})
