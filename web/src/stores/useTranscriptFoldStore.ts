/**
 * Which transcript folds the reader opened, by fold key. A fold far from the
 * screen leaves the page (``AgentView/useTranscriptWindow``) and comes back
 * as a new component: it reads here whether it was open. In memory only: a
 * reload starts with every fold closed, as before.
 */
import { create } from 'zustand'

interface TranscriptFoldState {
  open: ReadonlySet<string>
  setOpen: (key: string, open: boolean) => void
}

export const useTranscriptFoldStore = create<TranscriptFoldState>((set) => ({
  open: new Set(),
  setOpen: (key, open) => set((state) => {
    if (state.open.has(key) === open) return state
    const next = new Set(state.open)
    if (open) next.add(key)
    else next.delete(key)
    return { open: next }
  }),
}))

export function foldWasOpen(key: string | undefined): boolean {
  return key !== undefined && useTranscriptFoldStore.getState().open.has(key)
}
