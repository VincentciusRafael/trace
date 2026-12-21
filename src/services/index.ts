import { createWorkspaceService, type WorkspaceService } from './workspace'
import { getSupabaseClient } from './supabase/client'
import { createSupabaseRepositories } from './supabase/repositories'

let cachedService: WorkspaceService | null = null

/** Lazily creates the Supabase-backed workspace service (throws if Supabase env vars are missing). */
export function getWorkspaceService(): WorkspaceService {
  cachedService ??= createWorkspaceService(createSupabaseRepositories(getSupabaseClient()))
  return cachedService
}
