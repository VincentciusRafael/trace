import { useCallback, useEffect, useMemo, useState } from 'react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Callout } from '@/components/ui/Callout'
import { EmptyState } from '@/components/ui/EmptyState'
import { LoadingState } from '@/components/ui/LoadingState'
import { Pagination } from '@/components/ui/Pagination'
import { usePagination } from '@/hooks/usePagination'
import type {
  Finding,
  RuleType,
  Severity,
  ValidationRule,
} from '@/types/domain'
import {
  formatDateTime,
  formatNumber,
  ruleTypeLabel,
  scanStatusTone,
  severityTone,
  shortHash,
  summarizeRule,
} from '@/utils/format'
import styles from './DatasetDetailPage.module.css'
import type { WorkspaceTabProps } from './types'

type RuleActionKey = string

interface RuleFormState {
  ruleType: RuleType
  columnName: string
  columns: string[]
  expectedType: 'string' | 'number' | 'boolean' | 'date'
  severity: Severity
}

const INITIAL_RULE_FORM: RuleFormState = {
  ruleType: 'not_null',
  columnName: '',
  columns: [],
  expectedType: 'number',
  severity: 'error',
}

const RULE_TYPES: RuleType[] = [
  'required_columns',
  'column_type',
  'not_null',
  'duplicate_rows',
  'unique_key',
  'schema_change',
]

function ruleNeedsColumn(ruleType: RuleType): boolean {
  return ruleType === 'column_type' || ruleType === 'not_null' || ruleType === 'unique_key'
}

function scanTargetLabel(
  scan: { snapshotId: string | null; candidateHash: string | null },
  snapshotVersions: Map<string, number>,
): string {
  if (scan.snapshotId) {
    const version = snapshotVersions.get(scan.snapshotId)
    return version ? `Snapshot v${version}` : 'Snapshot'
  }
  if (scan.candidateHash) return `Candidate ${shortHash(scan.candidateHash, 10)}`
  return 'Unknown target'
}

