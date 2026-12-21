import type { ReactNode } from 'react'
import { Badge, type BadgeTone } from '@/components/ui/Badge'
import { EmptyState } from '@/components/ui/EmptyState'
import { Pagination } from '@/components/ui/Pagination'
import { usePagination } from '@/hooks/usePagination'
import type { DatasetWorkspace } from '@/services/workspace'
import type { AuditAction, AuditLogEntry } from '@/types/domain'
import { formatDateTime, shortHash } from '@/utils/format'
import styles from './DatasetDetailPage.module.css'

interface ActivityTabProps {
  workspace: DatasetWorkspace
}

const ACTION_META: Record<AuditAction, { label: string; tone: BadgeTone }> = {
  'dataset.created': { label: 'Dataset created', tone: 'accent' },
  'dataset.archived': { label: 'Dataset deleted (archived)', tone: 'danger' },
  'snapshot.uploaded': { label: 'Snapshot uploaded', tone: 'accent' },
  'scan.started': { label: 'Scan started', tone: 'info' },
  'scan.completed': { label: 'Scan completed', tone: 'info' },
  'repair.proposed': { label: 'Repair proposed', tone: 'info' },
  'repair.verified': { label: 'Repair verified', tone: 'success' },
  'repair.verification_failed': { label: 'Repair verification failed', tone: 'warning' },
  'repair.approved': { label: 'Repair approved', tone: 'accent' },
  'repair.rejected': { label: 'Repair rejected', tone: 'danger' },
  'repair.stale': { label: 'Repair marked stale', tone: 'warning' },
  'snapshot.published': { label: 'Snapshot published', tone: 'success' },
  'snapshot.rolled_back': { label: 'Dataset rolled back', tone: 'warning' },
  'rule.created': { label: 'Rule created', tone: 'neutral' },
  'rule.updated': { label: 'Rule updated', tone: 'neutral' },
}

function metadataValue(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function renderMetadata(entry: AuditLogEntry): ReactNode {
  const entries = Object.entries(entry.metadata ?? {})
  if (entries.length === 0) return <span className={styles.muted}>No additional metadata</span>

  const highlightKeys = [
    'reason',
    'candidateHash',
    'verificationScanRunId',
    'version',
    'restoredFromVersion',
    'contentHash',
    'operations',
    'verified',
  ]
  const sorted = [...entries].sort(([a], [b]) => {
    const aIndex = highlightKeys.indexOf(a)
    const bIndex = highlightKeys.indexOf(b)
    if (aIndex === -1 && bIndex === -1) return a.localeCompare(b)
    if (aIndex === -1) return 1
    if (bIndex === -1) return -1
    return aIndex - bIndex
  })

  return (
    <dl className={styles.auditMeta}>
      {sorted.map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>
            <code className={styles.auditValue}>{metadataValue(value)}</code>
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function ActivityTab({ workspace }: ActivityTabProps) {
  const { auditLogs } = workspace
  const activityPager = usePagination(auditLogs, 10)

  return (
    <div className={styles.stack}>
      <section className={styles.card} aria-labelledby="activity-heading">
        <div className={styles.cardHeader}>
          <div>
            <h2 id="activity-heading" className={styles.cardTitle}>
              Audit trail
            </h2>
            <p className={styles.cardSubtitle}>
              Every state transition writes an append-only audit entry inside the same database
              transaction: uploads, rule changes, scans, repair verification and decisions, publish,
              rollback, and deletion.
            </p>
          </div>
          <Badge tone="neutral">{auditLogs.length} entries</Badge>
        </div>

        {auditLogs.length === 0 ? (
          <EmptyState
            title="No audit entries yet"
            description="Audit entries are written automatically as dataset actions complete."
          />
        ) : (
          <>
            <ol className={styles.auditList}>
              {activityPager.pageItems.map((entry) => {
              const meta = ACTION_META[entry.action] ?? {
                label: entry.action,
                tone: 'neutral' as BadgeTone,
              }
              return (
                <li key={entry.id} className={styles.auditItem}>
                  <div className={styles.auditHeader}>
                    <Badge tone={meta.tone}>{meta.label}</Badge>
                    <span className={styles.auditTime}>{formatDateTime(entry.createdAt)}</span>
                    <span className={styles.monoMuted} title={entry.entityId ?? undefined}>
                      {entry.entityType}
                      {entry.entityId ? ` · ${shortHash(entry.entityId, 8)}` : ''}
                    </span>
                  </div>
                  {renderMetadata(entry)}
                </li>
              )
            })}
            </ol>
            <Pagination
              page={activityPager.page}
              pageCount={activityPager.pageCount}
              onPageChange={activityPager.setPage}
              rangeStart={activityPager.rangeStart}
              rangeEnd={activityPager.rangeEnd}
              total={activityPager.total}
              itemLabel={activityPager.total === 1 ? 'audit entry' : 'audit entries'}
            />
          </>
        )}
      </section>
    </div>
  )
}
