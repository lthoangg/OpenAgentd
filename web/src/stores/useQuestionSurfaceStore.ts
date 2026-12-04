import { create } from 'zustand'
import {
  NO_PIN_HOST,
  questionSurfaceMachine,
  type QuestionSurface,
  type QuestionSurfaceEvent,
} from '@/stores/question-surface-state'

interface QuestionSurfaceStore {
  /** Changed only through ``questionSurfaceMachine`` (``question-surface-state.ts``). */
  questionSurface: QuestionSurface
  move: (event: QuestionSurfaceEvent) => void
}

export const useQuestionSurfaceStore = create<QuestionSurfaceStore>((set) => ({
  questionSurface: NO_PIN_HOST,
  move: (event) => set((s) => ({ questionSurface: questionSurfaceMachine.transition(s.questionSurface, event) })),
}))
