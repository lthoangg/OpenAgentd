import { describe, expect, it } from 'bun:test'
import type { CloudPending } from '@/api/cloud'
import {
  NOT_WATCHING,
  approvalWatchMachine as machine,
  freshRows,
  isAsking,
  promptRow,
  type ApprovalWatch,
  type ApprovalWatchEvent,
} from '@/components/account/approval-watch-state'
import { IllegalTransition } from '@/utils/machine'

const row = (id: string) => ({ enrollment_id: id }) as CloudPending
const A = row('a')
const B = row('b')
const C = row('c')

const WATCHING: ApprovalWatch = { kind: 'watching', seen: [] }
const PROMPTING: ApprovalWatch = { kind: 'prompting', seen: ['a'], row: A, later: [] }
const REVIEWING: ApprovalWatch = { kind: 'reviewing', seen: ['a'], row: A, later: [] }
const STATES: ApprovalWatch[] = [NOT_WATCHING, { kind: 'forbidden' }, WATCHING, PROMPTING, REVIEWING]
const EVENTS: ApprovalWatchEvent[] = [
  { type: 'connect' },
  { type: 'disconnect' },
  { type: 'rows', rows: [A] },
  { type: 'forbidden' },
  { type: 'notNow' },
  { type: 'review' },
  { type: 'closeSheet' },
]

const run = (from: ApprovalWatch, ...events: ApprovalWatchEvent[]) => events.reduce(machine.transition, from)

describe('approval watch', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(machine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => machine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    expect(rejected).toBe(21)
  })

  it('prompts the newest request once, and not again after Not now', () => {
    const prompting = run(run(NOT_WATCHING, { type: 'connect' }), { type: 'rows', rows: [A, B] })
    expect(promptRow(prompting)).toBe(B)
    const after = run(prompting, { type: 'notNow' })
    // The older request was queued behind the newest, and is asked about next.
    expect(promptRow(after)).toBe(A)
    const done = run(after, { type: 'notNow' }, { type: 'rows', rows: [A, B] })
    expect(done.kind).toBe('watching')
  })

  it('a new approval prompts again after Not now', () => {
    const asked = run(WATCHING, { type: 'rows', rows: [A] }, { type: 'notNow' }, { type: 'rows', rows: [A, B] })
    expect(promptRow(asked)).toBe(B)
  })

  it('a request that arrives behind an open prompt is asked about after it', () => {
    const queued = run(WATCHING, { type: 'rows', rows: [A] }, { type: 'rows', rows: [A, B] })
    expect(promptRow(queued)).toBe(A)
    expect(promptRow(run(queued, { type: 'notNow' }))).toBe(B)
  })

  it('a prompt whose request ended closes, and the next takes its place', () => {
    const queued = run(WATCHING, { type: 'rows', rows: [A] }, { type: 'rows', rows: [A, B] })
    expect(promptRow(run(queued, { type: 'rows', rows: [B] }))).toBe(B)
    expect(run(queued, { type: 'rows', rows: [] }).kind).toBe('watching')
  })

  it('a request that ended while queued is never prompted', () => {
    const queued = run(WATCHING, { type: 'rows', rows: [A, B, C] })
    expect(promptRow(queued)).toBe(C)
    expect(promptRow(run(queued, { type: 'rows', rows: [A, C] }, { type: 'notNow' }))).toBe(A)
  })

  it('reviewing keeps its request through reads, then asks about what arrived', () => {
    const reviewing = run(WATCHING, { type: 'rows', rows: [A] }, { type: 'review' }, { type: 'rows', rows: [] }, { type: 'rows', rows: [B] })
    expect(reviewing.kind).toBe('reviewing')
    expect(promptRow(run(reviewing, { type: 'closeSheet' }))).toBe(B)
    expect(run(run(WATCHING, { type: 'rows', rows: [A] }, { type: 'review' }), { type: 'closeSheet' }).kind).toBe('watching')
  })

  it('forbidden stops the asking, and losing the signer role resets it and the seen list', () => {
    const forbidden = run(WATCHING, { type: 'forbidden' })
    expect(isAsking(forbidden)).toBe(false)
    expect(freshRows(forbidden, [A])).toEqual([])
    const again = run(forbidden, { type: 'disconnect' }, { type: 'connect' })
    expect(isAsking(again)).toBe(true)
    // What was seen before the role was lost is asked about again.
    expect(promptRow(run(WATCHING, { type: 'rows', rows: [A] }, { type: 'disconnect' }, { type: 'connect' }, { type: 'rows', rows: [A] }))).toBe(A)
  })
})
