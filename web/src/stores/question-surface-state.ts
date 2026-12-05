import { defineMachine } from '@/utils/machine'

/**
 * Who hosts the open question (``components/AskUser``).
 *
 * - ``inline``: no composer holds the pinned card (a view without one), so
 *   the question's card in the transcript is the form and answers in place.
 * - ``pinned``: ``hosts`` pinned hosts are mounted (a lead session's
 *   composer holds one), so the form sits above the composer and the
 *   transcript's card keeps a note. More than one host can be mounted at
 *   once (a second chat view, a remount in the same commit); the question
 *   goes back inline only when the last goes.
 *
 * A phone and a desktop window decide the same way: by what is mounted, not
 * by an assumption about the layout.
 */
export type QuestionSurface = { kind: 'inline' } | { kind: 'pinned'; hosts: number }

export type QuestionSurfaceEvent = { type: 'hostMounted' } | { type: 'hostUnmounted' }

export const NO_PIN_HOST: QuestionSurface = { kind: 'inline' }

export const questionSurfaceMachine = defineMachine<QuestionSurface, QuestionSurfaceEvent>('question surface', {
  inline: { hostMounted: () => ({ kind: 'pinned', hosts: 1 }) },
  pinned: {
    hostMounted: (s) => ({ kind: 'pinned', hosts: s.hosts + 1 }),
    hostUnmounted: (s) => (s.hosts > 1 ? { kind: 'pinned', hosts: s.hosts - 1 } : NO_PIN_HOST),
  },
})

/** The form is pinned above the composer; the transcript's card keeps a note. */
export const pinsQuestion = (s: QuestionSurface): boolean => s.kind === 'pinned'
