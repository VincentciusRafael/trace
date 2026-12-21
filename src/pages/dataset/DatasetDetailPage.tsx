import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Page } from '@/components/layout/Page'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Callout } from '@/components/ui/Callout'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import { LoadingState } from '@/components/ui/LoadingState'
import { getWorkspaceService } from '@/services'
import { isSupabaseConfigured } from '@/services/supabase/client'
import type { DatasetWorkspace, WorkspaceService } from '@/services/workspace'
import { formatDateTime, formatNumber } from '@/utils/format'
import { ActivityTab } from './ActivityTab'
import { HistoryTab } from './HistoryTab'
import { OverviewTab } from './OverviewTab'
import { RepairsTab } from './RepairsTab'
import { ValidationTab } from './ValidationTab'
import styles from './DatasetDetailPage.module.css'

type TabKey = 'overview' | 'validation' | 'repairs' | 'history' | 'activity'

const TABS: { key: TabKey; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'validation', label: 'Validation' },
  { key: 'repairs', label: 'Repairs' },
  { key: 'history', label: 'Snapshots' },
  { key: 'activity', label: 'Activity' },
]

interface WorkspaceLoadState {
  key: string | null
  workspace: DatasetWorkspace | null
  loading: boolean
  error: string | null
  notFound: boolean
}

function initialStateFor(key: string | null): WorkspaceLoadState {
  return {
    key,
    workspace: null,
    loading: isSupabaseConfigured && Boolean(key),
    error: null,
    notFound: false,
  }
}

function useWorkspace(datasetId: string | undefined) {
  const [state, setState] = useState<WorkspaceLoadState>(() => initialStateFor(datasetId ?? null))
  const key = datasetId ?? null
  const current = state.key === key ? state : initialStateFor(key)

  useEffect(() => {
    if (!isSupabaseConfigured || !datasetId) return
    let cancelled = false
    getWorkspaceService()
      .loadWorkspace(datasetId)
      .then((next) => {
        if (cancelled) return
        setState({
          key: datasetId,
          workspace: next,
          loading: false,
          error: null,
          notFound: next === null,
        })
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        setState({
          key: datasetId,
          workspace: null,
          loading: false,
          error: caught instanceof Error ? caught.message : 'Could not load dataset workspace.',
          notFound: false,
        })
      })
    return () => {
      cancelled = true
    }
  }, [datasetId])

  const reload = useCallback(async () => {
    if (!isSupabaseConfigured || !datasetId) return
    setState((previous) => ({
      key: datasetId,
      workspace: previous.key === datasetId ? previous.workspace : null,
      loading: true,
      error: null,
      notFound: false,
    }))
    try {
      const next = await getWorkspaceService().loadWorkspace(datasetId)
      setState({
        key: datasetId,
        workspace: next,
        loading: false,
        error: null,
        notFound: next === null,
      })
    } catch (caught) {
      setState((previous) => ({
        key: datasetId,
        workspace: previous.key === datasetId ? previous.workspace : null,
        loading: false,
        error: caught instanceof Error ? caught.message : 'Could not load dataset workspace.',
        notFound: false,
      }))
    }
  }, [datasetId])

  return {
    workspace: current.workspace,
    loading: current.loading,
    error: current.error,
    notFound: current.notFound,
    reload,
  }
}

