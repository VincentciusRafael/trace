import type { ReactNode } from 'react'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Label, Line, LineChart, Pie, PieChart, PolarAngleAxis, RadialBar, RadialBarChart, XAxis, YAxis } from 'recharts'
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import type { DatasetSummary } from '@/services/workspace'
import styles from './DashboardCharts.module.css'

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

const findings: ChartConfig = {
  errors: { label: 'Errors', color: 'var(--chart-4)' },
  warnings: { label: 'Warnings', color: 'var(--chart-1)' },
}
const rules: ChartConfig = {
  passed: { label: 'Rules passed', color: 'var(--chart-3)' },
  failed: { label: 'Rules failed', color: 'var(--chart-4)' },
}
const events: ChartConfig = {
  snapshots: { label: 'Snapshots', color: 'var(--chart-2)' },
  scans: { label: 'Scans', color: 'var(--chart-5)' },
}
const statusConfig: ChartConfig = {
  passed: { label: 'Passed', color: 'var(--chart-3)' },
  failed: { label: 'Failed', color: 'var(--chart-4)' },
  unscanned: { label: 'Not scanned', color: 'var(--color-text-subtle)' },
  other: { label: 'Other', color: 'var(--chart-2)' },
}

const axis = { tickLine: false, axisLine: false, tickMargin: 8 } as const
const count = { ...axis, width: 30, allowDecimals: false } as const
const tip = (config: ChartConfig) => <ChartTooltip content={<ChartTooltipContent config={config} />} />
const legend = (config: ChartConfig) => <ChartLegend content={<ChartLegendContent config={config} />} />

interface CardProps { title: string; note: string; size: string; empty: boolean; loading: boolean; failed: boolean; children: ReactNode }

function Card({ title, note, size, empty, loading, failed, children }: CardProps) {
  return (
    <article className={`${styles.card} ${styles[size]}`}>
      <header>
        <h3>{title}</h3>
        <p>{note}</p>
      </header>
      {loading ? <div className={styles.skeleton} role="status" aria-label={`Loading ${title}`} />
        : failed ? <p className={styles.state}>Chart unavailable because datasets could not be loaded.</p>
        : empty ? <p className={styles.state}>No data yet. Upload a CSV to start.</p>
        : children}
    </article>
  )
}

