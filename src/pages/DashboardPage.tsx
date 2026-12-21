import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Page } from '@/components/layout/Page'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Callout } from '@/components/ui/Callout'
import { EmptyState } from '@/components/ui/EmptyState'
import { LoadingState } from '@/components/ui/LoadingState'
import { Pagination } from '@/components/ui/Pagination'
import { usePagination } from '@/hooks/usePagination'
import { getWorkspaceService } from '@/services'
import { isSupabaseConfigured } from '@/services/supabase/client'
import type { DatasetSummary } from '@/services/workspace'
import { formatDateTime, formatNumber, scanStatusTone } from '@/utils/format'
import { UploadPage } from './UploadPage'
import { DashboardCharts } from './DashboardCharts'
import styles from './DashboardPage.module.css'

export function DashboardPage() {
  const [summaries, setSummaries] = useState<DatasetSummary[]>([])
  const [loading, setLoading] = useState(isSupabaseConfigured)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [uploadOpen, setUploadOpen] = useState(false)

  const reload = useCallback(async () => {
    if (!isSupabaseConfigured) return
    setLoading(true)
    setError(null)
    try {
      const service = getWorkspaceService()
      setSummaries(await service.listDatasetSummaries())
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load datasets.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!isSupabaseConfigured) return
    let cancelled = false
    getWorkspaceService()
      .listDatasetSummaries()
      .then((data) => {
        if (cancelled) return
        setSummaries(data)
        setError(null)
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        setError(caught instanceof Error ? caught.message : 'Could not load datasets.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return summaries
    return summaries.filter(({ dataset }) =>
      [dataset.name, dataset.description, dataset.source].some((value) =>
        value.toLowerCase().includes(needle),
      ),
    )
  }, [query, summaries])

  const datasetPager = usePagination(filtered, 8)

  const totals = useMemo(
    () => ({
      snapshots: summaries.reduce((total, item) => total + item.snapshotCount, 0),
      errors: summaries.reduce((total, item) => total + item.errorFindings, 0),
      warnings: summaries.reduce((total, item) => total + item.warningFindings, 0),
    }),
    [summaries],
  )

  return (
    <Page
      wide
      eyebrow="Workspace"
      title="Datasets"
      description="Monitor CSV data quality, verify repairs, and keep a provable history of every change."
      actions={
        <Button onClick={() => setUploadOpen(true)} disabled={!isSupabaseConfigured}>
          Upload CSV
        </Button>
      }
    >
      {!isSupabaseConfigured ? (
        <Callout tone="warning" title="Supabase is not configured yet">
          <p>
            Copy <code>.env.example</code> to <code>.env.local</code>, add your project URL and
            anon key, then apply <code>supabase/migrations/0001_init.sql</code> and{' '}
            <code>supabase/migrations/0002_workspace_workflows.sql</code> in the Supabase SQL
            editor.
          </p>
        </Callout>
      ) : null}

      <section className={styles.statsGrid} aria-label="Workspace summary">
        <div className={styles.statCard}>
          <span className={styles.statLabel}>Datasets</span>
          <span className={styles.statValue}>{loading ? '—' : formatNumber(summaries.length)}</span>
          <span className={styles.statHint}>Active in workspace</span>
        </div>
        <div className={styles.statCard}>
          <span className={styles.statLabel}>Immutable snapshots</span>
          <span className={styles.statValue}>{loading ? '—' : formatNumber(totals.snapshots)}</span>
          <span className={styles.statHint}>Versioned uploads & publishes</span>
        </div>
        <div className={styles.statCard}>
          <span className={styles.statLabel}>Latest scan errors</span>
          <span className={styles.statValue}>{loading ? '—' : formatNumber(totals.errors)}</span>
          <span className={styles.statHint}>Across current head snapshots</span>
        </div>
        <div className={styles.statCard}>
          <span className={styles.statLabel}>Latest scan warnings</span>
          <span className={styles.statValue}>
            {loading ? '—' : formatNumber(totals.warnings)}
          </span>
          <span className={styles.statHint}>Review in dataset workspace</span>
        </div>
      </section>

      {error ? (
        <Callout tone="danger" title="Could not load datasets">
          <p>{error}</p>
          <div className={styles.retryRow}>
            <Button variant="secondary" size="sm" onClick={() => void reload()}>
              Retry
            </Button>
          </div>
        </Callout>
      ) : null}

      <DashboardCharts summaries={summaries} loading={loading} failed={Boolean(error)} />

      <section className={styles.section} aria-labelledby="datasets-heading">
        <div className={styles.sectionHeader}>
          <h2 id="datasets-heading" className={styles.sectionTitle}>
            All datasets
          </h2>
          {summaries.length > 0 ? (
            <div className={styles.searchWrap}>
              <label htmlFor="dataset-search" className={styles.searchLabel}>
                Search datasets
              </label>
              <input
                id="dataset-search"
                className={styles.searchInput}
                type="search"
                placeholder="Name, description, or source"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  datasetPager.setPage(1)
                }}
              />
            </div>
          ) : null}
        </div>

        {loading ? (
          <LoadingState message="Loading datasets…" />
        ) : summaries.length === 0 ? (
          <EmptyState
            title="No datasets yet"
            description="Register a CSV dataset to create your first immutable snapshot and start monitoring data quality."
            action={
              isSupabaseConfigured ? (
                <Button onClick={() => setUploadOpen(true)}>Upload your first CSV</Button>
              ) : undefined
            }
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No matching datasets"
            description={`No datasets match "${query.trim()}". Try a different name, description, or source.`}
            action={
              <Button variant="secondary" size="sm" onClick={() => setQuery('')}>
                Clear search
              </Button>
            }
          />
        ) : (
          <>
            <ul className={styles.datasetList}>
              {datasetPager.pageItems.map(({ dataset, snapshotCount, latestSnapshot, latestScan, errorFindings, warningFindings }) => (
              <li key={dataset.id} className={styles.datasetCard}>
                <div className={styles.datasetMain}>
                  <div className={styles.datasetHeading}>
                    <Link to={`/datasets/${dataset.id}`} className={styles.datasetName}>
                      {dataset.name}
                    </Link>
                    <Badge tone="neutral">{dataset.source}</Badge>
                    {latestScan ? (
                      <Badge tone={scanStatusTone(latestScan.status)}>
                        Latest scan {latestScan.status}
                      </Badge>
                    ) : (
                      <Badge tone="warning">Not scanned</Badge>
                    )}
                  </div>
                  <p className={styles.datasetDescription}>
                    {dataset.description || 'No description provided.'}
                  </p>
                  <div className={styles.metaRow}>
                    <span>
                      {snapshotCount} snapshot{snapshotCount === 1 ? '' : 's'}
                    </span>
                    {latestSnapshot ? (
                      <>
                        <span>Latest v{latestSnapshot.version}</span>
                        <span>{formatNumber(latestSnapshot.rowCount)} rows</span>
                        <span>{latestSnapshot.columnSchema.length} columns</span>
                      </>
                    ) : (
                      <span>No snapshot</span>
                    )}
                    <span>Updated {formatDateTime(latestSnapshot?.createdAt ?? dataset.createdAt)}</span>
                  </div>
                  {latestScan ? (
                    <div className={styles.findingRow}>
                      <Badge tone={errorFindings > 0 ? 'danger' : 'neutral'}>
                        {errorFindings} error{errorFindings === 1 ? '' : 's'}
                      </Badge>
                      <Badge tone={warningFindings > 0 ? 'warning' : 'neutral'}>
                        {warningFindings} warning{warningFindings === 1 ? '' : 's'}
                      </Badge>
                    </div>
                  ) : null}
                </div>
                <div className={styles.datasetActions}>
                  <Link to={`/datasets/${dataset.id}`} className={styles.secondaryLink}>
                    Open workspace
                  </Link>
                </div>
              </li>
              ))}
            </ul>
            <Pagination
              page={datasetPager.page}
              pageCount={datasetPager.pageCount}
              onPageChange={datasetPager.setPage}
              rangeStart={datasetPager.rangeStart}
              rangeEnd={datasetPager.rangeEnd}
              total={datasetPager.total}
              itemLabel={datasetPager.total === 1 ? 'dataset' : 'datasets'}
            />
          </>
        )}
      </section>
      {uploadOpen ? (
        <UploadPage
          onClose={(imported) => {
            setUploadOpen(false)
            if (imported) void reload()
          }}
        />
      ) : null}
    </Page>
  )
}
