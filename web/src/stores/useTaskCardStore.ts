/**
 * What the notices column holds besides one-line notices: the task cards
 * (``components/task-cards/TaskCard``). One is open at a time; a task that
 * goes on while folded shows its line instead.
 */
import { create } from 'zustand'

import { onApiBaseUrlChange } from '@/api/base-url'
import type { ProviderInfo } from '@/api/client'

export interface ReleaseNotesRequest {
  version: string
  /** Shown until the GitHub release body loads, or if it fails. */
  fallbackNotes?: string | null
}

export interface SignInRequest {
  provider: ProviderInfo
  /** Reconnect this stored account; without it a new account is added. */
  credentialId?: string
  /** Display name of the account being reconnected. */
  accountLabel?: string
  /**
   * The sign-in is the provider's single connection (no account list): its
   * provider-wide usage is what a successful login renews.
   */
  renewsProviderSignIn?: boolean
}

/** A sign-in under way; ``attempt`` tells it from a later one of its provider. */
export type SignInTask = SignInRequest & { attempt: number }

interface TaskCardState {
  /** The version whose release notes are open. */
  notes: ReleaseNotesRequest | null
  /** Provider sign-ins under way, at most one per provider. */
  signIns: SignInTask[]
  /** The task whose card is open (``signInTask``); the others are folded. */
  open: string | null
  showNotes: (notes: ReleaseNotesRequest) => void
  closeNotes: () => void
  /** Open the sign-in already waiting for this account, else start one. */
  startSignIn: (request: SignInRequest) => void
  /** End that attempt only: a late answer of one called off leaves the next alone. */
  endSignIn: (attempt: number) => void
  openTask: (task: string) => void
  foldTask: (task: string) => void
}

export const signInTask = (providerId: string) => `sign-in:${providerId}`

let attempts = 0

export const useTaskCardStore = create<TaskCardState>((set) => ({
  notes: null,
  signIns: [],
  open: null,
  showNotes: (notes) => set({ notes, open: null }),
  closeNotes: () => set({ notes: null }),
  startSignIn: (request) => set((s) => {
    const { id } = request.provider
    const waiting = s.signIns.some((r) => r.provider.id === id && r.credentialId === request.credentialId)
    return {
      // Another account of the same provider takes the place of the one waiting.
      signIns: waiting ? s.signIns : [...s.signIns.filter((r) => r.provider.id !== id), { ...request, attempt: ++attempts }],
      open: signInTask(id),
      notes: null,
    }
  }),
  endSignIn: (attempt) => set((s) => {
    const ended = s.signIns.find((r) => r.attempt === attempt)
    if (!ended) return s
    return {
      signIns: s.signIns.filter((r) => r !== ended),
      open: s.open === signInTask(ended.provider.id) ? null : s.open,
    }
  }),
  openTask: (task) => set({ open: task, notes: null }),
  foldTask: (task) => set((s) => (s.open === task ? { open: null } : s)),
}))

// A sign-in belongs to the server it was started on.
onApiBaseUrlChange(() => useTaskCardStore.setState({ signIns: [], open: null }))
