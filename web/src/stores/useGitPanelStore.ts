import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { immer } from 'zustand/middleware/immer'

export interface WorkspaceGitState {
  expandedCommitSha: string | null
  expandedDiffs: string[]
  expandedCommitFiles: string[]
}

export const DEFAULT_WORKSPACE_STATE: WorkspaceGitState = {
  expandedCommitSha: null,
  expandedDiffs: [],
  expandedCommitFiles: [],
}

interface GitPanelStore {
  workspaces: Record<string, WorkspaceGitState>
  getWorkspaceState: (workspacePath: string) => WorkspaceGitState
  setExpandedCommitSha: (workspacePath: string, sha: string | null) => void
  setExpandedDiffs: (workspacePath: string, paths: string[]) => void
  toggleDiffExpanded: (workspacePath: string, path: string) => void
  setExpandedCommitFiles: (workspacePath: string, paths: string[]) => void
  toggleCommitFileExpanded: (workspacePath: string, path: string) => void
}

const ensureWorkspaceState = (state: { workspaces: Record<string, WorkspaceGitState> }, workspacePath: string) => {
  if (!state.workspaces[workspacePath]) {
    state.workspaces[workspacePath] = {
      expandedCommitSha: null,
      expandedDiffs: [],
      expandedCommitFiles: [],
    }
  }
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/**
 * One stored workspace, as any build wrote it. Builds before v3.68.0 kept
 * which of Changes and History the one Git tab showed (`subTab`); each is a
 * tab of its own now, so the field is dropped.
 */
function readWorkspaceState(value: unknown): WorkspaceGitState {
  const stored = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  return {
    expandedCommitSha: typeof stored.expandedCommitSha === 'string' ? stored.expandedCommitSha : null,
    expandedDiffs: strings(stored.expandedDiffs),
    expandedCommitFiles: strings(stored.expandedCommitFiles),
  }
}

export const useGitPanelStore = create<GitPanelStore>()(
  persist(
    immer((set, get) => ({
      workspaces: {},

      getWorkspaceState: (workspacePath) => {
        return get().workspaces[workspacePath] || DEFAULT_WORKSPACE_STATE
      },

      setExpandedCommitSha: (workspacePath, sha) => {
        set((state) => {
          ensureWorkspaceState(state, workspacePath)
          state.workspaces[workspacePath].expandedCommitSha = sha
        })
      },

      setExpandedDiffs: (workspacePath, paths) => {
        set((state) => {
          ensureWorkspaceState(state, workspacePath)
          state.workspaces[workspacePath].expandedDiffs = paths
        })
      },

      toggleDiffExpanded: (workspacePath, path) => {
        set((state) => {
          ensureWorkspaceState(state, workspacePath)
          const current = state.workspaces[workspacePath].expandedDiffs
          if (current.includes(path)) {
            state.workspaces[workspacePath].expandedDiffs = current.filter((p) => p !== path)
          } else {
            state.workspaces[workspacePath].expandedDiffs.push(path)
          }
        })
      },

      setExpandedCommitFiles: (workspacePath, paths) => {
        set((state) => {
          ensureWorkspaceState(state, workspacePath)
          state.workspaces[workspacePath].expandedCommitFiles = paths
        })
      },

      toggleCommitFileExpanded: (workspacePath, path) => {
        set((state) => {
          ensureWorkspaceState(state, workspacePath)
          const current = state.workspaces[workspacePath].expandedCommitFiles
          if (current.includes(path)) {
            state.workspaces[workspacePath].expandedCommitFiles = current.filter((p) => p !== path)
          } else {
            state.workspaces[workspacePath].expandedCommitFiles.push(path)
          }
        })
      },
    })),
    {
      name: 'oa.gitPanelStore',
      merge: (persisted, current) => {
        const stored = (persisted as { workspaces?: unknown } | undefined)?.workspaces
        const workspaces = stored && typeof stored === 'object' ? stored as Record<string, unknown> : {}
        return {
          ...current,
          workspaces: Object.fromEntries(Object.entries(workspaces).map(([path, value]) => [path, readWorkspaceState(value)])),
        }
      },
    }
  )
)
