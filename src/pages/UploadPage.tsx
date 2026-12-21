import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type DragEvent } from 'react'
import { Link } from 'react-router-dom'
import { Page } from '@/components/layout/Page'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Callout } from '@/components/ui/Callout'
import { EmptyState } from '@/components/ui/EmptyState'
import { LoadingState } from '@/components/ui/LoadingState'
import { getWorkspaceService } from '@/services'
import { isSupabaseConfigured } from '@/services/supabase/client'
import {
  DuplicateDatasetError,
  prepareCsvUpload,
  type PreparedCsvUpload,
  type UploadCommitResult,
  type UploadProgressStage,
} from '@/services/workspace'
import { MAX_CSV_FILE_SIZE_BYTES, formatBytes } from '@/engine/csv'
import {
  cellText,
  formatDateTime,
  formatNumber,
  formatPercent,
  shortHash,
} from '@/utils/format'
import styles from './UploadPage.module.css'

type FrameProps = ComponentProps<typeof Page> & {
  onClose?: () => void
  locked?: boolean
  dismissable?: boolean
}

/** A normal page on /upload, or a modal dialog when onClose is given. */
function Frame({ onClose, locked, dismissable, ...page }: FrameProps) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog || dialog.open) return
    if (dialog.showModal) dialog.showModal()
    else dialog.setAttribute('open', '')
  }, [])
  if (!onClose) return <Page {...page} />
  return (
    <dialog
      ref={ref}
      className={styles.modal}
      aria-labelledby="upload-dialog-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!locked) onClose()
      }}
      onClose={() => (locked ? ref.current?.showModal() : onClose())}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && dismissable && !locked) onClose()
      }}
    >
      <div className={styles.modalBody}>
        <header className={styles.modalHeader}>
          <div>
            <h2 id="upload-dialog-title">{page.title === 'Dataset registered' ? page.title : 'Upload CSV'}</h2>
            <p>Add a CSV file, review the checks, then upload it as a new dataset.</p>
          </div>
          <Button variant="ghost" size="sm" aria-label="Close" disabled={locked} onClick={onClose}>
            ✕
          </Button>
        </header>
        {page.children}
      </div>
    </dialog>
  )
}

const PREVIEW_ROW_LIMIT = 50

interface DuplicateInfo {
  datasetId: string
  datasetName: string
  version: number
}

const PROGRESS_LABELS: Record<UploadProgressStage, string> = {
  storing: 'Storing immutable CSV blob in Supabase Storage…',
  registering: 'Registering dataset, snapshot, and default rules…',
  scanning: 'Running the initial validation scan…',
  done: 'Upload complete',
}

function defaultNameFromFile(fileName: string): string {
  return fileName.replace(/\.csv$/i, '').trim().slice(0, 120) || 'Untitled dataset'
}

