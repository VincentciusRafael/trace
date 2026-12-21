import type {
  ColumnSchema,
  DataRow,
  RepairOperation,
  Severity,
  VerificationCheck,
  VerificationOutcome,
} from '@/types/domain'
import { checkSchemaConsistency } from './profiling'
import { checkRepairPostcondition, describeRepairOperation, repairOperationKey } from './repair'

export interface VerificationFindingLike {
  ruleId: string | null
  severity: Severity
}

export interface EvaluateVerificationInput {
  baseHash: string
  candidateHash: string
  operations: RepairOperation[]
  candidateRows: DataRow[]
  candidateSchema: ColumnSchema[]
  baselineFindings: VerificationFindingLike[]
  candidateFindings: VerificationFindingLike[]
}

/**
 * Deterministic verification criteria for a repair candidate:
 *  1. The candidate bytes differ from the base snapshot.
 *  2. Every operation's own postcondition holds on the candidate rows.
 *  3. The candidate is schema-consistent.
 *  4. Re-validation introduces no new error-severity findings and does not
 *     increase the total number of error findings compared with the baseline.
 */
export function evaluateVerification(input: EvaluateVerificationInput): VerificationOutcome {
  const checks: VerificationCheck[] = []

  const candidateChanged = input.candidateHash !== input.baseHash
  checks.push({
    id: 'candidate-changed',
    label: 'Candidate differs from base snapshot',
    passed: candidateChanged,
    detail: candidateChanged
      ? `Candidate SHA-256 ${input.candidateHash.slice(0, 12)}… differs from base ${input.baseHash.slice(0, 12)}….`
      : 'Candidate bytes are identical to the base snapshot, so there is nothing to publish.',
  })

  for (const operation of input.operations) {
    const result = checkRepairPostcondition(input.candidateRows, input.candidateSchema, operation)
    checks.push({
      id: `postcondition:${repairOperationKey(operation)}`,
      label: describeRepairOperation(operation),
      passed: result.passed,
      detail: result.detail,
    })
  }

  const consistency = checkSchemaConsistency(input.candidateRows, input.candidateSchema)
  checks.push({
    id: 'schema-consistent',
    label: 'Candidate schema is consistent',
    passed: consistency.consistent,
    detail: consistency.consistent
      ? 'Every candidate row matches the candidate column schema.'
      : consistency.issues.slice(0, 3).join(' '),
  })

  const baselineErrors = input.baselineFindings.filter((finding) => finding.severity === 'error')
  const candidateErrors = input.candidateFindings.filter((finding) => finding.severity === 'error')
  const baselineRuleIds = new Set(baselineErrors.map((finding) => finding.ruleId ?? '__structural__'))
  const newErrorRules = [
    ...new Set(
      candidateErrors
        .filter((finding) => !baselineRuleIds.has(finding.ruleId ?? '__structural__'))
        .map((finding) => finding.ruleId ?? 'structural'),
    ),
  ]
  const noNewErrors = newErrorRules.length === 0 && candidateErrors.length <= baselineErrors.length
  checks.push({
    id: 'no-new-errors',
    label: 'No new validation errors',
    passed: noNewErrors,
    detail:
      newErrorRules.length > 0
        ? `Candidate raised new error findings from rule(s): ${newErrorRules.join(', ')}.`
        : candidateErrors.length > baselineErrors.length
          ? `Candidate has ${candidateErrors.length} error finding(s); baseline had ${baselineErrors.length}.`
          : `Candidate has ${candidateErrors.length} error finding(s); baseline had ${baselineErrors.length}. No new errors were introduced.`,
  })

  return {
    verified: checks.every((check) => check.passed),
    checks,
    candidateHash: input.candidateHash,
    candidateRowCount: input.candidateRows.length,
    candidateSchema: input.candidateSchema,
  }
}