export function ValidationTab({ workspace, service, reload }: WorkspaceTabProps) {
  const { dataset, latestSnapshot, rules, scans, latestScan } = workspace
  const [selectedScanId, setSelectedScanId] = useState<string | null>(null)
  const [findingsByScan, setFindingsByScan] = useState<Record<string, Finding[]>>({})
  const [findingsError, setFindingsError] = useState<string | null>(null)
  const [scanError, setScanError] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const [ruleError, setRuleError] = useState<string | null>(null)
  const [ruleBusy, setRuleBusy] = useState<RuleActionKey | null>(null)
  const [form, setForm] = useState<RuleFormState>(INITIAL_RULE_FORM)
  const [formError, setFormError] = useState<string | null>(null)

  const columnNames = useMemo(() => {
    const schema =
      latestSnapshot?.columnSchema && latestSnapshot.columnSchema.length > 0
        ? latestSnapshot.columnSchema
        : workspace.profile?.columns.map((column) => ({
            name: column.name,
            dataType: column.dataType,
            nullable: column.nullable,
          })) ?? []
    return schema.map((column) => column.name)
  }, [latestSnapshot, workspace.profile])

  const snapshotVersions = useMemo(
    () => new Map(workspace.snapshots.map((snapshot) => [snapshot.id, snapshot.version])),
    [workspace.snapshots],
  )

  const effectiveScanId = selectedScanId ?? latestScan?.id ?? scans[0]?.id ?? null
  const effectiveScan = scans.find((scan) => scan.id === effectiveScanId) ?? null

  useEffect(() => {
    if (!effectiveScanId || findingsByScan[effectiveScanId] !== undefined) return
    let cancelled = false
    service
      .getFindings(effectiveScanId)
      .then((findings) => {
        if (cancelled) return
        setFindingsByScan((current) => ({ ...current, [effectiveScanId]: findings }))
        setFindingsError(null)
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        setFindingsError(caught instanceof Error ? caught.message : 'Could not load findings.')
      })
    return () => {
      cancelled = true
    }
  }, [effectiveScanId, findingsByScan, service])

  const runScan = useCallback(async () => {
    setScanning(true)
    setScanError(null)
    try {
      await service.runScan(dataset.id)
      setSelectedScanId(null)
      setFindingsByScan({})
      setFindingsError(null)
      await reload()
    } catch (caught) {
      setScanError(caught instanceof Error ? caught.message : 'Validation scan failed.')
    } finally {
      setScanning(false)
    }
  }, [dataset.id, reload, service])

  const toggleRule = useCallback(
    async (rule: ValidationRule) => {
      setRuleBusy(`toggle:${rule.id}`)
      setRuleError(null)
      try {
        await service.updateRule(dataset.id, rule.id, { enabled: !rule.enabled })
        await reload()
      } catch (caught) {
        setRuleError(caught instanceof Error ? caught.message : 'Could not update the rule.')
      } finally {
        setRuleBusy(null)
      }
    },
    [dataset.id, reload, service],
  )

  const changeRuleSeverity = useCallback(
    async (rule: ValidationRule, severity: Severity) => {
      setRuleBusy(`severity:${rule.id}`)
      setRuleError(null)
      try {
        await service.updateRule(dataset.id, rule.id, { severity })
        await reload()
      } catch (caught) {
        setRuleError(caught instanceof Error ? caught.message : 'Could not update the rule.')
      } finally {
        setRuleBusy(null)
      }
    },
    [dataset.id, reload, service],
  )

  const submitRule = useCallback(async () => {
    setFormError(null)
    const ruleType = form.ruleType
    const columnName = ruleNeedsColumn(ruleType)
      ? form.columnName || columnNames[0] || ''
      : null
    let config: Record<string, unknown> = {}

    if (ruleType === 'required_columns') {
      if (form.columns.length === 0) {
        setFormError('Select at least one required column.')
        return
      }
      config = { columns: form.columns }
    } else if (ruleType === 'column_type') {
      if (!columnName) {
        setFormError('Choose a column for the column type rule.')
        return
      }
      config = { expectedType: form.expectedType }
    } else if (ruleNeedsColumn(ruleType) && !columnName) {
      setFormError('Choose a target column for this rule.')
      return
    }

    setRuleBusy('create')
    try {
      await service.createRule({
        datasetId: dataset.id,
        ruleType,
        columnName,
        config,
        severity: form.severity,
      })
      setForm((current) => ({
        ...INITIAL_RULE_FORM,
        ruleType: current.ruleType,
        severity: current.severity,
        columns: [],
        columnName: '',
      }))
      await reload()
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : 'Could not create the rule.')
    } finally {
      setRuleBusy(null)
    }
  }, [columnNames, dataset.id, form, reload, service])

  const toggleFormColumn = useCallback((column: string) => {
    setForm((current) => ({
      ...current,
      columns: current.columns.includes(column)
        ? current.columns.filter((item) => item !== column)
        : [...current.columns, column],
    }))
  }, [])

  const selectedFindings = effectiveScanId ? findingsByScan[effectiveScanId] : undefined
  const rulePager = usePagination(rules, 8)
  const scanPager = usePagination(scans, 6)
  const findingPager = usePagination(selectedFindings ?? [], 5)

  return (
    <div className={styles.stack}>
      <section className={styles.card} aria-labelledby="rules-heading">
        <div className={styles.cardHeader}>
          <div>
            <h2 id="rules-heading" className={styles.cardTitle}>
              Validation rules
            </h2>
            <p className={styles.cardSubtitle}>
              Only enabled rules run during scans. Rule changes apply to the next scan; historical
              scan results stay intact.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void reload()}
            disabled={scanning}
          >
            Refresh rules
          </Button>
        </div>

        {rules.length === 0 ? (
          <EmptyState
            title="No validation rules"
            description="Add a rule below to start checking this dataset."
          />
        ) : (
          <>
            <div className={styles.tableScroll}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Rule</th>
                    <th scope="col">Definition</th>
                    <th scope="col">Severity</th>
                    <th scope="col">Status</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rulePager.pageItems.map((rule) => {
                  const label = ruleTypeLabel(rule.ruleType)
                  const busy = ruleBusy === `toggle:${rule.id}` || ruleBusy === `severity:${rule.id}`
                  return (
                    <tr key={rule.id}>
                      <th scope="row">
                        {label}
                        {rule.columnName ? (
                          <span className={styles.cellSub}> · {rule.columnName}</span>
                        ) : null}
                      </th>
                      <td>{summarizeRule(rule)}</td>
                      <td>
                        <div className={styles.inlineControl}>
                          <Badge tone={severityTone(rule.severity)}>{rule.severity}</Badge>
                          <label className={styles.srOnly} htmlFor={`rule-severity-${rule.id}`}>
                            Severity for {label}
                            {rule.columnName ? ` on ${rule.columnName}` : ''}
                          </label>
                          <select
                            id={`rule-severity-${rule.id}`}
                            className={styles.selectSmall}
                            value={rule.severity}
                            disabled={busy}
                            onChange={(event) =>
                              void changeRuleSeverity(rule, event.target.value as Severity)
                            }
                          >
                            <option value="error">error</option>
                            <option value="warning">warning</option>
                            <option value="info">info</option>
                          </select>
                        </div>
                      </td>
                      <td>
                        <Badge tone={rule.enabled ? 'success' : 'neutral'}>
                          {rule.enabled ? 'Enabled' : 'Disabled'}
                        </Badge>
                      </td>
                      <td>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => void toggleRule(rule)}
                        >
                          {rule.enabled ? 'Disable' : 'Enable'}
                        </Button>
                      </td>
                    </tr>
                  )
                  })}
                </tbody>
              </table>
            </div>
            <Pagination
              page={rulePager.page}
              pageCount={rulePager.pageCount}
              onPageChange={rulePager.setPage}
              rangeStart={rulePager.rangeStart}
              rangeEnd={rulePager.rangeEnd}
              total={rulePager.total}
              itemLabel={rulePager.total === 1 ? 'rule' : 'rules'}
            />
          </>
        )}

        {ruleError ? (
          <Callout tone="danger" title="Rule update failed">
            <p>{ruleError}</p>
          </Callout>
        ) : null}
      </section>

      <section className={styles.card} aria-labelledby="add-rule-heading">
        <h2 id="add-rule-heading" className={styles.cardTitle}>
          Add a validation rule
        </h2>
        <form
          className={styles.formGrid}
          onSubmit={(event) => {
            event.preventDefault()
            void submitRule()
          }}
        >
          <div className={styles.field}>
            <label htmlFor="new-rule-type" className={styles.label}>
              Rule type
            </label>
            <select
              id="new-rule-type"
              className={styles.select}
              value={form.ruleType}
              disabled={ruleBusy === 'create'}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  ruleType: event.target.value as RuleType,
                  columnName: '',
                  columns: [],
                }))
              }
            >
              {RULE_TYPES.map((ruleType) => (
                <option key={ruleType} value={ruleType}>
                  {ruleTypeLabel(ruleType)}
                </option>
              ))}
            </select>
          </div>

          {ruleNeedsColumn(form.ruleType) ? (
            <div className={styles.field}>
              <label htmlFor="new-rule-column" className={styles.label}>
                Target column
              </label>
              <select
                id="new-rule-column"
                className={styles.select}
                value={form.columnName || columnNames[0] || ''}
                disabled={ruleBusy === 'create' || columnNames.length === 0}
                onChange={(event) =>
                  setForm((current) => ({ ...current, columnName: event.target.value }))
                }
              >
                {columnNames.length === 0 ? <option value="">No columns available</option> : null}
                {columnNames.map((column) => (
                  <option key={column} value={column}>
                    {column}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {form.ruleType === 'column_type' ? (
            <div className={styles.field}>
              <label htmlFor="new-rule-expected-type" className={styles.label}>
                Expected type
              </label>
              <select
                id="new-rule-expected-type"
                className={styles.select}
                value={form.expectedType}
                disabled={ruleBusy === 'create'}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    expectedType: event.target.value as RuleFormState['expectedType'],
                  }))
                }
              >
                <option value="string">string</option>
                <option value="number">number</option>
                <option value="boolean">boolean</option>
                <option value="date">date</option>
              </select>
            </div>
          ) : null}

          <div className={styles.field}>
            <label htmlFor="new-rule-severity" className={styles.label}>
              Severity
            </label>
            <select
              id="new-rule-severity"
              className={styles.select}
              value={form.severity}
              disabled={ruleBusy === 'create'}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  severity: event.target.value as Severity,
                }))
              }
            >
              <option value="error">error</option>
              <option value="warning">warning</option>
              <option value="info">info</option>
            </select>
          </div>

          {form.ruleType === 'required_columns' ? (
            <fieldset className={`${styles.field} ${styles.fieldWide}`}>
              <legend className={styles.label}>Required columns</legend>
              <div className={styles.checkboxGrid}>
                {columnNames.map((column) => (
                  <label key={column} className={styles.checkboxLabel}>
                    <input
                      type="checkbox"
                      checked={form.columns.includes(column)}
                      disabled={ruleBusy === 'create'}
                      onChange={() => toggleFormColumn(column)}
                    />
                    {column}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}

          {formError ? (
            <div className={styles.fieldWide}>
              <Callout tone="danger" title="Rule not created">
                <p>{formError}</p>
              </Callout>
            </div>
          ) : null}

          <div className={`${styles.actionsRow} ${styles.fieldWide}`}>
            <Button type="submit" disabled={ruleBusy === 'create' || columnNames.length === 0}>
              {ruleBusy === 'create' ? 'Adding rule…' : 'Add rule'}
            </Button>
            {form.ruleType === 'schema_change' ? (
              <span className={styles.muted}>
                Compares each new snapshot schema against its parent snapshot.
              </span>
            ) : null}
          </div>
        </form>
      </section>

      <section className={styles.card} aria-labelledby="scans-heading">
        <div className={styles.cardHeader}>
          <div>
            <h2 id="scans-heading" className={styles.cardTitle}>
              Validation scans
            </h2>
            <p className={styles.cardSubtitle}>
              Each scan evaluates all enabled rules against the current head snapshot and stores
              structured findings with row-level evidence.
            </p>
          </div>
          <Button onClick={() => void runScan()} disabled={scanning || !latestSnapshot}>
            {scanning ? 'Running scan…' : 'Run validation scan'}
          </Button>
        </div>

        {scanError ? (
          <Callout tone="danger" title="Validation scan failed">
            <p>{scanError}</p>
          </Callout>
        ) : null}

        {scans.length === 0 ? (
          <EmptyState
            title="No scans yet"
            description="Run a validation scan to evaluate the enabled rules against the latest snapshot."
          />
        ) : (
          <>
            <div className={styles.tableScroll}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Started</th>
                    <th scope="col">Target</th>
                    <th scope="col">Status</th>
                    <th scope="col">Rows</th>
                    <th scope="col">Rules (pass / fail)</th>
                    <th scope="col">Findings</th>
                    <th scope="col" />
                  </tr>
                </thead>
                <tbody>
                  {scanPager.pageItems.map((scan) => {
                    const selected = scan.id === effectiveScanId
                    return (
                      <tr key={scan.id} className={selected ? styles.rowSelected : undefined}>
                        <td>{formatDateTime(scan.startedAt)}</td>
                        <td>{scanTargetLabel(scan, snapshotVersions)}</td>
                        <td>
                          <Badge tone={scanStatusTone(scan.status)}>{scan.status}</Badge>
                        </td>
                        <td>{formatNumber(scan.rowCount)}</td>
                        <td>
                          {formatNumber(scan.rulesPassed)} / {formatNumber(scan.rulesFailed)} of{' '}
                          {formatNumber(scan.rulesEvaluated)}
                        </td>
                        <td>
                          <span className={styles.badgeRow}>
                            <Badge
                              tone={scan.summary.bySeverity.error > 0 ? 'danger' : 'neutral'}
                            >
                              {scan.summary.bySeverity.error} error
                            </Badge>
                            <Badge
                              tone={scan.summary.bySeverity.warning > 0 ? 'warning' : 'neutral'}
                            >
                              {scan.summary.bySeverity.warning} warning
                            </Badge>
                            <Badge tone="neutral">
                              {scan.summary.bySeverity.info} info
                            </Badge>
                          </span>
                        </td>
                        <td>
                          <Button
                            variant={selected ? 'primary' : 'secondary'}
                            size="sm"
                            aria-pressed={selected}
                            onClick={() => {
                              setSelectedScanId(scan.id)
                              setFindingsError(null)
                            }}
                          >
                            {selected ? 'Viewing' : 'View findings'}
                          </Button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <Pagination
              page={scanPager.page}
              pageCount={scanPager.pageCount}
              onPageChange={scanPager.setPage}
              rangeStart={scanPager.rangeStart}
              rangeEnd={scanPager.rangeEnd}
              total={scanPager.total}
              itemLabel={scanPager.total === 1 ? 'scan' : 'scans'}
            />

            {effectiveScan ? (
              <div className={styles.findingsPanel} aria-live="polite">
                <div className={styles.findingsHeader}>
                  <div>
                    <h3 className={styles.subTitle}>
                      Findings · {scanTargetLabel(effectiveScan, snapshotVersions)}
                    </h3>
                    <p className={styles.cardSubtitle}>
                      Started {formatDateTime(effectiveScan.startedAt)} · ruleset v
                      {effectiveScan.rulesetVersion} · rows scanned{' '}
                      {formatNumber(effectiveScan.rowCount)}
                    </p>
                  </div>
                  <Badge tone={scanStatusTone(effectiveScan.status)}>
                    {effectiveScan.status}
                  </Badge>
                </div>

                {selectedFindings === undefined ? (
                  findingsError ? (
                    <Callout tone="danger" title="Could not load findings">
                      <p>{findingsError}</p>
                    </Callout>
                  ) : (
                    <LoadingState message="Loading findings…" compact />
                  )
                ) : selectedFindings.length === 0 ? (
                  <Callout tone="success" title="No findings">
                    <p>All enabled rules passed for this scan target.</p>
                  </Callout>
                ) : (
                  <>
                    <ul className={styles.findingList}>
                      {findingPager.pageItems.map((finding) => (
                      <li key={finding.id} className={styles.findingCard}>
                        <div className={styles.findingHeader}>
                          <div className={styles.findingTitleRow}>
                            <Badge tone={severityTone(finding.severity)}>
                              {finding.severity}
                            </Badge>
                            <h4 className={styles.findingTitle}>{finding.title}</h4>
                            <span className={styles.muted}>
                              {formatNumber(finding.affectedRowCount)} affected row
                              {finding.affectedRowCount === 1 ? '' : 's'}
                            </span>
                          </div>
                          <span className={styles.monoMuted} title={finding.ruleId ?? undefined}>
                            {finding.ruleId ? `rule ${shortHash(finding.ruleId, 8)}` : 'structural'}
                          </span>
                        </div>
                        <p className={styles.findingExplanation}>{finding.explanation}</p>
                        {finding.evidence.column ||
                        finding.evidence.expected ||
                        finding.evidence.actual ? (
                          <dl className={styles.evidenceFacts}>
                            {finding.evidence.column ? (
                              <div>
                                <dt>Column</dt>
                                <dd>{finding.evidence.column}</dd>
                              </div>
                            ) : null}
                            {finding.evidence.expected ? (
                              <div>
                                <dt>Expected</dt>
                                <dd>{finding.evidence.expected}</dd>
                              </div>
                            ) : null}
                            {finding.evidence.actual ? (
                              <div>
                                <dt>Actual</dt>
                                <dd>{finding.evidence.actual}</dd>
                              </div>
                            ) : null}
                            <div>
                              <dt>Total affected</dt>
                              <dd>{formatNumber(finding.evidence.totalAffected)}</dd>
                            </div>
                          </dl>
                        ) : null}
                        {finding.evidence.sampleRows.length > 0 ? (
                          <div className={styles.tableScroll}>
                            <table className={styles.tableCompact}>
                              <thead>
                                <tr>
                                  <th scope="col">Row</th>
                                  <th scope="col">Evidence values</th>
                                </tr>
                              </thead>
                              <tbody>
                                {finding.evidence.sampleRows.map((sample, index) => (
                                  <tr key={`${finding.id}-${sample.rowNumber}-${index}`}>
                                    <td className={styles.rowNumber}>{sample.rowNumber}</td>
                                    <td>
                                      <code className={styles.evidenceCode}>
                                        {Object.entries(sample.values)
                                          .map(
                                            ([column, value]) =>
                                              `${column}=${value === null ? 'null' : JSON.stringify(value)}`,
                                          )
                                          .join(', ')}
                                      </code>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ) : null}
                        </li>
                      ))}
                    </ul>
                    <Pagination
                      page={findingPager.page}
                      pageCount={findingPager.pageCount}
                      onPageChange={findingPager.setPage}
                      rangeStart={findingPager.rangeStart}
                      rangeEnd={findingPager.rangeEnd}
                      total={findingPager.total}
                      itemLabel={findingPager.total === 1 ? 'finding' : 'findings'}
                    />
                  </>
                )}
              </div>
            ) : null}
          </>
        )}
      </section>
    </div>
  )
}
