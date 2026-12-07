import { describe, expect, it } from 'bun:test'
import { NO_GIT_ACTION, gitActionsMachine, type GitActions, type GitActionsEvent } from '@/components/WorkspacePanel/git-actions-state'
import type { ChangedFileInfo } from '@/components/WorkspacePanel/diff-helpers'
import { IllegalTransition } from '@/utils/machine'

const FILE = { path: 'a.ts', status: 'M' } as ChangedFileInfo
const COMMIT = { sha: 'abc123', shortSha: 'abc', subject: 'Fix' }
const AT = { x: 1, y: 2 }
const STATES: GitActions[] = [
  NO_GIT_ACTION,
  { kind: 'fileMenu', file: FILE, at: AT },
  { kind: 'commitMenu', commit: COMMIT, at: null },
  { kind: 'confirmDiscard', file: FILE },
  { kind: 'confirmCommit', action: { kind: 'undo' } },
]
const EVENTS: GitActionsEvent[] = [
  { type: 'openFileMenu', file: FILE, at: null },
  { type: 'openCommitMenu', commit: COMMIT, at: AT },
  { type: 'askDiscard', file: FILE },
  { type: 'askCommit', action: { kind: 'revert', sha: 'abc123', shortSha: 'abc' } },
  { type: 'close' },
  { type: 'commitChanged' },
]
const step = (s: GitActions, ...events: GitActionsEvent[]) => events.reduce(gitActionsMachine.transition, s)

describe('git actions', () => {
  it('rejects every move the table does not list: nothing opens over a confirmation', () => {
    const listed = new Set(gitActionsMachine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => gitActionsMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    expect(rejected).toBe(30 - 20)
  })

  it('a menu row closes the menu, then opens its confirmation', () => {
    const menu = step(NO_GIT_ACTION, { type: 'openFileMenu', file: FILE, at: AT })
    expect(step(menu, { type: 'close' }, { type: 'askDiscard', file: FILE })).toEqual({ kind: 'confirmDiscard', file: FILE })
    const commits = step(NO_GIT_ACTION, { type: 'openCommitMenu', commit: COMMIT, at: null })
    expect(step(commits, { type: 'close' }, { type: 'askCommit', action: { kind: 'undo' } })).toEqual({ kind: 'confirmCommit', action: { kind: 'undo' } })
  })

  it('one menu at a time: a long press or a right click on another row replaces it', () => {
    const menu = step(NO_GIT_ACTION, { type: 'openFileMenu', file: FILE, at: AT })
    expect(step(menu, { type: 'openCommitMenu', commit: COMMIT, at: null })).toEqual({ kind: 'commitMenu', commit: COMMIT, at: null })
  })

  it('a commit that went through closes a commit menu, and leaves the rest', () => {
    expect(step({ kind: 'commitMenu', commit: COMMIT, at: AT }, { type: 'commitChanged' })).toBe(NO_GIT_ACTION)
    const file: GitActions = { kind: 'fileMenu', file: FILE, at: null }
    expect(step(file, { type: 'commitChanged' })).toBe(file)
    const confirm: GitActions = { kind: 'confirmDiscard', file: FILE }
    expect(step(confirm, { type: 'commitChanged' })).toBe(confirm)
  })

  it('a confirmation closed twice (by its action, then its dialog) ends idle', () => {
    expect(step({ kind: 'confirmDiscard', file: FILE }, { type: 'close' }, { type: 'close' })).toBe(NO_GIT_ACTION)
  })
})
