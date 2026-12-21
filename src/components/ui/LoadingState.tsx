import styles from './LoadingState.module.css'

interface LoadingStateProps {
  message?: string
  compact?: boolean
}

export function LoadingState({ message = 'Loading…', compact = false }: LoadingStateProps) {
  return (
    <div
      className={[styles.loading, compact ? styles.compact : ''].filter(Boolean).join(' ')}
      role="status"
      aria-live="polite"
    >
      <span className={styles.spinner} aria-hidden="true" />
      <span>{message}</span>
    </div>
  )
}
