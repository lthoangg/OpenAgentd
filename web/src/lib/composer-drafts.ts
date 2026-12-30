/**
 * Composer text per session (and per folder for a new-session draft).
 * Persisted so a reload or a renderer crash does not lose a half-written
 * prompt (attachments are not: they are `File`s). The chat view writes it;
 * the sidebar reads it to mark sessions with unsent text.
 */
import { useCallback, useSyncExternalStore } from 'react'
import { createPersistedDraftMap } from '@/lib/composer/persisted-drafts'

export interface SessionDraft {
  value: string
  /** The ``@path`` tokens in ``value`` that attach their files. */
  mentions?: string[]
}

export const composerDrafts = createPersistedDraftMap<SessionDraft>({ storageKey: 'oa.drafts.composer.v1', max: 50 })

/** The first line of a session's unsent text, or `null` when there is none. */
function composerDraftPreview(sessionId: string): string | null {
  const value = composerDrafts.get(sessionId)?.value
  const line = value?.split('\n').find((l) => l.trim() && !l.startsWith('<pasted-text'))?.trim()
  if (line) return line.length > 80 ? `${line.slice(0, 79)}…` : line
  return value?.trim() ? 'Pasted text' : null
}

/** Re-renders when the session's draft appears, changes or goes. */
export function useComposerDraftPreview(sessionId: string): string | null {
  const get = useCallback(() => composerDraftPreview(sessionId), [sessionId])
  return useSyncExternalStore(composerDrafts.watch, get, () => null)
}
