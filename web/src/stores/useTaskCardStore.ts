/**
 * What the notices column holds besides one-line notices: the task cards
 * (``components/task-cards/TaskCard``). One is open at a time; a task that
 * goes on while folded shows its line instead.
 *
 * One opened from a Settings page is drawn in that page (``slot``), with a
 * way back to it, as long as that page is on screen: in the column it would
 * cover Settings and its Close. Going to another page folds it.
 */
import { create } from 'zustand'

import { onApiBaseUrlChange } from '@/api/base-url'
import type { ProviderInfo } from '@/api/client'
import { useSettingsStore, type SettingsSection } from './useSettingsStore'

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

/** Which device shows the invitation: this computer, or this phone. */
export type InviteFrom = 'computer' | 'phone'

interface TaskCardState {
  /** The version whose release notes are open. */
  notes: ReleaseNotesRequest | null
  /** Provider sign-ins under way, at most one per provider. */
  signIns: SignInTask[]
  /** The invitation for a new device, at most one. */
  invite: { from: InviteFrom; attempt: number } | null
  /** The task whose card is open (``signInTask``, ``INVITE_TASK``); the others are folded. */
  open: string | null
  /** The Settings page the open card was asked for on, or null. */
  page: SettingsSection | null
  /** Where the Settings page on screen draws it. */
  slot: HTMLElement | null
  setSlot: (slot: HTMLElement | null) => void
  /** Settings shows this page: a card that belongs elsewhere folds. */
  pageShown: (page: SettingsSection) => void
  /** Fold the open task, close the open notes. */
  leave: () => void
  showNotes: (notes: ReleaseNotesRequest) => void
  closeNotes: () => void
  /** Open the sign-in already waiting for this account, else start one. */
  startSignIn: (request: SignInRequest) => void
  /** End that attempt only: a late answer of one called off leaves the next alone. */
  endSignIn: (attempt: number) => void
  /** Open the invitation already under way, else start one. */
  startInvite: (from: InviteFrom) => void
  endInvite: (attempt: number) => void
  openTask: (task: string) => void
  foldTask: (task: string) => void
}

export const signInTask = (providerId: string) => `sign-in:${providerId}`

export const INVITE_TASK = 'invite'

let attempts = 0

const pageNow = (): SettingsSection | null => {
  const { open, section } = useSettingsStore.getState()
  return open ? section : null
}

export const useTaskCardStore = create<TaskCardState>((set) => ({
  notes: null,
  signIns: [],
  invite: null,
  open: null,
  page: null,
  slot: null,
  setSlot: (slot) => set({ slot }),
  pageShown: (page) => set((s) => (s.page === page ? s : { notes: null, open: null })),
  leave: () => set({ notes: null, open: null }),
  showNotes: (notes) => set({ notes, open: null, page: pageNow() }),
  closeNotes: () => set({ notes: null }),
  startSignIn: (request) => set((s) => {
    const { id } = request.provider
    const waiting = s.signIns.some((r) => r.provider.id === id && r.credentialId === request.credentialId)
    return {
      // Another account of the same provider takes the place of the one waiting.
      signIns: waiting ? s.signIns : [...s.signIns.filter((r) => r.provider.id !== id), { ...request, attempt: ++attempts }],
      open: signInTask(id),
      page: pageNow(),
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
  startInvite: (from) => set((s) => ({
    invite: s.invite ?? { from, attempt: ++attempts },
    open: INVITE_TASK,
    page: pageNow(),
    notes: null,
  })),
  endInvite: (attempt) => set((s) => (s.invite?.attempt === attempt
    ? { invite: null, open: s.open === INVITE_TASK ? null : s.open }
    : s)),
  openTask: (task) => set({ open: task, page: pageNow(), notes: null }),
  foldTask: (task) => set((s) => (s.open === task ? { open: null } : s)),
}))

// A sign-in belongs to the server it was started on; an invitation to this
// device's own account.
onApiBaseUrlChange(() => useTaskCardStore.setState((s) => ({ signIns: [], open: s.open === INVITE_TASK ? s.open : null })))

/** The Settings page's place for the open card, while it is the page that asked for it. */
export function useTaskSlot(): HTMLElement | null {
  const page = useTaskCardStore((s) => s.page)
  const slot = useTaskCardStore((s) => s.slot)
  const shown = useSettingsStore((s) => s.open && s.section === page)
  return shown ? slot : null
}
