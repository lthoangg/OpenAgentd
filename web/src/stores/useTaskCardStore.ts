/**
 * What the notices column holds besides one-line notices: the task cards
 * (``components/task-cards/TaskCard``). One is open at a time.
 */
import { create } from 'zustand'

export interface ReleaseNotesRequest {
  version: string
  /** Shown until the GitHub release body loads, or if it fails. */
  fallbackNotes?: string | null
}

interface TaskCardState {
  /** The version whose release notes are open. */
  notes: ReleaseNotesRequest | null
  showNotes: (notes: ReleaseNotesRequest) => void
  closeNotes: () => void
}

export const useTaskCardStore = create<TaskCardState>((set) => ({
  notes: null,
  showNotes: (notes) => set({ notes }),
  closeNotes: () => set({ notes: null }),
}))
