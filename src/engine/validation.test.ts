// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { ColumnSchema, DataRow, ValidationRule } from '@/types/domain'
import { evaluateRules } from './validation'

function rule(overrides: Partial<ValidationRule> & Pick<ValidationRule, 'ruleType'>): ValidationRule {
  return {
    id: `rule-${overrides.ruleType}-${overrides.columnName ?? 'all'}`,
    datasetId: 'dataset-1',
    columnName: null,
    config: {},
    severity: 'error',
    enabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

const schema: ColumnSchema[] = [
  { name: 'id', dataType: 'number', nullable: false },
  { name: 'email', dataType: 'string', nullable: true },
  { name: 'amount', dataType: 'number', nullable: true },
]

const rows: DataRow[] = [
  { id: '1', email: 'a@example.com', amount: '10' },
  { id: '2', email: 'b@example.com', amount: 'abc' },
  { id: '2', email: 'b@example.com', amount: 'abc' },
  { id: '3', email: null, amount: '  ' },
]

describe('validation engine', () => {
  it('skips disabled rules and counts evaluated/passed/failed rules', () => {
    const result = evaluateRules({
      rules: [
        rule({ ruleType: 'required_columns', config: { columns: ['id', 'email', 'amount'] } }),
        rule({ ruleType: 'not_null', columnName: 'id', enabled: false }),
      ],
      rows,
      schema,
    })
    expect(result.rulesEvaluated).toBe(1)
    expect(result.rulesPassed).toBe(1)
    expect(result.rulesFailed).toBe(0)
    expect(result.findings).toEqual([])
  })

  it('detects missing required columns', () => {
    const result = evaluateRules({
      rules: [rule({ ruleType: 'required_columns', config: { columns: ['id', 'phone'] } })],
      rows,
      schema,
    })
    expect(result.rulesFailed).toBe(1)
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]).toMatchObject({
      title: 'Missing required column "phone"',
      affectedRowCount: 0,
      severity: 'error',
    })
    expect(result.findings[0]?.evidence.column).toBe('phone')
  })

  it('validates column_type and includes sample rows with evidence', () => {
    const result = evaluateRules({
      rules: [
        rule({
          ruleType: 'column_type',
          columnName: 'amount',
          config: { expectedType: 'number' },
          severity: 'warning',
        }),
      ],
      rows,
      schema,
    })
    expect(result.rulesFailed).toBe(1)
    expect(result.bySeverity).toEqual({ error: 0, warning: 1, info: 0 })
    const finding = result.findings[0]
    expect(finding?.affectedRowCount).toBe(2)
    expect(finding?.evidence.column).toBe('amount')
    expect(finding?.evidence.expected).toBe('number')
    expect(finding?.evidence.sampleRows.map((sample) => sample.rowNumber)).toEqual([2, 3])
    expect(finding?.evidence.sampleRows[0]?.values.amount).toBe('abc')
  })

  it('validates not_null including empty strings and whitespace-only cells', () => {
    const result = evaluateRules({
      rules: [
        rule({ ruleType: 'not_null', columnName: 'email' }),
        rule({ ruleType: 'not_null', columnName: 'amount' }),
      ],
      rows,
      schema,
    })
    expect(result.rulesFailed).toBe(2)
    const emailFinding = result.findings.find((finding) => finding.evidence.column === 'email')
    expect(emailFinding?.affectedRowCount).toBe(1)
    expect(emailFinding?.evidence.sampleRows[0]?.rowNumber).toBe(4)
    const amountFinding = result.findings.find((finding) => finding.evidence.column === 'amount')
    expect(amountFinding?.affectedRowCount).toBe(1)
    expect(amountFinding?.evidence.sampleRows[0]?.rowNumber).toBe(4)
  })

  it('detects duplicate rows deterministically', () => {
    const result = evaluateRules({
      rules: [rule({ ruleType: 'duplicate_rows' })],
      rows,
      schema,
    })
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]?.affectedRowCount).toBe(1)
    expect(result.findings[0]?.evidence.sampleRows.map((sample) => sample.rowNumber)).toEqual([2, 3])
  })

  it('detects duplicate unique keys while ignoring rows with missing key values', () => {
    const result = evaluateRules({
      rules: [rule({ ruleType: 'unique_key', columnName: 'email' })],
      rows,
      schema,
    })
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]?.affectedRowCount).toBe(1)
    expect(result.findings[0]?.evidence.column).toBe('email')
    expect(result.findings[0]?.evidence.sampleRows.map((sample) => sample.rowNumber)).toEqual([2, 3])
  })

  it('validates schema_change against the previous snapshot and honors allowances', () => {
    const previousSchema: ColumnSchema[] = [
      { name: 'id', dataType: 'number', nullable: false },
      { name: 'email', dataType: 'string', nullable: true },
      { name: 'amount', dataType: 'string', nullable: true },
      { name: 'legacy', dataType: 'string', nullable: true },
    ]
    const result = evaluateRules({
      rules: [
        rule({ ruleType: 'schema_change' }),
        rule({ ruleType: 'schema_change', id: 'rule-schema-allow', config: { allowRemovedColumns: true, allowTypeChanges: true } }),
      ],
      rows,
      schema,
      previousSchema,
    })
    // First rule fails due to removed/type changes; second allows them and only added columns is allowed implicitly? added is none.
    expect(result.rulesEvaluated).toBe(2)
    expect(result.rulesFailed).toBe(1)
    expect(result.findings[0]?.explanation).toContain('removed column(s): legacy')
    expect(result.findings[0]?.explanation).toContain('type change(s): amount')

    const initial = evaluateRules({ rules: [rule({ ruleType: 'schema_change' })], rows, schema, previousSchema: null })
    expect(initial.rulesPassed).toBe(1)
  })

  it('is deterministic across repeated runs', () => {
    const rules = [
      rule({ ruleType: 'not_null', columnName: 'email' }),
      rule({ ruleType: 'column_type', columnName: 'amount', config: { expectedType: 'number' } }),
      rule({ ruleType: 'duplicate_rows' }),
    ]
    const first = evaluateRules({ rules, rows, schema })
    const second = evaluateRules({ rules, rows, schema })
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
  })
})