export function DatasetDetailPage() {
  const { datasetId } = useParams<{ datasetId: string }>()
  const navigate = useNavigate()
  const { workspace, loading, error, notFound, reload } = useWorkspace(datasetId)
  const [tab, setTab] = useState<TabKey>('overview')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [archiveError, setArchiveError] = useState<string | null>(null)

  const archive = useCallback(async () => {
    if (!datasetId || !isSupabaseConfigured) return
    setArchiving(true)
    setArchiveError(null)
    try {
      await getWorkspaceService().archiveDataset(datasetId)
      setConfirmDelete(false)
      navigate('/')
    } catch (caught) {
      setArchiveError(
        caught instanceof Error ? caught.message : 'Could not delete the dataset.',
      )
    } finally {
      setArchiving(false)
    }
  }, [datasetId, navigate])

  if (!isSupabaseConfigured) {
    return (
      <Page
        wide
        eyebrow="Dataset workspace"
        title="Dataset workspace unavailable"
        description="Connect this app to Supabase to load datasets, validation runs, repair proposals, and audit history."
        actions={
          <Link to="/" className={styles.secondaryLink}>
            Back to datasets
          </Link>
        }
      >
        <Callout tone="warning" title="Supabase is not configured yet">
          <p>
            Copy <code>.env.example</code> to <code>.env.local</code>, set{' '}
            <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code>, and apply{' '}
            <code>supabase/migrations/0001_init.sql</code> plus{' '}
            <code>supabase/migrations/0002_workspace_workflows.sql</code>.
          </p>
        </Callout>
      </Page>
    )
  }

  if (loading && !workspace) {
    return (
      <Page
        wide
        eyebrow="Dataset workspace"
        title="Loading dataset…"
        description="Fetching snapshots, validation rules, scan runs, repair proposals, and audit history."
      >
        <LoadingState message="Loading dataset workspace…" />
      </Page>
    )
  }

  if (notFound) {
    return (
      <Page
        wide
        eyebrow="Dataset workspace"
        title="Dataset not found"
        description="This dataset may have been deleted, or the link is no longer valid."
        actions={
          <Link to="/" className={styles.secondaryLink}>
            Back to datasets
          </Link>
        }
      >
        <EmptyState
          title="Dataset unavailable"
          description="Deleted datasets are hidden from the active workspace. Their immutable snapshots and audit history are retained by design."
          action={
            <Link to="/" className={styles.primaryLink}>
              View active datasets
            </Link>
          }
        />
      </Page>
    )
  }

  if (error && !workspace) {
    return (
      <Page
        wide
        eyebrow="Dataset workspace"
        title="Could not load dataset"
        description="The workspace could not be loaded from Supabase."
        actions={
          <Link to="/" className={styles.secondaryLink}>
            Back to datasets
          </Link>
        }
      >
        <Callout tone="danger" title="Workspace request failed">
          <p>{error}</p>
          <div className={styles.retryRow}>
            <Button variant="secondary" size="sm" onClick={() => void reload()}>
              Retry
            </Button>
          </div>
        </Callout>
      </Page>
    )
  }

  if (!workspace) return null

  const service: WorkspaceService = getWorkspaceService()
  const { dataset, latestSnapshot, latestScan, proposals, snapshots, rules } = workspace
  const openProposals = proposals.filter((proposal) =>
    ['proposed', 'verified', 'approved'].includes(proposal.status),
  ).length

  return (
    <Page
      wide
      eyebrow={
        <span className={styles.crumbs}>
          <Link to="/">Datasets</Link>
          <span aria-hidden="true">/</span>
          <span>{dataset.name}</span>
        </span>
      }
      title={dataset.name}
      description={dataset.description || 'No description provided for this dataset.'}
      actions={
        <>
          <Button variant="secondary" onClick={() => void reload()} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </Button>
          <Button variant="danger" onClick={() => setConfirmDelete(true)}>
            Delete dataset
          </Button>
        </>
      }
    >
      <div className={styles.metaStrip}>
        <Badge tone="neutral">{dataset.source}</Badge>
        {latestSnapshot ? (
          <Badge tone="accent">Current snapshot v{latestSnapshot.version}</Badge>
        ) : null}
        {latestScan ? (
          <Badge tone={latestScan.status === 'passed' ? 'success' : 'danger'}>
            Latest scan {latestScan.status}
          </Badge>
        ) : (
          <Badge tone="warning">No validation scan yet</Badge>
        )}
        <span className={styles.metaText}>
          {formatNumber(snapshots.length)} snapshot{snapshots.length === 1 ? '' : 's'} ·{' '}
          {formatNumber(rules.length)} rule{rules.length === 1 ? '' : 's'} ·{' '}
          {formatNumber(openProposals)} open repair proposal
          {openProposals === 1 ? '' : 's'}
        </span>
        <span className={styles.metaText}>Created {formatDateTime(dataset.createdAt)}</span>
      </div>

      {error ? (
        <Callout tone="danger" title="Refresh failed">
          <p>{error}</p>
        </Callout>
      ) : null}

      <div className={styles.tabs} role="tablist" aria-label="Dataset workspace sections">
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            id={`tab-${item.key}`}
            aria-selected={tab === item.key}
            aria-controls={`panel-${item.key}`}
            className={[styles.tab, tab === item.key ? styles.tabActive : '']
              .filter(Boolean)
              .join(' ')}
            onClick={() => setTab(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div
        id={`panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`tab-${tab}`}
        className={styles.panel}
      >
        {tab === 'overview' ? <OverviewTab workspace={workspace} /> : null}
        {tab === 'validation' ? (
          <ValidationTab workspace={workspace} service={service} reload={reload} />
        ) : null}
        {tab === 'repairs' ? (
          <RepairsTab workspace={workspace} service={service} reload={reload} />
        ) : null}
        {tab === 'history' ? (
          <HistoryTab workspace={workspace} service={service} reload={reload} />
        ) : null}
        {tab === 'activity' ? <ActivityTab workspace={workspace} /> : null}
      </div>

      {confirmDelete ? (
        <ConfirmDialog
          title="Delete this dataset?"
          description={
            <>
              <p>
                <strong>{dataset.name}</strong> will be removed from the active workspace. Its{' '}
                {snapshots.length} immutable snapshot{snapshots.length === 1 ? '' : 's'}, findings,
                repair proposals, and audit history are retained so the record stays provable.
              </p>
              <p>
                You can upload the same CSV again later as a new dataset. This action cannot be
                undone from the UI.
              </p>
              {archiveError ? <p role="alert">{archiveError}</p> : null}
            </>
          }
          confirmLabel={archiving ? 'Deleting…' : 'Delete dataset'}
          busy={archiving}
          onConfirm={() => void archive()}
          onCancel={() => {
            if (!archiving) {
              setConfirmDelete(false)
              setArchiveError(null)
            }
          }}
        />
      ) : null}
    </Page>
  )
}
