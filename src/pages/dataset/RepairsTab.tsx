import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Callout } from '@/components/ui/Callout'
import { EmptyState } from '@/components/ui/EmptyState'
import { LoadingState } from '@/components/ui/LoadingState'
import { Pagination } from '@/components/ui/Pagination'
import { buildRepairCandidate, describeRepairOperation } from '@/engine/repair'
import { usePagination } from '@/hooks/usePagination'
import type { SnapshotTableResult } from '@/services/workspace'
import { summarizeChecks } from '@/services/workspace'
import type {
  RepairCellChange,
  RepairProposal,
  RepairProposalStatus,
  VerificationCheck,
} from '@/types/domain'
import {
  cellText,
  formatDateTime,
  formatNumber,
  proposalStatusTone,
  repairValueText,
  shortHash,
} from '@/utils/format'
import styles from './DatasetDetailPage.module.css'
import type { WorkspaceTabProps } from './types'

interface TableState {
  status: 'loading' | 'ready' | 'error'
  result?: SnapshotTableResult
  error?: string
}

const PREVIEW_CHANGE_LIMIT = 30

function parseChecks(value: unknown): VerificationCheck[] {
  if (!Array.isArray(value)) return []
  const checks: VerificationCheck[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (
      typeof record.id === 'string' &&
      typeof record.label === 'string' &&
      typeof record.passed === 'boolean' &&
      typeof record.detail === 'string'
    ) {
      checks.push({
        id: record.id,
        label: record.label,
        passed: record.passed,
        detail: record.detail,
      })
    }
  }
  return checks
}

const ACTIONABLE_STATUSES: RepairProposalStatus[] = ['proposed', 'verified', 'approved']

