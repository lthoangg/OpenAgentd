/**
 * Sessions whose latest turn ended while nobody was looking at them.
 *
 * Client-only: the server keeps no read state. Every window hears the same
 * ``session_turn_completed`` events and marks sessions it is not showing; a
 * window showing one (while visible) clears it. Persisted so a reload keeps
 * the marks, and shared through the ``storage`` event so reading a session in
 * one window clears it in the others. Sessions that finish while the app is
 * closed are not marked.
 *
 * In the desktop app, reading also reaches the notch island: a read
 * here is reported to the shell (``session_read``), and a session read
 * there (or in a window on another origin) arrives as ``session-read`` and
 * clears the mark here without being reported back.
 */
import { useEffect } from 'react'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { useDocumentVisible } from '@/hooks/use-document-visible'
import { isDesktopShell } from '@/lib/desktop-shell'
import { sessionKey } from '@/lib/session-key'

export const UNREAD_STORAGE_KEY = 'oa.unread-sessions.v1'
/** The shell's event: a session was read in the notch or another window. */
export const SESSION_READ_EVENT = 'session-read'
const MAX_UNREAD = 200

interface UnreadState {
  /** Oldest first; capped so deleted sessions cannot pile up forever. */
  ids: string[]
  /** The unread sessions whose latest turn ended in an error (a subset of `ids`). */
  failed: string[]
  markUnread: (sessionId: string, options?: { failed?: boolean }) => void
  /** Read here: cleared, and reported to the desktop shell. */
  markRead: (sessionId: string) => void
  /** Read elsewhere (the shell said so): cleared, not reported back. */
  applyRemoteRead: (sessionId: string) => void
}

/** Tell the desktop shell, which clears the notch and the other windows. */
function reportRead(sessionId: string): void {
  if (!isDesktopShell()) return
  // no-restricted-imports exceptions (.oxlintrc.json): the unread store
  // reports a read to the shell and hears reads from it; the two shell
  // touches stay with the state they clear.
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('session_read', { sessionId }))
    .catch(() => {})
}

export const useUnreadStore = create<UnreadState>()(
  persist(
    (set, get) => ({
      ids: [],
      failed: [],
      markUnread: (sessionId, options) => {
        const ids = get().ids.includes(sessionId) ? get().ids : [...get().ids, sessionId].slice(-MAX_UNREAD)
        // The latest turn decides: a clean finish clears an earlier failure.
        const others = get().failed.filter((id) => id !== sessionId && ids.includes(id))
        const failed = options?.failed ? [...others, sessionId] : others
        if (ids === get().ids && failed.length === get().failed.length && failed.every((id, i) => id === get().failed[i])) return
        set({ ids, failed })
      },
      markRead: (sessionId) => {
        if (!get().ids.includes(sessionId)) return
        set({ ids: get().ids.filter((id) => id !== sessionId), failed: get().failed.filter((id) => id !== sessionId) })
        reportRead(sessionId)
      },
      applyRemoteRead: (sessionId) => {
        const key = sessionKey(sessionId)
        const ids = get().ids.filter((id) => sessionKey(id) !== key)
        if (ids.length !== get().ids.length) set({ ids, failed: get().failed.filter((id) => sessionKey(id) !== key) })
      },
    }),
    {
      name: UNREAD_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ ids: state.ids, failed: state.failed }),
      merge: (persisted, current) => {
        const stored = persisted as { ids?: unknown; failed?: unknown } | undefined
        if (!Array.isArray(stored?.ids)) return current
        const ids = stored.ids.filter((id): id is string => typeof id === 'string')
        const failed = Array.isArray(stored.failed) ? stored.failed.filter((id): id is string => typeof id === 'string' && ids.includes(id)) : []
        return { ...current, ids, failed }
      },
    },
  ),
)

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === UNREAD_STORAGE_KEY) void useUnreadStore.persist.rehydrate()
  })
}

let stopSessionReadSync: (() => void) | null = null

/** Hear reads from the desktop shell. Install once at startup; a no-op elsewhere. */
export function installSessionReadSync(): () => void {
  if (stopSessionReadSync) return stopSessionReadSync
  if (typeof window === 'undefined' || !isDesktopShell()) return () => {}
  let stopped = false
  let unlisten: (() => void) | undefined
  void import('@tauri-apps/api/event')
    .then(({ listen }) => listen<{ sessionId?: unknown }>(SESSION_READ_EVENT, ({ payload }) => {
      if (typeof payload?.sessionId === 'string') useUnreadStore.getState().applyRemoteRead(payload.sessionId)
    }))
    .then((stop) => {
      if (stopped) stop()
      else unlisten = stop
    })
    .catch(() => {})
  stopSessionReadSync = () => {
    stopped = true
    unlisten?.()
    stopSessionReadSync = null
  }
  return stopSessionReadSync
}

/** Clears the unread mark of the session on screen, now and whenever it returns. */
export function useMarkSessionRead(sessionId: string | null | undefined): void {
  const unread = useUnreadStore((state) => (sessionId ? state.ids.includes(sessionId) : false))
  const visible = useDocumentVisible()

  useEffect(() => {
    if (sessionId && unread && visible) useUnreadStore.getState().markRead(sessionId)
  }, [sessionId, unread, visible])
}
