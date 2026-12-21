import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { usePagination } from '@/hooks/usePagination'
import { Pagination } from './Pagination'

function PagedList({ items, pageSize = 10 }: { items: string[]; pageSize?: number }) {
  const pager = usePagination(items, pageSize)
  return (
    <>
      <ul data-testid="items">
        {pager.pageItems.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <Pagination
        page={pager.page}
        pageCount={pager.pageCount}
        onPageChange={pager.setPage}
        rangeStart={pager.rangeStart}
        rangeEnd={pager.rangeEnd}
        total={pager.total}
        itemLabel="rows"
      />
    </>
  )
}

const items = Array.from({ length: 25 }, (_, index) => `row-${index + 1}`)

describe('Pagination', () => {
  it('renders nothing when everything fits on one page', () => {
    render(<PagedList items={items.slice(0, 4)} />)
    expect(screen.queryByRole('navigation', { name: /pagination/i })).not.toBeInTheDocument()
  })

  it('walks through pages and disables the arrows at the bounds', async () => {
    const user = userEvent.setup()
    render(<PagedList items={items} />)

    expect(screen.getByText(/Showing/)).toHaveTextContent('Showing 1–10 of 25 rows')
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Page 2' }))
    expect(screen.getByText(/Showing/)).toHaveTextContent('Showing 11–20 of 25 rows')
    expect(screen.getAllByTestId('items')[0]?.children).toHaveLength(10)

    await user.click(screen.getByRole('button', { name: 'Next page' }))
    expect(screen.getByText(/Showing/)).toHaveTextContent('Showing 21–25 of 25 rows')
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Page 3' })).toHaveAttribute('aria-current', 'page')
  })

  it('clamps back to the first page when the list shrinks', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<PagedList items={items} />)

    await user.click(screen.getByRole('button', { name: 'Page 3' }))
    expect(screen.getByText(/Showing/)).toHaveTextContent('Showing 21–25 of 25 rows')

    rerender(<PagedList items={items.slice(0, 3)} />)
    expect(screen.getByTestId('items').children).toHaveLength(3)
    expect(screen.queryByRole('navigation', { name: /pagination/i })).not.toBeInTheDocument()
  })
})
