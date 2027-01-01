/**
 * What is wrong right now, for the one strip at the top of the chat panel
 * (``ConnectionBanner``). Sources publish under their own id and clear it
 * with ``null`` when fixed: the connection (computed in the strip itself),
 * an offline computer, a key that stopped working, an update ready. Nothing
 * else uses the strip; toasts and prompts keep the notices column.
 */
import { create } from 'zustand'

type ProblemSeverity = 'error' | 'warn' | 'info'

export interface ProblemAction {
  label: string
  run: () => void
  disabled?: boolean
  /** A quiet action (Later); the last loud one is the main one. */
  quiet?: boolean
}

export interface Problem {
  /** error: won't fix itself; warn: fixing itself or needs a look; info: worth a click. */
  severity: ProblemSeverity
  text: string
  actions?: readonly ProblemAction[]
  /** A spinner: it is fixing itself. */
  busy?: boolean
}

interface ProblemStripState {
  problems: Record<string, Problem>
  publish: (id: string, problem: Problem | null) => void
}

export const useProblemStripStore = create<ProblemStripState>((set) => ({
  problems: {},
  publish: (id, problem) => set((state) => {
    if (problem === null) {
      if (!(id in state.problems)) return state
      const { [id]: _gone, ...rest } = state.problems
      return { problems: rest }
    }
    return { problems: { ...state.problems, [id]: problem } }
  }),
}))

const RANK: Record<ProblemSeverity, number> = { error: 0, warn: 1, info: 2 }

/**
 * The one strip several problems make: the worse first, with its actions,
 * the others' words after it. ``null`` when all is well.
 */
export function stripOf(problems: readonly Problem[]): Problem | null {
  if (problems.length === 0) return null
  const sorted = [...problems].sort((a, b) => RANK[a.severity] - RANK[b.severity])
  const [worst, ...rest] = sorted
  if (rest.length === 0) return worst
  // Each reads as a sentence of its own.
  return { ...worst, text: sorted.map((p) => p.text).join('. ').replace(/([.…!?])\./g, '$1') }
}
