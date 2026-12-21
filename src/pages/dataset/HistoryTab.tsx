import { useCallback, useState } from 'react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Callout } from '@/components/ui/Callout'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import { Pagination } from '@/components/ui/Pagination'
import { usePagination } from '@/hooks/usePagination'
import type { Snapshot } from '@/types/domain'
import {
  filenameFromDataset,
  formatDateTime,
  formatNumber,
  shortHash,
  snapshotKindTone,
} from '@/utils/format'
import styles from './DatasetDetailPage.module.css'
import type { WorkspaceTabProps } from './types'

export function HistoryTab({ workspace, service, reload }: WorkspaceTabProps) {
  const { dataset, snapshots } = workspace
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning'; message: string } | null>(
    null,
  )
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [rollbackTarget, setRollbackTarget] = useState<Snapshot | null>(null)
  const [rollingBack, setRollingBack] = useState(false)
  const snapshotPager = usePagination(snapshots, 8)

  const head = snapshots[0] ?? null

  const versionOf = useCallback(
    (snapshotId: string | null) => {
      if (!snapshotId) return null
      return snapshots.find((snapshot) => snapshot.id === snapshotId)?.version ?? null
    },
    [snapshots],
  )

  const download = useCallback(
    async (snapshot: Snapshot) => {
      setBusyId(`download:${snapshot.id}`)
      setError(null)
      try {
        const { bytes } = await service.getSnapshotCsv(snapshot.id)
        const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'text/csv' })
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = `${filenameFromDataset(dataset.name)}-v${snapshot.version}.csv`
        document.body.appendChild(anchor)
        anchor.click()
        anchor.remove()
        URL.revokeObjectURL(url)
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Could not download snapshot CSV.')
      } finally {
        setBusyId(null)
      }
    },
    [dataset.name, service],
  )

  const confirmRollback = useCallback(async () => {
    if (!rollbackTarget) return
    setRollingBack(true)
    setBusyId(`rollback:${rollbackTarget.id}`)
    setError(null)
    setNotice(null)
    try {
      const appended = await service.rollbackDataset(dataset.id, rollbackTarget.id)
      setNotice({
        tone: 'success',
        message: `Rolled back to v${rollbackTarget.version} by appending immutable snapshot v${appended.version}. Open proposals were marked stale.`,
      })
      setRollbackTarget(null)
      await reload()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not roll back the dataset.')
    } finally {
      setRollingBack(false)
      setBusyId(null)
    }
  }, [dataset.id, reload, rollbackTarget, service])

  if (snapshots.length === 0) {
    return (
      <EmptyState
        title="No snapshots"
        description="This dataset does not have any immutable snapshots yet."
      />
    )
  }

  const rollbackWarnings = workspace.proposals.filter((proposal) =>
    ['proposed', 'verified', 'approved'].includes(proposal.status),
  ).length

  return (
    <div className={styles.stack}>
      <section className={styles.card} aria-labelledby="snapshots-heading">
        <div className={styles.cardHeader}>
          <div>
            <h2 id="snapshots-heading" className={styles.cardTitle}>
              Immutable snapshot history
            </h2>
            <p className={styles.cardSubtitle}>
              Snapshots are append-only. Uploads, publishes, and rollbacks each add a new version
              with its own SHA-256 content hash; earlier snapshots are never edited or deleted.
            </p>
          </div>
          <Badge tone="neutral">{formatNumber(snapshots.length)} versions retained</Badge>
        </div>

        {error ? (
          <Callout tone="danger" title="Snapshot action failed">
            <p>{error}</p>
          </Callout>
        ) : null}
        {notice ? (
          <Callout tone={notice.tone} title="Snapshot history updated">
            <p>{notice.message}</p>
          </Callout>
        ) : null}

        <div className={styles.tableScroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Version</th>
                <th scope="col">Kind</th>
                <th scope="col">Created</th>
                <th scope="col">Rows</th>
                <th scope="col">Lineage</th>
                <th scope="col">Content hash</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {snapshotPager.pageItems.map((snapshot) => {
                const isHead = snapshot.id === head?.id
                const parentVersion = versionOf(snapshot.parentSnapshotId)
                const restoredVersion = versionOf(snapshot.restoredFromSnapshotId)
                const downloading = busyId === `download:${snapshot.id}`
                const rollingBackThis = busyId === `rollback:${snapshot.id}`
                return (
                  <tr key={snapshot.id} className={isHead ? styles.rowSelected : undefined}>
                    <th scope="row">
                      <span className={styles.versionCell}>
                        v{snapshot.version}
                        {isHead ? <Badge tone="accent">Current head</Badge> : null}
                      </span>
                    </th>
                    <td>
                      <Badge tone={snapshotKindTone(snapshot.kind)}>{snapshot.kind}</Badge>
                    </td>
                    <td>{formatDateTime(snapshot.createdAt)}</td>
                    <td>
                      {formatNumber(snapshot.rowCount)} rows ·{' '}
                      {formatNumber(snapshot.columnSchema.length)} cols
                    </td>
                    <td>
                      <span className={styles.lineage}>
                        {parentVersion ? <span>Parent v{parentVersion}</span> : <span>Root upload</span>}
                        {restoredVersion ? (
                          <span>Restored from v{restoredVersion}</span>
                        ) : null}
                      </span>
                    </td>
                    <td>
                      <code title={snapshot.contentHash} className={styles.hashInline}>
                        {shortHash(snapshot.contentHash, 14)}
                      </code>
                    </td>
                    <td>
                      <div className={styles.rowActions}>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busyId !== null}
                          aria-label={`Download snapshot v${snapshot.version} CSV`}
                          onClick={() => void download(snapshot)}
                        >
                          {downloading ? 'Preparing…' : 'Download CSV'}
                        </Button>
                        {!isHead ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={busyId !== null}
                            aria-label={`Roll back to snapshot v${snapshot.version}`}
                            onClick={() => setRollbackTarget(snapshot)}
                          >
                            {rollingBackThis ? 'Rolling back…' : `Roll back to v${snapshot.version}`}
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <Pagination
          page={snapshotPager.page}
          pageCount={snapshotPager.pageCount}
          onPageChange={snapshotPager.setPage}
          rangeStart={snapshotPager.rangeStart}
          rangeEnd={snapshotPager.rangeEnd}
          total={snapshotPager.total}
          itemLabel={snapshotPager.total === 1 ? 'snapshot' : 'snapshots'}
        />
      </section>

      {rollbackTarget ? (
        <ConfirmDialog
          title={`Roll back to snapshot v${rollbackTarget.version}?`}
          description={
            <>
              <p>
                Trace will append a new <strong>rollback</strong> snapshot (v
                {(head?.version ?? 0) + 1}) whose content is restored from v
                {rollbackTarget.version}. The current head v{head?.version ?? 0} and all earlier
                snapshots remain in history untouched.
              </p>
              <p>
                The new rollback snapshot becomes the current head and will be scanned with the
                dataset&apos;s current validation rules.
              </p>
              {rollbackWarnings > 0 ? (
                <p>
                  {rollbackWarnings} open repair proposal{rollbackWarnings === 1 ? '' : 's'} will be
                  marked stale because their base snapshot will no longer be the head.
                </p>
              ) : null}
            </>
          }
          confirmLabel={rollingBack ? 'Rolling back…' : `Roll back to v${rollbackTarget.version}`}
          busy={rollingBack}
          onConfirm={() => void confirmRollback()}
          onCancel={() => {
            if (!rollingBack) setRollbackTarget(null)
          }}
        />
      ) : null}
    </div>
  )
}
