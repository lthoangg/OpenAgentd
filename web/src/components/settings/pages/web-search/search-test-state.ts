import type { WebSearchTestResult } from '@/api/client'
import { defineMachine } from '@/utils/machine'

/**
 * A web search source's Test (``useTest``): a search runs, then its
 * outcome shows (a failure is an outcome too) until the next Test or a
 * change to the source puts it away.
 */
export type SearchTest = { kind: 'idle' } | { kind: 'running' } | { kind: 'done'; result: WebSearchTestResult }

export type SearchTestEvent =
  | { type: 'run' }
  | { type: 'finished'; result: WebSearchTestResult }
  /** The source changed: its last outcome no longer says anything. */
  | { type: 'reset' }

export const TEST_IDLE: SearchTest = { kind: 'idle' }

const run = (): SearchTest => ({ kind: 'running' })

export const searchTestMachine = defineMachine<SearchTest, SearchTestEvent>('search test', {
  idle: { run, reset: (s) => s },
  done: { run, reset: () => TEST_IDLE },
  running: {
    finished: (_s, e) => ({ kind: 'done', result: e.result }),
    // Nothing shows yet; the running test's outcome still comes.
    reset: (s) => s,
  },
})
