import { Route, Routes } from 'react-router-dom'
import { AppShell } from '@/app/AppShell'
import { DashboardPage } from '@/pages/DashboardPage'
import { NotFoundPage } from '@/pages/NotFoundPage'
import { UploadPage } from '@/pages/UploadPage'
import { DatasetDetailPage } from '@/pages/dataset/DatasetDetailPage'

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<DashboardPage />} />
        <Route path="upload" element={<UploadPage />} />
        <Route path="datasets/:datasetId" element={<DatasetDetailPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  )
}
