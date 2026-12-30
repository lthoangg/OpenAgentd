/** The task cards of the notices column (``components/task-cards/TaskCard``), nearest its edge. */
import { AnimatePresence, m } from 'framer-motion'

import { useReducedMotion } from '@/hooks/useReducedMotion'
import { lazySurface } from '@/lib/lazy-surface'
import { noticePresence } from '@/lib/motion'
import { useTaskCardStore } from '@/stores/useTaskCardStore'

// The notes bring the Markdown renderer: not at startup.
const ReleaseNotesCard = lazySurface(() => import('@/components/task-cards/ReleaseNotesCard'), 'ReleaseNotesCard')

const PLACE = 'pointer-events-none flex w-full justify-end'

export function TaskCards() {
  const reduced = useReducedMotion() ?? false
  const notes = useTaskCardStore((s) => s.notes)
  const closeNotes = useTaskCardStore((s) => s.closeNotes)
  return (
    <AnimatePresence>
      {notes && (
        <m.div key={`notes-${notes.version}`} className={PLACE} {...noticePresence(reduced)}>
          <ReleaseNotesCard {...notes} onClose={closeNotes} />
        </m.div>
      )}
    </AnimatePresence>
  )
}
