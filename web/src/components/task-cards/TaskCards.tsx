/** The task cards of the notices column (``components/task-cards/TaskCard``), nearest its edge. */
import { AnimatePresence, m } from 'framer-motion'

import { useReducedMotion } from '@/hooks/useReducedMotion'
import { lazySurface } from '@/lib/lazy-surface'
import { noticePresence } from '@/lib/motion'
import { signInTask, useTaskCardStore } from '@/stores/useTaskCardStore'

// The notes bring the Markdown renderer: not at startup.
const ReleaseNotesCard = lazySurface(() => import('@/components/task-cards/ReleaseNotesCard'), 'ReleaseNotesCard')
const OAuthLoginCard = lazySurface(() => import('@/components/settings/pages/settings.models/OAuthLoginCard'), 'OAuthLoginCard')

const PLACE = 'pointer-events-none flex w-full justify-end'

export function TaskCards() {
  const reduced = useReducedMotion() ?? false
  const notes = useTaskCardStore((s) => s.notes)
  const signIns = useTaskCardStore((s) => s.signIns)
  const open = useTaskCardStore((s) => s.open)
  const { closeNotes, endSignIn, openTask, foldTask } = useTaskCardStore.getState()
  return (
    <AnimatePresence>
      {notes && (
        <m.div key={`notes-${notes.version}`} className={PLACE} {...noticePresence(reduced)}>
          <ReleaseNotesCard {...notes} onClose={closeNotes} />
        </m.div>
      )}
      {signIns.map(({ attempt, ...request }) => {
        const task = signInTask(request.provider.id)
        return (
          <m.div key={`sign-in-${attempt}`} className={PLACE} {...noticePresence(reduced)}>
            <OAuthLoginCard {...request} open={open === task} onOpen={() => openTask(task)} onFold={() => foldTask(task)} onEnd={() => endSignIn(attempt)} />
          </m.div>
        )
      })}
    </AnimatePresence>
  )
}
