import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import type { ReleaseNotes } from '@/lib/updater'
import {
  NO_RELEASE_NOTES,
  releaseNotesFailed,
  releaseNotesMachine,
  releaseNotesOf,
  releaseNotesStep,
  type ReleaseNotesEvent,
  type ReleaseNotesLoad,
} from '@/components/task-cards/release-notes-state'

const notes = { body: 'Fixed things', url: 'https://example.com' } as ReleaseNotes
const run = (events: ReleaseNotesEvent[]) => events.reduce(releaseNotesStep, NO_RELEASE_NOTES)

describe('release notes', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(releaseNotesMachine.moves().map(([s, e]) => `${s}/${e}`))
    const states: ReleaseNotesLoad[] = [
      NO_RELEASE_NOTES,
      { kind: 'loading', n: 1, notes: null },
      { kind: 'loaded', n: 1, notes },
      { kind: 'failed', n: 1, notes: null },
    ]
    const events: ReleaseNotesEvent[] = [{ type: 'load' }, { type: 'loaded', n: 1, notes }, { type: 'failed', n: 1 }]
    for (const state of states) {
      for (const event of events) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => releaseNotesStep(state, event)).toThrow(IllegalTransition)
      }
    }
  })

  it('keeps the notes read last while it asks again, and after a failure', () => {
    const loaded = run([{ type: 'load' }, { type: 'loaded', n: 1, notes }])
    const again = releaseNotesStep(loaded, { type: 'load' })
    expect(releaseNotesOf(again)).toBe(notes)
    const failed = releaseNotesStep(again, { type: 'failed', n: 2 })
    expect(releaseNotesFailed(failed)).toBe(true)
    expect(releaseNotesOf(failed)).toBe(notes)
  })

  it("drops an earlier open's answer that comes in late", () => {
    const twice = run([{ type: 'load' }, { type: 'load' }])
    expect(releaseNotesStep(twice, { type: 'failed', n: 1 })).toBe(twice)
    const loaded = releaseNotesStep(twice, { type: 'loaded', n: 2, notes })
    expect(releaseNotesStep(loaded, { type: 'failed', n: 1 })).toBe(loaded)
  })
})