export function RepairsTab({ workspace, service, reload }: WorkspaceTabProps) {
  const { dataset, proposals } = workspace
  const [generating, setGenerating] = useState(false)
  const [generateError, setGenerateError] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning'; message: string } | null>(
    null,
  )
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [tables, setTables] = useState<Record<string, TableState>>({})
  const requestedRef = useRef<Set<string>>(new Set())

  const baseIds = useMemo(
    () => Array.from(new Set(proposals.map((proposal) => proposal.baseSnapshotId))),
    [proposals],
  )

  const loadBaseTable = useCallback(
    (snapshotId: string, force = false) => {
      if (!force && requestedRef.current.has(snapshotId)) return
      requestedRef.current.add(snapshotId)
      setTables((current) => ({ ...current, [snapshotId]: { status: 'loading' } }))
      service
        .getSnapshotTable(snapshotId)
        .then((result) => {
          setTables((current) => ({
            ...current,
            [snapshotId]: { status: 'ready', result },
          }))
        })
        .catch((caught: unknown) => {
          setTables((current) => ({
            ...current,
            [snapshotId]: {
              status: 'error',
              error: caught instanceof Error ? caught.message : 'Could not load snapshot data.',
            },
          }))
        })
    },
    [service],
  )

  useEffect(() => {
    for (const id of baseIds) loadBaseTable(id)
  }, [baseIds, loadBaseTable])

  const snapshotVersion = useCallback(
    (snapshotId: string) =>
      workspace.snapshots.find((snapshot) => snapshot.id === snapshotId)?.version ?? null,
    [workspace.snapshots],
  )

  const verificationScan = useCallback(
    (proposal: RepairProposal) =>
      proposal.verificationScanRunId
        ? (workspace.scans.find((scan) => scan.id === proposal.verificationScanRunId) ?? null)
        : null,
    [workspace.scans],
  )

  const verificationChecks = useCallback(
    (proposal: RepairProposal): VerificationCheck[] => {
      if (!proposal.verificationScanRunId) return []
      const entry = workspace.auditLogs.find(
        (log) =>
          (log.action === 'repair.verified' || log.action === 'repair.verification_failed') &&
          log.metadata.verificationScanRunId === proposal.verificationScanRunId,
      )
      return entry ? parseChecks(entry.metadata.checks) : []
    },
    [workspace.auditLogs],
  )

  const generate = useCallback(async () => {
    setGenerating(true)
    setGenerateError(null)
    setNotice(null)
    setActionError(null)
    try {
      const result = await service.generateRepairProposals(dataset.id)
      if (result.created.length > 0) {
        setNotice({
          tone: 'success',
          message: `Created ${result.created.length} repair proposal${result.created.length === 1 ? '' : 's'} and ran candidate verification on each.`,
        })
      } else {
        setNotice({
          tone: 'success',
          message: 'No new deterministic repair opportunities were found for the current snapshot.',
        })
      }
      if (result.warnings.length > 0) {
        setActionError(result.warnings.join(' '))
      }
      await reload()
    } catch (caught) {
      setGenerateError(
        caught instanceof Error ? caught.message : 'Could not generate repair proposals.',
      )
    } finally {
      setGenerating(false)
    }
  }, [dataset.id, reload, service])

  const runAction = useCallback(
    async (proposal: RepairProposal, action: 'verify' | 'approve' | 'reject' | 'publish') => {
      setBusyKey(`${proposal.id}:${action}`)
      setActionError(null)
      setNotice(null)
      try {
        if (action === 'verify') {
          const result = await service.verifyProposal(proposal.id)
          setNotice({
            tone: result.outcome.verified ? 'success' : 'warning',
            message: result.outcome.verified
              ? `Candidate verified: ${summarizeChecks(result.outcome.checks)}.`
              : `Verification failed: ${summarizeChecks(result.outcome.checks)}. The proposal remains proposed.`,
          })
        } else if (action === 'approve') {
          await service.approveProposal(proposal.id)
          setNotice({
            tone: 'success',
            message: 'Proposal approved. Publish it to append a new repaired snapshot.',
          })
        } else if (action === 'reject') {
          await service.rejectProposal(proposal.id)
          setNotice({ tone: 'success', message: 'Proposal rejected.' })
        } else {
          const result = await service.publishProposal(proposal.id)
          if (result.status === 'stale') {
            setNotice({
              tone: 'warning',
              message:
                'Proposal is stale: its base snapshot is no longer the current head. Nothing was published.',
            })
          } else {
            setNotice({
              tone: 'success',
              message: `Published as immutable snapshot v${result.snapshot.version}. Other open proposals were marked stale.`,
            })
          }
        }
        await reload()
      } catch (caught) {
        setActionError(caught instanceof Error ? caught.message : 'Repair action failed.')
      } finally {
        setBusyKey(null)
      }
    },
    [reload, service],
  )

  const actionableCount = proposals.filter((proposal) =>
    ACTIONABLE_STATUSES.includes(proposal.status),
  ).length
  const proposalPager = usePagination(proposals, 5)

  return (
    <div className={styles.stack}>
      <section className={styles.card} aria-labelledby="repairs-heading">
        <div className={styles.cardHeader}>
          <div>
            <h2 id="repairs-heading" className={styles.cardTitle}>
              Repair workspace
            </h2>
            <p className={styles.cardSubtitle}>
              Repair proposals apply only allowlisted deterministic operations to a candidate copy.
              The base snapshot is never modified; publishing appends a new immutable snapshot with
              the verified candidate bytes.
            </p>
          </div>
          <Button onClick={() => void generate()} disabled={generating || !workspace.latestSnapshot}>
            {generating ? 'Generating & verifying…' : 'Generate repair proposals'}
          </Button>
        </div>

        <div className={styles.pipelineRow} aria-label="Repair safety pipeline">
          <span className={styles.pipelineStep}>1. Propose</span>
          <span className={styles.pipelineArrow} aria-hidden="true">
            →
          </span>
          <span className={styles.pipelineStep}>2. Re-run validation</span>
          <span className={styles.pipelineArrow} aria-hidden="true">
            →
          </span>
          <span className={styles.pipelineStep}>3. Verified</span>
          <span className={styles.pipelineArrow} aria-hidden="true">
            →
          </span>
          <span className={styles.pipelineStep}>4. Approve</span>
          <span className={styles.pipelineArrow} aria-hidden="true">
            →
          </span>
          <span className={styles.pipelineStep}>5. Publish snapshot</span>
        </div>

        {generateError ? (
          <Callout tone="danger" title="Could not generate repairs">
            <p>{generateError}</p>
          </Callout>
        ) : null}
        {notice ? (
          <Callout tone={notice.tone} title={notice.tone === 'success' ? 'Repair update' : 'Attention'}>
            <p>{notice.message}</p>
          </Callout>
        ) : null}
        {actionError ? (
          <Callout tone="danger" title="Repair action failed">
            <p>{actionError}</p>
          </Callout>
        ) : null}

        {proposals.length === 0 ? (
          <EmptyState
            title="No repair proposals yet"
            description="Generate proposals to detect deterministic fixes such as whitespace trimming, date normalization, and exact duplicate removal."
          />
        ) : (
          <>
            <p className={styles.muted}>
              {formatNumber(proposals.length)} proposal{proposals.length === 1 ? '' : 's'} total ·{' '}
              {formatNumber(actionableCount)} open for verification, approval, or publish.
            </p>
            <ul className={styles.proposalList}>
              {proposalPager.pageItems.map((proposal) => {
                const tableState = tables[proposal.baseSnapshotId]
                const checks = verificationChecks(proposal)
                const scan = verificationScan(proposal)
                const busy = busyKey?.startsWith(`${proposal.id}:`) ?? false
                const description = proposal.operations
                  .map(describeRepairOperation)
                  .join('; ')
                const publishedSnapshot = proposal.publishedSnapshotId
                  ? workspace.snapshots.find(
                      (snapshot) => snapshot.id === proposal.publishedSnapshotId,
                    )
                  : null
                const baseVersion = snapshotVersion(proposal.baseSnapshotId)
                const isOpen = ACTIONABLE_STATUSES.includes(proposal.status)

                return (
                  <li key={proposal.id} className={styles.proposalCard}>
                    <div className={styles.proposalHeader}>
                      <div className={styles.proposalTitleGroup}>
                        <span className={styles.proposalId}>
                          Proposal {shortHash(proposal.id, 8)}
                        </span>
                        <Badge tone={proposalStatusTone(proposal.status)}>
                          {proposal.status}
                        </Badge>
                        {scan ? (
                          <Badge tone={scan.status === 'passed' ? 'success' : 'danger'}>
                            Verification scan {scan.status}
                          </Badge>
                        ) : proposal.verificationScanRunId ? (
                          <Badge tone="neutral">Verification scan recorded</Badge>
                        ) : (
                          <Badge tone="warning">Not verified</Badge>
                        )}
                      </div>
                      <span className={styles.muted}>
                        Created {formatDateTime(proposal.createdAt)}
                      </span>
                    </div>

                    <div className={styles.proposalMeta}>
                      <span>
                        Base snapshot:{' '}
                        <strong>{baseVersion ? `v${baseVersion}` : shortHash(proposal.baseSnapshotId)}</strong>
                      </span>
                      <span>
                        Candidate SHA-256:{' '}
                        <code title={proposal.candidateHash ?? undefined}>
                          {shortHash(proposal.candidateHash, 16)}
                        </code>
                      </span>
                      {proposal.decidedAt ? (
                        <span>Decided {formatDateTime(proposal.decidedAt)}</span>
                      ) : null}
                      {publishedSnapshot ? (
                        <span>
                          Published as snapshot <strong>v{publishedSnapshot.version}</strong>
                        </span>
                      ) : null}
                    </div>

                    <ul className={styles.operationList}>
                      {proposal.operations.map((operation, index) => (
                        <li key={`${operation.type}-${index}`}>
                          <Badge tone="accent">{operation.type}</Badge>{' '}
                          {describeRepairOperation(operation)}
                        </li>
                      ))}
                    </ul>

                    {checks.length > 0 ? (
                      <div className={styles.checksBlock}>
                        <h4 className={styles.subTitle}>
                          Verification checks · {summarizeChecks(checks)}
                        </h4>
                        <ul className={styles.checkList}>
                          {checks.map((check) => (
                            <li key={check.id} className={styles.checkItem}>
                              <span
                                className={
                                  check.passed ? styles.checkPass : styles.checkFail
                                }
                                aria-hidden="true"
                              >
                                {check.passed ? '✓' : '✕'}
                              </span>
                              <div>
                                <span className={styles.checkLabel}>
                                  {check.label}{' '}
                                  <span className={styles.srOnly}>
                                    {check.passed ? 'passed' : 'failed'}
                                  </span>
                                </span>
                                <span className={styles.checkDetail}>{check.detail}</span>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}

                    {proposal.status === 'stale' ? (
                      <Callout tone="warning" title="Proposal is stale">
                        <p>
                          This proposal was created against <strong>{baseVersion ? `v${baseVersion}` : 'an older snapshot'}</strong>,
                          which is no longer the current head. It can no longer be published; generate
                          new proposals for the latest snapshot.
                        </p>
                      </Callout>
                    ) : null}
                    {proposal.status === 'rejected' ? (
                      <p className={styles.muted}>
                        Rejected {formatDateTime(proposal.decidedAt)}. This proposal cannot be
                        approved or published.
                      </p>
                    ) : null}

                    <div className={styles.previewBlock}>
                      <h4 className={styles.subTitle}>Original vs proposed values</h4>
                      {!tableState || tableState.status === 'loading' ? (
                        <LoadingState message="Loading base snapshot rows for preview…" compact />
                      ) : tableState.status === 'error' ? (
                        <Callout tone="danger" title="Preview unavailable">
                          <p>{tableState.error}</p>
                          <div className={styles.retryRow}>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => loadBaseTable(proposal.baseSnapshotId, true)}
                            >
                              Retry preview
                            </Button>
                          </div>
                        </Callout>
                      ) : tableState.result ? (
                        <ProposalPreview
                          table={tableState.result}
                          proposal={proposal}
                        />
                      ) : null}
                    </div>

                    {isOpen ? (
                      <div className={styles.proposalActions}>
                        {proposal.status === 'proposed' ? (
                          <Button
                            variant="secondary"
                            disabled={busy}
                            aria-label={`Verify candidate: ${description}`}
                            onClick={() => void runAction(proposal, 'verify')}
                          >
                            {busyKey === `${proposal.id}:verify`
                              ? 'Verifying candidate…'
                              : 'Verify candidate'}
                          </Button>
                        ) : null}
                        {proposal.status === 'verified' ? (
                          <Button
                            variant="success"
                            disabled={busy}
                            aria-label={`Approve proposal: ${description}`}
                            onClick={() => void runAction(proposal, 'approve')}
                          >
                            {busyKey === `${proposal.id}:approve` ? 'Approving…' : 'Approve'}
                          </Button>
                        ) : null}
                        {proposal.status === 'approved' ? (
                          <Button
                            variant="success"
                            disabled={busy}
                            aria-label={`Publish proposal: ${description}`}
                            onClick={() => void runAction(proposal, 'publish')}
                          >
                            {busyKey === `${proposal.id}:publish`
                              ? 'Publishing…'
                              : 'Publish to new snapshot'}
                          </Button>
                        ) : null}
                        <Button
                          variant="danger"
                          disabled={busy}
                          aria-label={`Reject proposal: ${description}`}
                          onClick={() => void runAction(proposal, 'reject')}
                        >
                          {busyKey === `${proposal.id}:reject` ? 'Rejecting…' : 'Reject'}
                        </Button>
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            <Pagination
              page={proposalPager.page}
              pageCount={proposalPager.pageCount}
              onPageChange={proposalPager.setPage}
              rangeStart={proposalPager.rangeStart}
              rangeEnd={proposalPager.rangeEnd}
              total={proposalPager.total}
              itemLabel={proposalPager.total === 1 ? 'repair proposal' : 'repair proposals'}
            />
          </>
        )}
      </section>
    </div>
  )
}

interface ProposalPreviewProps {
  table: SnapshotTableResult
  proposal: RepairProposal
}

function ProposalPreview({ table, proposal }: ProposalPreviewProps) {
  const candidate = useMemo(
    () => buildRepairCandidate(table.table.rows, table.table.schema, proposal.operations),
    [proposal.operations, table.table.rows, table.table.schema],
  )
  const { preview } = candidate
  const visibleChanges = preview.cellChanges.slice(0, PREVIEW_CHANGE_LIMIT)
  const visibleRemoved = preview.removedRowNumbers.slice(0, PREVIEW_CHANGE_LIMIT)
  const headers = table.table.headers

  const originalRowsForRemoved = useMemo(
    () =>
      preview.removedRowNumbers.map((rowNumber) => ({
        rowNumber,
        values: table.table.rows[rowNumber - 1] ?? {},
      })),
    [preview.removedRowNumbers, table.table.rows],
  )

  const changeGroups = useMemo(() => {
    const groups = new Map<number, RepairCellChange[]>()
    for (const change of visibleChanges) {
      const list = groups.get(change.rowNumber) ?? []
      list.push(change)
      groups.set(change.rowNumber, list)
    }
    return Array.from(groups.entries())
  }, [visibleChanges])

  const totalChanges = preview.cellChanges.length + preview.removedRowNumbers.length

  if (totalChanges === 0) {
    return (
      <Callout tone="warning" title="No visible candidate changes">
        <p>
          Applying these operations does not change any cell or row in the base snapshot. The
          candidate is identical to the base, so verification will fail the "candidate must differ
          from base" check.
        </p>
      </Callout>
    )
  }

  return (
    <div className={styles.previewContent}>
      <p className={styles.previewSummary}>
        Rows: {formatNumber(preview.rowCountBefore)} → {formatNumber(preview.rowCountAfter)} (
        {preview.rowCountDelta > 0 ? '+' : ''}
        {preview.rowCountDelta}) ·{' '}
        {formatNumber(preview.cellChanges.length)} cell value
        {preview.cellChanges.length === 1 ? '' : 's'} changed ·{' '}
        {formatNumber(preview.removedRowNumbers.length)} row
        {preview.removedRowNumbers.length === 1 ? '' : 's'} removed
      </p>

      {changeGroups.length > 0 ? (
        <div className={styles.tableScroll}>
          <table className={styles.diffTable}>
            <thead>
              <tr>
                <th scope="col">Row</th>
                <th scope="col">Column</th>
                <th scope="col">Original value</th>
                <th scope="col">Proposed value</th>
              </tr>
            </thead>
            <tbody>
              {changeGroups.map(([rowNumber, changes]) =>
                changes.map((change, index) => (
                  <tr key={`${rowNumber}-${change.column}`}>
                    {index === 0 ? (
                      <td rowSpan={changes.length} className={styles.rowNumber}>
                        {rowNumber}
                      </td>
                    ) : null}
                    {index === 0 ? (
                      <td rowSpan={changes.length}>
                        <code>{change.column}</code>
                      </td>
                    ) : null}
                    <td>
                      <code className={styles.valueOriginal}>
                        {repairValueText(change.original)}
                      </code>
                    </td>
                    <td>
                      <code className={styles.valueProposed}>
                        {repairValueText(change.proposed)}
                      </code>
                    </td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      ) : null}

      {visibleRemoved.length > 0 ? (
        <div className={styles.removedBlock}>
          <h5 className={styles.subTitle}>Rows removed by exact deduplication</h5>
          <ul className={styles.removedList}>
            {originalRowsForRemoved.slice(0, PREVIEW_CHANGE_LIMIT).map(({ rowNumber, values }) => (
              <li key={rowNumber}>
                <span className={styles.rowNumber}>Row {rowNumber}</span>{' '}
                <code className={styles.evidenceCode}>
                  {headers
                    .map((header) => `${header}=${cellText(values[header] ?? null)}`)
                    .join(' · ')}
                </code>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {totalChanges > PREVIEW_CHANGE_LIMIT ? (
        <p className={styles.muted}>
          Showing the first {PREVIEW_CHANGE_LIMIT} of {formatNumber(totalChanges)} changes. All
          changes are included when the candidate is verified and published.
        </p>
      ) : null}
    </div>
  )
}
