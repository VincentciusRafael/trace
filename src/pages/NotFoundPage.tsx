import { Link } from 'react-router-dom'
import { Page } from '@/components/layout/Page'

export function NotFoundPage() {
  return (
    <Page
      title="Page not found"
      description="The page you requested does not exist or has moved."
    >
      <p>
        <Link to="/">Back to datasets</Link>
      </p>
    </Page>
  )
}
