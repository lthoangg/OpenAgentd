import type { ReleaseNotes } from '@/lib/updater'
import { defineMachine } from '@/utils/machine'

/**
 * The release notes a "See release notes" dialog shows
 * (``ReleaseNotesDialog``): each open (and Retry) asks GitHub again, and the
 * notes read last stay on screen meanwhile and after a failure.
 *
 * ``n`` is the request's generation: each ``load`` makes the next, and an
 * answer carries the ``n`` it was asked with, so the answer to an earlier
 * open that comes in late is dropped.
 */
export type ReleaseNotesLoad =
  | { kind: 'idle'; n: number }
  | { kind: 'loading'; n: number; notes: ReleaseNotes | null }
  | { kind: 'loaded'; n: number; notes: ReleaseNotes }
  | { kind: 'failed'; n: number; notes: ReleaseNotes | null }

export type ReleaseNotesEvent =
  | { type: 'load' }
  | { type: 'loaded'; n: number; notes: ReleaseNotes }
  | { type: 'failed'; n: number }

export const NO_RELEASE_NOTES: ReleaseNotesLoad = { kind: 'idle', n: 0 }

const notesOf = (s: ReleaseNotesLoad): ReleaseNotes | null => (s.kind === 'idle' ? null : s.notes)
const load = (s: ReleaseNotesLoad): ReleaseNotesLoad => ({ kind: 'loading', n: s.n + 1, notes: notesOf(s) })
/** An answer to an earlier request: a later one is on its way, or came first. */
const stale = (s: ReleaseNotesLoad): ReleaseNotesLoad => s

export const releaseNotesMachine = defineMachine<ReleaseNotesLoad, ReleaseNotesEvent>('release notes', {
  idle: { load },
  loading: {
    // Opened again before the first answer: ask once more.
    load,
    loaded: (s, e) => (e.n === s.n ? { kind: 'loaded', n: s.n, notes: e.notes } : s),
    failed: (s, e) => (e.n === s.n ? { kind: 'failed', n: s.n, notes: s.notes } : s),
  },
  loaded: { load, loaded: stale, failed: stale },
  failed: { load, loaded: stale, failed: stale },
})

export const releaseNotesStep = (s: ReleaseNotesLoad, e: ReleaseNotesEvent): ReleaseNotesLoad => releaseNotesMachine.transition(s, e)

export const releaseNotesOf = notesOf

export const releaseNotesFailed = (s: ReleaseNotesLoad): boolean => s.kind === 'failed'
