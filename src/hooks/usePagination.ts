import { useMemo, useState } from 'react'

export interface PaginationResult<T> {
  page: number
  pageCount: number
  pageItems: T[]
  total: number
  rangeStart: number
  rangeEnd: number
  setPage: (page: number) => void
  nextPage: () => void
  previousPage: () => void
}

/**
 * Client-side pagination for an already-loaded list. Keeps the requested page
 * clamped to the available range, so filtering or deleting items never leaves
 * the view on an empty page.
 */
export function usePagination<T>(items: T[], pageSize = 10): PaginationResult<T> {
  const [requestedPage, setRequestedPage] = useState(1)
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize))
  const page = Math.min(Math.max(1, requestedPage), pageCount)
  const start = (page - 1) * pageSize
  const pageItems = useMemo(
    () => items.slice(start, start + pageSize),
    [items, start, pageSize],
  )

  return {
    page,
    pageCount,
    pageItems,
    total: items.length,
    rangeStart: items.length === 0 ? 0 : start + 1,
    rangeEnd: start + pageItems.length,
    setPage: (next: number) => setRequestedPage(Math.min(Math.max(1, next), pageCount)),
    nextPage: () => setRequestedPage(Math.min(page + 1, pageCount)),
    previousPage: () => setRequestedPage(Math.max(page - 1, 1)),
  }
}
