import { defineMachine } from '@/utils/machine'

/**
 * A text file's contents in the file tab (``TextPreview``).
 *
 * - ``loading``: on their way (the first read, or Retry); a skeleton shows.
 * - ``shown``: ``text`` shows. When the file changes on disk it is read
 *   again with the old text still up, so a later read lands here as well.
 * - ``failed``: the last read failed with ``message``; Retry reads again.
 *
 * A read that was overtaken (another file, a newer change) is dropped by
 * the effect that started it, never handed to the machine.
 */
export type FileText =
  | { kind: 'loading' }
  | { kind: 'shown'; text: string }
  | { kind: 'failed'; message: string }

export type FileTextEvent =
  | { type: 'loaded'; text: string }
  | { type: 'failed'; message: string }
  | { type: 'retry' }

export const FILE_TEXT_LOADING: FileText = { kind: 'loading' }

const loaded = (_: FileText, e: { text: string }): FileText => ({ kind: 'shown', text: e.text })
const failed = (_: FileText, e: { message: string }): FileText => ({ kind: 'failed', message: e.message })

export const fileTextMachine = defineMachine<FileText, FileTextEvent>('file text', {
  loading: { loaded, failed },
  // A read after a change on disk replaces the text, or the failure replaces it.
  shown: { loaded, failed },
  failed: {
    retry: () => FILE_TEXT_LOADING,
    // The file changed on disk while the failure showed: it was read again.
    loaded,
    failed,
  },
})

export const fileTextStep = (s: FileText, e: FileTextEvent): FileText => fileTextMachine.transition(s, e)

/** The text to show, or ``null`` while there is none. */
export const shownText = (s: FileText): string | null => (s.kind === 'shown' ? s.text : null)
