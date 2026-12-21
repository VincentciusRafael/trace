/* shadcn/ui chart primitives, ported from Tailwind to CSS Modules. */
import type { CSSProperties, ReactElement, ReactNode } from 'react'
import { Legend, ResponsiveContainer, Tooltip } from 'recharts'
import styles from './chart.module.css'

export type ChartConfig = Record<string, { label: string; color?: string }>

export function ChartContainer({ config, label, children }: {
  config: ChartConfig; label: string; children: ReactElement
}) {
  const vars = Object.fromEntries(
    Object.entries(config).map(([key, item]) => [`--color-${key}`, item.color]),
  ) as CSSProperties
  return (
    <div className={styles.container} style={vars} role="group" aria-label={label}>
      <ResponsiveContainer initialDimension={{ width: 320, height: 240 }}>{children}</ResponsiveContainer>
    </div>
  )
}

export const ChartTooltip = Tooltip
export const ChartLegend = Legend

interface Item { dataKey?: unknown; name?: unknown; value?: unknown; color?: string; payload?: Record<string, unknown> }

export function ChartTooltipContent({ active, payload, config }: {
  active?: boolean; payload?: readonly Item[]; config: ChartConfig
}) {
  if (!active || !payload?.length) return null
  const title = payload[0]?.payload?.title as ReactNode
  return (
    <div className={styles.tooltip}>
      {title ? <strong>{title}</strong> : null}
      {payload.map((item) => {
        const key = String(config[String(item.dataKey)] ? item.dataKey : item.name)
        return (
          <div key={key}>
            <i style={{ background: config[key]?.color ?? item.color }} />
            <span>{config[key]?.label ?? key}</span>
            <b>{String(item.value)}</b>
          </div>
        )
      })}
    </div>
  )
}

export function ChartLegendContent({ config }: { config: ChartConfig }) {
  return (
    <ul className={styles.legend}>
      {Object.entries(config).map(([key, item]) => (
        <li key={key}><i style={{ background: item.color }} />{item.label}</li>
      ))}
    </ul>
  )
}
