import type { DatasetWorkspace, WorkspaceService } from '@/services/workspace'

export interface WorkspaceTabProps {
  workspace: DatasetWorkspace
  service: WorkspaceService
  reload: () => Promise<void>
}

export type ReloadWorkspace = () => Promise<void>
