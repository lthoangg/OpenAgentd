import { describe, expect, it } from 'bun:test'
import {
  NO_PAGE,
  answeredSince,
  inspectorMissing,
  isPageDown,
  pageAnswers,
  pageLoading,
  previewPageMachine,
  type PreviewPage,
  type PreviewPageEvent,
} from '@/components/Preview/preview-page-state'

const IDLE = { kind: 'idle' } as const
const LOADING = { kind: 'loading' } as const
const JUDGING = { kind: 'judging', loadedAt: 10 } as const

const STATES: PreviewPage[] = [
  NO_PAGE,
  { kind: 'unknown', load: LOADING },
  { kind: 'unknown', load: JUDGING },
  { kind: 'answering', down: false, readyAt: 5, load: IDLE },
  { kind: 'answering', down: true, readyAt: 5, load: JUDGING },
  { kind: 'noScript', load: IDLE },
  { kind: 'noScript', load: LOADING },
  { kind: 'relayError' },
]
const EVENTS: PreviewPageEvent[] = [
  { type: 'frameStarted' },
  { type: 'leaving' },
  { type: 'frameLoaded', at: 20 },
  { type: 'ready', down: false, at: 30 },
  { type: 'noAnswer', loadedAt: 10 },
  { type: 'loadCapped' },
  { type: 'relayError' },
]

const step = (state: PreviewPage, ...events: PreviewPageEvent[]) => events.reduce(previewPageMachine.transition, state)

describe('preview page', () => {
  it('takes every event in every state: the page and its frame speak whenever they like', () => {
    for (const state of STATES) {
      for (const event of EVENTS) expect(previewPageMachine.can(state, event)).toBe(true)
    }
  })

  it('a fresh frame is loading; a page that answered keeps its tools until the new one is judged', () => {
    const answering: PreviewPage = { kind: 'answering', down: false, readyAt: 5, load: IDLE }
    expect(step(NO_PAGE, { type: 'frameStarted' })).toEqual({ kind: 'unknown', load: LOADING })
    expect(step(answering, { type: 'frameStarted' })).toEqual({ ...answering, load: LOADING })
    expect(pageAnswers(step(answering, { type: 'frameStarted' }))).toBe(true)
  })

  it('a frame that replaces the relay\'s page starts with no word from the page', () => {
    expect(step({ kind: 'relayError' }, { type: 'frameStarted' })).toEqual({ kind: 'unknown', load: LOADING })
  })

  it('a load is judged: silence past the grace means no script, an answer ends the judging', () => {
    const loaded = step(NO_PAGE, { type: 'frameStarted' }, { type: 'frameLoaded', at: 10 })
    expect(loaded).toEqual({ kind: 'unknown', load: JUDGING })
    expect(pageLoading(loaded)).toBe(false)
    expect(step(loaded, { type: 'noAnswer', loadedAt: 10 })).toEqual({ kind: 'noScript', load: IDLE })
    const answered = step(loaded, { type: 'ready', down: false, at: 12 })
    expect(answered).toEqual({ kind: 'answering', down: false, readyAt: 12, load: IDLE })
    expect(step(answered, { type: 'noAnswer', loadedAt: 10 })).toBe(answered)
  })

  it('only the newest load is judged: an older load\'s grace changes nothing', () => {
    const second = step(NO_PAGE, { type: 'frameLoaded', at: 10 }, { type: 'frameLoaded', at: 20 })
    expect(step(second, { type: 'noAnswer', loadedAt: 10 })).toBe(second)
    expect(step(second, { type: 'noAnswer', loadedAt: 20 }).kind).toBe('noScript')
  })

  it('a page that answers before its load stays loading until the load', () => {
    const early = step(NO_PAGE, { type: 'frameStarted' }, { type: 'ready', down: true, at: 3 })
    expect(early).toEqual({ kind: 'answering', down: true, readyAt: 3, load: LOADING })
    expect(isPageDown(early)).toBe(true)
    expect(pageLoading(early)).toBe(true)
  })

  it('a page that starts to leave is loading again, and the loading bar gives up at its cap', () => {
    const leaving = step({ kind: 'answering', down: false, readyAt: 5, load: IDLE }, { type: 'leaving' })
    expect(pageLoading(leaving)).toBe(true)
    expect(pageLoading(step(leaving, { type: 'loadCapped' }))).toBe(false)
    const idle: PreviewPage = { kind: 'noScript', load: IDLE }
    expect(step(idle, { type: 'loadCapped' })).toBe(idle)
  })

  it('the relay\'s page stops everything; its own load and a late grace change nothing', () => {
    const relay = step({ kind: 'answering', down: false, readyAt: 5, load: JUDGING }, { type: 'relayError' })
    expect(relay).toEqual({ kind: 'relayError' })
    for (const event of EVENTS.filter((e) => e.type !== 'frameStarted' && e.type !== 'ready')) {
      expect(step(relay, event)).toBe(relay)
    }
    expect(pageAnswers(relay)).toBe(false)
    expect(pageLoading(relay)).toBe(false)
  })

  it('selectors read the one state', () => {
    expect(inspectorMissing({ kind: 'noScript', load: IDLE })).toBe(true)
    expect(inspectorMissing(NO_PAGE)).toBe(false)
    expect(answeredSince({ kind: 'answering', down: false, readyAt: 50, load: IDLE }, 40)).toBe(true)
    expect(answeredSince({ kind: 'answering', down: false, readyAt: 30, load: IDLE }, 40)).toBe(false)
    expect(answeredSince({ kind: 'noScript', load: IDLE }, 0)).toBe(false)
  })
})