export function UploadPage({ onClose }: { onClose?: (imported: boolean) => void } = {}) {
  const imported = useRef(false)
  const close = onClose ? () => onClose(imported.current) : undefined
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragActive, setDragActive] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [prepared, setPrepared] = useState<PreparedCsvUpload | null>(null)
  const [localError, setLocalError] = useState<string | null>(null)
  const [duplicate, setDuplicate] = useState<DuplicateInfo | null>(null)
  const [checkingDuplicate, setCheckingDuplicate] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [source, setSource] = useState('csv')
  const [committing, setCommitting] = useState(false)
  const [progress, setProgress] = useState<UploadProgressStage | null>(null)
  const [commitError, setCommitError] = useState<string | null>(null)
  const [duplicateAfterCommit, setDuplicateAfterCommit] = useState<DuplicateInfo | null>(null)
  const [result, setResult] = useState<UploadCommitResult | null>(null)

  const resetSelection = useCallback(() => {
    setPrepared(null)
    setDuplicate(null)
    setCommitError(null)
    setDuplicateAfterCommit(null)
    setLocalError(null)
    setProgress(null)
  }, [])

  const handleFile = useCallback(
    async (file: File | null | undefined) => {
      if (!file) return
      resetSelection()
      setPrepared(null)
      setPreparing(true)
      setResult(null)
      try {
        const next = await prepareCsvUpload(file)
        setPrepared(next)
        setName(defaultNameFromFile(file.name))
        if (next.canImport && next.contentHash && isSupabaseConfigured) {
          setCheckingDuplicate(true)
          try {
            const existing = await getWorkspaceService().findDuplicateByHash(next.contentHash)
            if (existing) {
              setDuplicate({
                datasetId: existing.dataset.id,
                datasetName: existing.dataset.name,
                version: existing.snapshot.version,
              })
            }
          } catch (error) {
            setCommitError(
              `Could not check for duplicate uploads: ${error instanceof Error ? error.message : 'Unknown error'}`,
            )
          } finally {
            setCheckingDuplicate(false)
          }
        }
      } catch (error) {
        setLocalError(
          `Could not read the selected file: ${error instanceof Error ? error.message : 'Unknown error'}`,
        )
      } finally {
        setPreparing(false)
      }
    },
    [resetSelection],
  )

  const onDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault()
      setDragActive(false)
      const file = event.dataTransfer.files?.[0]
      void handleFile(file)
    },
    [handleFile],
  )

  const onDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (!dragActive) setDragActive(true)
  }, [dragActive])

  const onDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragActive(false)
  }, [])

  const commit = useCallback(async () => {
    if (!prepared?.canImport || duplicate || committing) return
    setCommitError(null)
    setDuplicateAfterCommit(null)
    setCommitting(true)
    setProgress('storing')
    try {
      const uploaded = await getWorkspaceService().commitCsvUpload(
        prepared,
        { name, description, source },
        (stage) => setProgress(stage),
      )
      imported.current = true
      setResult(uploaded)
    } catch (error) {
      if (error instanceof DuplicateDatasetError) {
        setDuplicateAfterCommit({
          datasetId: error.existingDataset.id,
          datasetName: error.existingDataset.name,
          version: error.existingSnapshot.version,
        })
      } else {
        setCommitError(error instanceof Error ? error.message : 'Upload failed unexpectedly.')
      }
      setProgress(null)
    } finally {
      setCommitting(false)
    }
  }, [committing, description, duplicate, name, prepared, source])

  const previewRows = useMemo(
    () => (prepared?.parsed ? prepared.parsed.rows.slice(0, PREVIEW_ROW_LIMIT) : []),
    [prepared],
  )

  const duplicateInfo = duplicate ?? duplicateAfterCommit

  if (result) {
    return (
      <Frame
        onClose={close}
        dismissable
        wide
        eyebrow="Upload CSV"
        title="Dataset registered"
        description="The original CSV is stored immutably by its SHA-256 hash and the first validation scan has been recorded."
      >
        <div className={styles.successPanel}>
          <div className={styles.successHeader}>
            <span className={styles.successIcon} aria-hidden="true">
              ✓
            </span>
            <div>
              <h2 className={styles.successTitle}>{result.dataset.name}</h2>
              <p className={styles.successMeta}>
                Snapshot v{result.snapshot.version} · {formatNumber(result.snapshot.rowCount)} rows ·{' '}
                {result.snapshot.columnSchema.length} columns · SHA-256{' '}
                <code title={result.snapshot.contentHash}>
                  {shortHash(result.snapshot.contentHash, 16)}
                </code>
              </p>
            </div>
          </div>
          <div className={styles.successBadges}>
            <Badge tone="neutral">{result.rules.length} default rules</Badge>
            {result.scan ? (
              <Badge tone={result.scan.status === 'passed' ? 'success' : 'danger'}>
                Initial scan {result.scan.status}
              </Badge>
            ) : (
              <Badge tone="warning">Initial scan not recorded</Badge>
            )}
            {result.scan ? (
              <Badge tone={result.scan.summary.bySeverity.error > 0 ? 'danger' : 'neutral'}>
                {result.scan.summary.bySeverity.error} error findings
              </Badge>
            ) : null}
            {result.scan ? (
              <Badge tone={result.scan.summary.bySeverity.warning > 0 ? 'warning' : 'neutral'}>
                {result.scan.summary.bySeverity.warning} warning findings
              </Badge>
            ) : null}
          </div>
          {result.scanWarning ? (
            <Callout tone="warning" title="Initial validation scan warning">
              <p>{result.scanWarning}</p>
            </Callout>
          ) : null}
          <p className={styles.successHint}>
            Registered {formatDateTime(result.dataset.createdAt)}. Open the dataset workspace to
            review findings, configure rules, and verify repair proposals.
          </p>
          <div className={styles.successActions}>
            <Link
              to={`/datasets/${result.dataset.id}`}
              className={styles.primaryLink}
            >
              Open dataset workspace
            </Link>
            <Button
              variant="secondary"
              onClick={() => {
                setResult(null)
                resetSelection()
                setPrepared(null)
                setName('')
                setDescription('')
                setSource('csv')
                if (inputRef.current) inputRef.current.value = ''
              }}
            >
              Upload another CSV
            </Button>
          </div>
        </div>
      </Frame>
    )
  }

  return (
    <Frame
      onClose={close}
      locked={committing}
      dismissable={!prepared && !preparing}
      wide
      eyebrow="Upload CSV"
      title="Import a CSV dataset"
      description="Validate the file locally, preview every column, then store the original bytes immutably in Supabase before profiling and scanning."
      actions={
        <Link to="/" className={styles.secondaryLink}>
          Back to datasets
        </Link>
      }
    >
      {!isSupabaseConfigured ? (
        <Callout tone="warning" title="Supabase is not configured yet">
          <p>
            You can still select a CSV below to validate and preview it locally. To store it,
            copy <code>.env.example</code> to <code>.env.local</code>, set{' '}
            <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code>, and apply{' '}
            <code>supabase/migrations/0001_init.sql</code> plus{' '}
            <code>supabase/migrations/0002_workspace_workflows.sql</code>.
          </p>
        </Callout>
      ) : null}

      <section className={styles.section} aria-labelledby="file-heading">
        <h2 id="file-heading" className={styles.sectionTitle}>
          1. Choose a CSV file
        </h2>
        <div
          className={[
            styles.dropzone,
            dragActive ? styles.dropzoneActive : '',
            prepared ? styles.dropzoneCompact : '',
          ]
            .filter(Boolean)
            .join(' ')}
          onDrop={onDrop}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          data-testid="csv-dropzone"
        >
          <input
            ref={inputRef}
            id="csv-file-input"
            className={styles.fileInput}
            type="file"
            accept=".csv,text/csv"
            aria-label="CSV file"
            onChange={(event) => {
              const file = event.target.files?.[0]
              void handleFile(file)
            }}
          />
          <div className={styles.dropzoneIcon} aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none">
              <path
                d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M4 16.5v1.75A1.75 1.75 0 0 0 5.75 20h12.5A1.75 1.75 0 0 0 20 18.25V16.5"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <p className={styles.dropzoneTitle}>
            {prepared ? 'Drop another CSV here, or choose a different file' : 'Drag and drop a CSV file here'}
          </p>
          <p className={styles.dropzoneHint}>
            UTF-8 CSV with a header row · up to {formatBytes(MAX_CSV_FILE_SIZE_BYTES)}
          </p>
          <Button variant="secondary" onClick={() => inputRef.current?.click()}>
            {close ? 'Browse file' : 'Choose CSV file'}
          </Button>
        </div>

        {preparing ? <LoadingState message="Reading, hashing, and profiling CSV…" compact /> : null}
        {checkingDuplicate ? (
          <LoadingState message="Checking for existing uploads with the same content hash…" compact />
        ) : null}
        {localError ? (
          <Callout tone="danger" title="File could not be read">
            <p>{localError}</p>
          </Callout>
        ) : null}
      </section>

      {prepared ? (
        <>
          <section className={styles.section} aria-labelledby="file-summary-heading">
            <h2 id="file-summary-heading" className={styles.sectionTitle}>
              2. File checks &amp; preview
            </h2>
            <div className={styles.fileSummary}>
              <div className={styles.fileMain}>
                <span className={styles.fileName}>{prepared.fileName}</span>
                <span className={styles.fileMeta}>
                  {formatBytes(prepared.fileSize)}
                  {prepared.contentHash ? (
                    <>
                      {' · SHA-256 '}
                      <code title={prepared.contentHash}>
                        {shortHash(prepared.contentHash, 16)}
                      </code>
                    </>
                  ) : null}
                </span>
              </div>
              <Badge tone={prepared.canImport ? 'success' : 'danger'}>
                {prepared.canImport ? 'Ready to import' : 'Cannot import'}
              </Badge>
            </div>

            {prepared.errors.length > 0 ? (
              <Callout tone="danger" title="This file has blocking errors">
                <ul className={styles.issueList}>
                  {prepared.errors.map((message, index) => (
                    <li key={`${message}-${index}`}>{message}</li>
                  ))}
                </ul>
              </Callout>
            ) : null}

            {prepared.warnings.length > 0 ? (
              <Callout tone="warning" title={`${prepared.warnings.length} CSV warning${prepared.warnings.length === 1 ? '' : 's'}`}>
                <ul className={styles.issueList}>
                  {prepared.warnings.slice(0, 20).map((message, index) => (
                    <li key={`${message}-${index}`}>{message}</li>
                  ))}
                </ul>
                {prepared.warnings.length > 20 ? (
                  <p>…and {prepared.warnings.length - 20} more warnings.</p>
                ) : null}
              </Callout>
            ) : null}

            {duplicateInfo ? (
              <Callout tone="danger" title="Duplicate CSV detected">
                <p>
                  This exact CSV is already registered as{' '}
                  <Link to={`/datasets/${duplicateInfo.datasetId}`}>{duplicateInfo.datasetName}</Link>{' '}
                  (snapshot v{duplicateInfo.version}). Import is disabled to prevent accidental
                  duplicate datasets.
                </p>
              </Callout>
            ) : null}

            {prepared.profile ? (
              <>
                <div className={styles.statGrid}>
                  <div className={styles.statCard}>
                    <span className={styles.statLabel}>Rows</span>
                    <span className={styles.statValue}>
                      {formatNumber(prepared.profile.rowCount)}
                    </span>
                  </div>
                  <div className={styles.statCard}>
                    <span className={styles.statLabel}>Columns</span>
                    <span className={styles.statValue}>
                      {formatNumber(prepared.profile.columnCount)}
                    </span>
                  </div>
                  <div className={styles.statCard}>
                    <span className={styles.statLabel}>Missing cells</span>
                    <span className={styles.statValue}>
                      {formatNumber(prepared.profile.missingCells)}
                    </span>
                    <span className={styles.statHint}>
                      {formatPercent(1 - prepared.profile.completenessRate)} of all cells
                    </span>
                  </div>
                  <div className={styles.statCard}>
                    <span className={styles.statLabel}>Duplicate rows</span>
                    <span className={styles.statValue}>
                      {formatNumber(prepared.profile.duplicateRowCount)}
                    </span>
                    <span className={styles.statHint}>
                      {prepared.profile.uniqueRowCount} unique
                    </span>
                  </div>
                </div>

                <div className={styles.tableScroll}>
                  <table className={styles.table}>
                    <caption className={styles.tableCaption}>Detected schema</caption>
                    <thead>
                      <tr>
                        <th scope="col">Column</th>
                        <th scope="col">Type</th>
                        <th scope="col">Nullable</th>
                        <th scope="col">Missing</th>
                        <th scope="col">Unique</th>
                      </tr>
                    </thead>
                    <tbody>
                      {prepared.profile.columns.map((column) => (
                        <tr key={column.name}>
                          <th scope="row">{column.name}</th>
                          <td>
                            <Badge tone="accent">{column.dataType}</Badge>
                          </td>
                          <td>{column.nullable ? 'Yes' : 'No'}</td>
                          <td>
                            {formatNumber(column.missingCount)} (
                            {formatPercent(column.missingRate)})
                          </td>
                          <td>{formatNumber(column.uniqueCount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className={styles.tableScroll}>
                  <table className={styles.table}>
                    <caption className={styles.tableCaption}>
                      Data preview (first {Math.min(previewRows.length, PREVIEW_ROW_LIMIT)} of{' '}
                      {formatNumber(prepared.profile.rowCount)} rows)
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">#</th>
                        {prepared.parsed?.headers.map((header) => (
                          <th key={header} scope="col">
                            {header}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {previewRows.map((row, rowIndex) => (
                        <tr key={rowIndex}>
                          <td className={styles.rowNumber}>{rowIndex + 1}</td>
                          {prepared.parsed?.headers.map((header) => (
                            <td key={header}>{cellText(row[header] ?? null)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : prepared.parsed && prepared.parsed.rows.length === 0 ? (
              <EmptyState
                title="No preview available"
                description="Fix the blocking CSV errors above, then choose the file again."
              />
            ) : null}
          </section>

          <section className={styles.section} aria-labelledby="metadata-heading">
            <h2 id="metadata-heading" className={styles.sectionTitle}>
              3. Dataset details
            </h2>
            <div className={styles.formGrid}>
              <div className={styles.field}>
                <label htmlFor="dataset-name" className={styles.label}>
                  Dataset name <span aria-hidden="true">*</span>
                </label>
                <input
                  id="dataset-name"
                  className={styles.input}
                  value={name}
                  maxLength={120}
                  disabled={committing}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="e.g. Customer master list"
                />
              </div>
              <div className={styles.field}>
                <label htmlFor="dataset-source" className={styles.label}>
                  Source
                </label>
                <input
                  id="dataset-source"
                  className={styles.input}
                  value={source}
                  maxLength={60}
                  disabled={committing}
                  onChange={(event) => setSource(event.target.value)}
                  placeholder="csv"
                />
              </div>
              <div className={`${styles.field} ${styles.fieldWide}`}>
                <label htmlFor="dataset-description" className={styles.label}>
                  Description
                </label>
                <textarea
                  id="dataset-description"
                  className={styles.textarea}
                  value={description}
                  rows={2}
                  disabled={committing}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="What does this dataset contain, and where did it come from?"
                />
              </div>
            </div>

            {commitError ? (
              <Callout tone="danger" title="Upload did not complete">
                <p>{commitError}</p>
                <p className={styles.recoveryHint}>
                  No partial dataset was kept. Any stored blob that is not referenced by a snapshot
                  is cleaned up automatically, so you can safely retry.
                </p>
              </Callout>
            ) : null}

            {committing && progress ? (
              <div className={styles.progressPanel} role="status" aria-live="polite">
                <progress
                  className={styles.progressBar}
                  aria-label="Upload progress"
                  max={3}
                  value={['storing', 'registering', 'scanning', 'done'].indexOf(progress)}
                />
                <div className={styles.progressSteps}>
                  {(['storing', 'registering', 'scanning'] as UploadProgressStage[]).map(
                    (stage, index) => {
                      const order = ['storing', 'registering', 'scanning', 'done']
                      const currentIndex = order.indexOf(progress)
                      const stageIndex = index
                      const state =
                        currentIndex > stageIndex || progress === 'done'
                          ? 'done'
                          : currentIndex === stageIndex
                            ? 'active'
                            : 'pending'
                      return (
                        <span
                          key={stage}
                          className={[
                            styles.progressStep,
                            state === 'active' ? styles.progressStepActive : '',
                            state === 'done' ? styles.progressStepDone : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                        >
                          {state === 'done' ? '✓ ' : ''}
                          {PROGRESS_LABELS[stage]}
                        </span>
                      )
                    },
                  )}
                </div>
                <LoadingState message={PROGRESS_LABELS[progress]} compact />
              </div>
            ) : null}

            <div className={styles.actions}>
              <Button
                onClick={() => void commit()}
                disabled={
                  !isSupabaseConfigured ||
                  !prepared.canImport ||
                  checkingDuplicate ||
                  duplicate !== null ||
                  committing ||
                  name.trim().length === 0
                }
              >
                {committing ? (close ? 'Uploading…' : 'Importing…') : close ? 'Upload' : 'Import dataset'}
              </Button>
              <Button
                variant="secondary"
                disabled={committing}
                onClick={() => {
                  resetSelection()
                  setPrepared(null)
                  if (inputRef.current) inputRef.current.value = ''
                }}
              >
                Clear selection
              </Button>
              {close ? (
                <Button variant="ghost" disabled={committing} onClick={close}>
                  Cancel
                </Button>
              ) : null}
            </div>
            {!isSupabaseConfigured ? (
              <p className={styles.disabledHint}>
                Import is disabled until Supabase is configured.
              </p>
            ) : null}
          </section>
        </>
      ) : close ? (
        <div className={styles.actions}>
          <Button disabled>Upload</Button>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
        </div>
      ) : null}
    </Frame>
  )
}
