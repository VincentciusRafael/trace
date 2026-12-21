import styles from './Pagination.module.css'

export interface PaginationProps {
  page: number
  pageCount: number
  onPageChange: (page: number) => void
  rangeStart: number
  rangeEnd: number
  total: number
  itemLabel?: string
  className?: string
}

type PageSlot = number | 'gap-start' | 'gap-end'

const MAX_PAGE_BUTTONS = 7

function pageSlots(page: number, pageCount: number): PageSlot[] {
  if (pageCount <= MAX_PAGE_BUTTONS) {
    return Array.from({ length: pageCount }, (_, index) => index + 1)
  }

  const slots: PageSlot[] = [1]
  const start = Math.max(2, page - 1)
  const end = Math.min(pageCount - 1, page + 1)

  if (start > 2) slots.push('gap-start')
  for (let value = start; value <= end; value += 1) slots.push(value)
  if (end < pageCount - 1) slots.push('gap-end')
  slots.push(pageCount)

  return slots
}

export function Pagination({
  page,
  pageCount,
  onPageChange,
  rangeStart,
  rangeEnd,
  total,
  itemLabel = 'items',
  className,
}: PaginationProps) {
  if (pageCount <= 1) return null

  const slots = pageSlots(page, pageCount)
  const classes = [styles.pagination, className].filter(Boolean).join(' ')

  return (
    <nav className={classes} aria-label={`Pagination for ${itemLabel}`}>
      <p className={styles.summary} aria-live="polite">
        Showing <strong>{rangeStart}–{rangeEnd}</strong> of <strong>{total}</strong> {itemLabel}
      </p>

      <div className={styles.controls}>
        <button
          type="button"
          className={styles.arrow}
          onClick={() => onPageChange(page - 1)}
          disabled={page <= 1}
          aria-label="Previous page"
        >
          ‹ Prev
        </button>

        {slots.map((slot) =>
          typeof slot === 'number' ? (
            <button
              key={slot}
              type="button"
              className={[styles.pageButton, slot === page ? styles.current : '']
                .filter(Boolean)
                .join(' ')}
              onClick={() => onPageChange(slot)}
              aria-current={slot === page ? 'page' : undefined}
              aria-label={`Page ${slot}`}
            >
              {slot}
            </button>
          ) : (
            <span key={slot} className={styles.gap} aria-hidden="true">
              …
            </span>
          ),
        )}

        <button
          type="button"
          className={styles.arrow}
          onClick={() => onPageChange(page + 1)}
          disabled={page >= pageCount}
          aria-label="Next page"
        >
          Next ›
        </button>
      </div>
    </nav>
  )
}
