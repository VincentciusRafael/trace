import type { ReactNode } from 'react'
import styles from './Callout.module.css'

export type CalloutTone = 'info' | 'danger' | 'warning' | 'success'

interface CalloutProps {
  tone?: CalloutTone
  title: string
  children: ReactNode
}

export function Callout({ tone = 'info', title, children }: CalloutProps) {
  return (
    <div className={`${styles.callout} ${styles[tone] ?? ''}`}>
      <p className={styles.title}>{title}</p>
      <div className={styles.body}>{children}</div>
    </div>
  )
}
