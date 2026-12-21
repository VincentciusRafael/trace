import type { ReactNode } from 'react'
import styles from './Page.module.css'

interface PageProps {
  eyebrow?: ReactNode
  title: string
  description?: string
  actions?: ReactNode
  wide?: boolean
  children?: ReactNode
}

export function Page({ eyebrow, title, description, actions, wide = false, children }: PageProps) {
  return (
    <div className={[styles.page, wide ? styles.wide : ''].filter(Boolean).join(' ')}>
      <header className={styles.header}>
        <div className={styles.headerText}>
          {eyebrow ? <p className={styles.eyebrow}>{eyebrow}</p> : null}
          <h1 className={styles.title}>{title}</h1>
          {description ? <p className={styles.description}>{description}</p> : null}
        </div>
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </header>
      {children}
    </div>
  )
}