export function DashboardCharts({ summaries, loading = false, failed = false }: {
  summaries: DatasetSummary[]; loading?: boolean; failed?: boolean
}) {
  // Stored scans of real snapshots only; repair candidate scans are excluded.
  const scans = summaries
    .flatMap(({ dataset, scans = [] }) =>
      scans.filter((s) => s.candidateHash === null).map((scan) => ({ scan, name: dataset.name })))
    .sort((a, b) => a.scan.startedAt.localeCompare(b.scan.startedAt))
  const snapshots = summaries.flatMap((item) => item.snapshots ?? [])

  const state = { loading, failed }
  const perScan = scans.slice(-14).map(({ scan, name }) => ({
    id: scan.id,
    date: day(scan.startedAt),
    title: `${name}, ${day(scan.startedAt)}`,
    errors: scan.summary.bySeverity.error,
    warnings: scan.summary.bySeverity.warning,
    passed: scan.rulesPassed,
    failed: scan.rulesFailed,
  }))
  const dateOf = (id: string) => perScan.find((row) => row.id === id)?.date ?? ''

  const counts: Record<string, number> = { passed: 0, failed: 0, unscanned: 0, other: 0 }
  for (const { latestScan } of summaries) {
    const key = !latestScan ? 'unscanned' : latestScan.status === 'passed' || latestScan.status === 'failed' ? latestScan.status : 'other'
    counts[key] = (counts[key] ?? 0) + 1
  }
  const statuses = Object.entries(counts).filter(([, value]) => value > 0).map(([status, value]) => ({ status, value }))

  const evaluated = summaries.reduce((sum, s) => sum + (s.latestScan?.rulesEvaluated ?? 0), 0)
  const passed = summaries.reduce((sum, s) => sum + (s.latestScan?.rulesPassed ?? 0), 0)
  const rate = evaluated ? Math.round((passed / evaluated) * 100) : 0

  const comparison = summaries
    .map((s) => ({ id: s.dataset.id, name: s.dataset.name, title: s.dataset.name, errors: s.errorFindings, warnings: s.warningFindings }))
    .sort((a, b) => b.errors + b.warnings - (a.errors + a.warnings))
    .slice(0, 6)

  const stamped = [
    ...snapshots.map((s) => ({ at: s.createdAt, type: 'snapshots' as const })),
    ...scans.map(({ scan }) => ({ at: scan.startedAt, type: 'scans' as const })),
  ].sort((a, b) => a.at.localeCompare(b.at))
  const days = new Map<string, { date: string; title: string; snapshots: number; scans: number }>()
  for (const event of stamped) {
    const date = day(event.at)
    const key = date + new Date(event.at).getFullYear()
    const row = days.get(key) ?? { date, title: date, snapshots: 0, scans: 0 }
    row[event.type] += 1
    days.set(key, row)
  }
  const activity = [...days.values()].slice(-14)

  return (
    <section className={styles.grid} aria-label="Analytics">
      <Card {...state} size="main" title="Findings trend" note="Errors and warnings in the last 14 scans" empty={!perScan.length}>
        <ChartContainer config={findings} label="Findings trend area chart">
          <AreaChart accessibilityLayer data={perScan}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="id" tickFormatter={dateOf} {...axis} minTickGap={24} />
            <YAxis {...count} />
            {tip(findings)}
            {legend(findings)}
            {Object.keys(findings).map((key) => (
              <Area key={key} dataKey={key} type="monotone" stackId="a" stroke={`var(--color-${key})`} fill={`var(--color-${key})`} fillOpacity={0.22} strokeWidth={2} dot={perScan.length === 1} />
            ))}
          </AreaChart>
        </ChartContainer>
      </Card>

      <Card {...state} size="side" title="Scan status" note="Latest scan of each dataset" empty={!summaries.length}>
        <ChartContainer config={statusConfig} label="Scan status donut chart">
          <PieChart accessibilityLayer>
            {tip(statusConfig)}
            <Pie data={statuses} dataKey="value" nameKey="status" innerRadius={62} outerRadius={88} strokeWidth={2} stroke="var(--color-surface)">
              {statuses.map((s) => <Cell key={s.status} fill={`var(--color-${s.status})`} />)}
              <Label position="center" value={summaries.length} fill="var(--color-text)" fontSize={28} fontWeight={800} />
            </Pie>
            <ChartLegend content={<ChartLegendContent config={Object.fromEntries(statuses.map((s) => [s.status, { color: statusConfig[s.status]?.color, label: `${statusConfig[s.status]?.label} (${s.value})` }]))} />} />
          </PieChart>
        </ChartContainer>
      </Card>

      <Card {...state} size="side" title="Rule pass rate" note={`${passed} of ${evaluated} rules in the latest scans`} empty={!evaluated}>
        <ChartContainer config={rules} label={`Rule pass rate ${rate} percent`}>
          <RadialBarChart data={[{ rate }]} innerRadius={74} outerRadius={104} startAngle={90} endAngle={-270}>
            <PolarAngleAxis type="number" domain={[0, 100]} tick={false} />
            <RadialBar dataKey="rate" background={{ fill: 'var(--color-surface-strong)' }} fill="var(--color-passed)" cornerRadius={8} />
            <text x="50%" y="50%" textAnchor="middle" dominantBaseline="middle" fill="var(--color-text)" fontSize={30} fontWeight={800}>{rate}%</text>
          </RadialBarChart>
        </ChartContainer>
      </Card>

      <Card {...state} size="main" title="Rule results" note="Rules passed and failed per scan" empty={!perScan.length}>
        <ChartContainer config={rules} label="Rule results line chart">
          <LineChart accessibilityLayer data={perScan}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="id" tickFormatter={dateOf} {...axis} minTickGap={24} />
            <YAxis {...count} />
            {tip(rules)}
            {legend(rules)}
            {Object.keys(rules).map((key) => (
              <Line key={key} dataKey={key} type="monotone" stroke={`var(--color-${key})`} strokeWidth={2} dot={perScan.length === 1} />
            ))}
          </LineChart>
        </ChartContainer>
      </Card>

      <Card {...state} size="half" title="Findings by dataset" note="Top six in the latest scans" empty={!comparison.length}>
        <ChartContainer config={findings} label="Findings by dataset bar chart">
          <BarChart accessibilityLayer data={comparison} layout="vertical">
            <CartesianGrid horizontal={false} />
            <XAxis type="number" {...axis} allowDecimals={false} />
            <YAxis type="category" dataKey="id" {...axis} width={112} tickFormatter={(id: string) => {
              const name = comparison.find((row) => row.id === id)?.name ?? ''
              return name.length > 13 ? `${name.slice(0, 12)}…` : name
            }} />
            {tip(findings)}
            {legend(findings)}
            <Bar dataKey="errors" stackId="a" fill="var(--color-errors)" radius={4} maxBarSize={18} />
            <Bar dataKey="warnings" stackId="a" fill="var(--color-warnings)" radius={4} maxBarSize={18} />
          </BarChart>
        </ChartContainer>
      </Card>

      <Card {...state} size="half" title="Activity timeline" note="Last 14 days that had activity" empty={!activity.length}>
        <ChartContainer config={events} label="Activity bar chart">
          <BarChart accessibilityLayer data={activity}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="date" {...axis} minTickGap={12} />
            <YAxis {...count} />
            {tip(events)}
            {legend(events)}
            <Bar dataKey="snapshots" fill="var(--color-snapshots)" radius={4} maxBarSize={20} />
            <Bar dataKey="scans" fill="var(--color-scans)" radius={4} maxBarSize={20} />
          </BarChart>
        </ChartContainer>
      </Card>
    </section>
  )
}
