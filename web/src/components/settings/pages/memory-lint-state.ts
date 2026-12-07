import type { MemoryFindingItem } from '@/api/client'
import { defineMachine } from '@/utils/machine'

/**
 * Settings → Memory's Check links (``settings.memory``): whether a check
 * runs, and the findings it showed last. A check that runs keeps the last
 * findings on screen until its own arrive; one that fails keeps them too.
 */
export type MemoryLint =
  | { kind: 'none' }
  | { kind: 'checking'; findings: MemoryFindingItem[] | null }
  | { kind: 'shown'; findings: MemoryFindingItem[] }

export type MemoryLintEvent =
  | { type: 'check' }
  | { type: 'checked'; findings: MemoryFindingItem[] }
  | { type: 'check_failed' }
  | { type: 'dismiss' }

export const NO_MEMORY_LINT: MemoryLint = { kind: 'none' }

const checking = (findings: MemoryFindingItem[] | null): MemoryLint => ({ kind: 'checking', findings })

export const memoryLintMachine = defineMachine<MemoryLint, MemoryLintEvent>('memory lint', {
  none: {
    check: () => checking(null),
  },
  checking: {
    // Pressed again before the pending button re-rendered: both checks run,
    // and the later answer is the one shown.
    check: (s) => s,
    checked: (_s, e) => ({ kind: 'shown', findings: e.findings }),
    check_failed: (s) => (s.findings ? { kind: 'shown', findings: s.findings } : NO_MEMORY_LINT),
    // Dismissed while it runs: its answer shows when it comes.
    dismiss: () => checking(null),
  },
  shown: {
    check: (s) => checking(s.findings),
    // The second of two checks pressed together.
    checked: (_s, e) => ({ kind: 'shown', findings: e.findings }),
    check_failed: (s) => s,
    dismiss: () => NO_MEMORY_LINT,
  },
})

export const memoryLintStep = (s: MemoryLint, e: MemoryLintEvent): MemoryLint => memoryLintMachine.transition(s, e)

export const isLinting = (s: MemoryLint): boolean => s.kind === 'checking'

export const lintFindings = (s: MemoryLint): MemoryFindingItem[] | null => (s.kind === 'none' ? null : s.findings)
