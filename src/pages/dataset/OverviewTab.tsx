import { Badge } from '@/components/ui/Badge'
import { Callout } from '@/components/ui/Callout'
import { EmptyState } from '@/components/ui/EmptyState'
import { Pagination } from '@/components/ui/Pagination'
import { usePagination } from '@/hooks/usePagination'
import type { DatasetWorkspace } from '@/services/workspace'
import {
  formatDecimal,
  formatNumber,
  formatPercent,
} from '@/utils/format'
import styles from './DatasetDetailPage.module.css'

interface OverviewTabProps {
  workspace: DatasetWorkspace
}

export function OverviewTab({ workspace }: OverviewTabProps) {
  const { latestSnapshot, profile, profileError } = workspace
  const columnPager = usePagination(profile?.columns ?? [], 10)

  if (!latestSnapshot) {
    return (
      <EmptyState
        title="No snapshots yet"
        description="This dataset does not have any stored snapshot to profile."
      />
    )
  }

  if (profileError) {
    return (
      <Callout tone="danger" title="Could not profile the latest snapshot">
        <p>{profileError}</p>
      </Callout>
    )
  }

  if (!profile) {
    return (
      <EmptyState
        title="Profile unavailable"
        description="The latest snapshot could not be profiled."
      />
    )
  }

  return (
    <div className={styles.stack}>
      <section className={styles.card} aria-labelledby="quality-summary-heading">
        <div className={styles.cardHeader}>
          <div>
            <h2 id="quality-summary-heading" className={styles.cardTitle}>
              Deterministic quality profile
            </h2>
            <p className={styles.cardSubtitle}>
              Computed from snapshot v{latestSnapshot.version} rows. Type detection, missing values,
              duplicates, and numeric statistics are fully deterministic.
            </p>
          </div>
          <Badge
            tone={profile.schemaConsistency.consistent ? 'success' : 'warning'}
          >
            {profile.schemaConsistency.consistent ? 'Schema consistent' : 'Schema inconsistency'}
          </Badge>
        </div>

        <div className={styles.statGrid}>
          <div className={styles.statCard}>
            <span className={styles.statLabel}>Rows</span>
            <span className={styles.statValue}>{formatNumber(profile.rowCount)}</span>
            <span className={styles.statHint}>
              {formatNumber(profile.completeRows)} complete · {formatNumber(profile.incompleteRows)}{' '}
              with missing cells
            </span>
          </div>
          <div className={styles.statCard}>
            <span className={styles.statLabel}>Columns</span>
            <span className={styles.statValue}>{formatNumber(profile.columnCount)}</span>
            <span className={styles.statHint}>
              {formatNumber(profile.totalCells)} total cells
            </span>
          </div>
          <div className={styles.statCard}>
            <span className={styles.statLabel}>Completeness</span>
            <span className={styles.statValue}>{formatPercent(profile.completenessRate)}</span>
            <span className={styles.statHint}>
              {formatNumber(profile.missingCells)} missing cell
              {profile.missingCells === 1 ? '' : 's'}
            </span>
          </div>
          <div className={styles.statCard}>
            <span className={styles.statLabel}>Duplicate rows</span>
            <span className={styles.statValue}>{formatNumber(profile.duplicateRowCount)}</span>
            <span className={styles.statHint}>
              {formatNumber(profile.uniqueRowCount)} unique ·{' '}
              {formatNumber(profile.duplicateGroupCount)} duplicate group
              {profile.duplicateGroupCount === 1 ? '' : 's'}
            </span>
          </div>
        </div>

        {!profile.schemaConsistency.consistent ? (
          <Callout tone="warning" title="Schema consistency issues">
            <ul className={styles.issueList}>
              {profile.schemaConsistency.issues.map((issue, index) => (
                <li key={`${issue}-${index}`}>{issue}</li>
              ))}
            </ul>
          </Callout>
        ) : null}
      </section>

      <section className={styles.card} aria-labelledby="column-profile-heading">
        <div className={styles.cardHeader}>
          <div>
            <h2 id="column-profile-heading" className={styles.cardTitle}>
              Column profile &amp; schema
            </h2>
            <p className={styles.cardSubtitle}>
              Missing values are empty or whitespace-only cells. Numeric statistics are computed
              over parseable numeric values only.
            </p>
          </div>
          {profile.schemaConsistency.consistent ? (
            <Badge tone="neutral">Every row matches the header schema</Badge>
          ) : null}
        </div>

        <div className={styles.tableScroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Column</th>
                <th scope="col">Type</th>
                <th scope="col">Nullable</th>
                <th scope="col">Present</th>
                <th scope="col">Missing</th>
                <th scope="col">Unique</th>
                <th scope="col">Numeric stats</th>
              </tr>
            </thead>
            <tbody>
              {columnPager.pageItems.map((column) => (
                <tr key={column.name}>
                  <th scope="row">{column.name}</th>
                  <td>
                    <Badge tone="accent">{column.dataType}</Badge>
                  </td>
                  <td>{column.nullable ? 'Yes' : 'No'}</td>
                  <td>{formatNumber(column.presentCount)}</td>
                  <td>
                    {formatNumber(column.missingCount)} ({formatPercent(column.missingRate)})
                  </td>
                  <td>{formatNumber(column.uniqueCount)}</td>
                  <td>
                    {column.numeric ? (
                      <span className={styles.numericStats}>
                        min {formatDecimal(column.numeric.min)} · max{' '}
                        {formatDecimal(column.numeric.max)} · mean{' '}
                        {formatDecimal(column.numeric.mean)} · median{' '}
                        {formatDecimal(column.numeric.median)} · sum{' '}
                        {formatDecimal(column.numeric.sum)}
                      </span>
                    ) : (
                      <span className={styles.muted}>—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pagination
          page={columnPager.page}
          pageCount={columnPager.pageCount}
          onPageChange={columnPager.setPage}
          rangeStart={columnPager.rangeStart}
          rangeEnd={columnPager.rangeEnd}
          total={columnPager.total}
          itemLabel={columnPager.total === 1 ? 'column' : 'columns'}
        />
      </section>

      <section className={styles.card} aria-labelledby="snapshot-facts-heading">
        <h2 id="snapshot-facts-heading" className={styles.cardTitle}>
          Current snapshot facts
        </h2>
        <dl className={styles.factGrid}>
          <div>
            <dt>Snapshot</dt>
            <dd>
              v{latestSnapshot.version}{' '}
              <Badge tone="accent">{latestSnapshot.kind}</Badge>
            </dd>
          </div>
          <div>
            <dt>Created</dt>
            <dd>{new Date(latestSnapshot.createdAt).toLocaleString()}</dd>
          </div>
          <div>
            <dt>Row count</dt>
            <dd>{formatNumber(latestSnapshot.rowCount)}</dd>
          </div>
          <div>
            <dt>Content hash (SHA-256)</dt>
            <dd>
              <code className={styles.hash} title={latestSnapshot.contentHash}>
                {latestSnapshot.contentHash}
              </code>
            </dd>
          </div>
          <div>
            <dt>Storage path</dt>
            <dd>
              <code className={styles.hash}>{latestSnapshot.storagePath}</code>
            </dd>
          </div>
        </dl>
      </section>
    </div>
  )
}
