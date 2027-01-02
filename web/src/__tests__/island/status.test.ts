import { describe, expect, it } from 'bun:test'
import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  DEFAULT_ISLAND_SETTINGS,
  EXPANDED_WIDTH,
  PLAIN_WIDTH,
  PLAIN_HIDDEN_WIDTH,
  WING_WIDTH,
  EAR_WIDTH,
  compactCount,
  compactMode,
  compactLabels,
  compactFinish,
  countLabel,
  countsLine,
  deferLater,
  finishOf,
  goalProgress,
  islandHitBox,
  islandHeight,
  islandMode,
  islandWidth,
  OPEN_WING_WIDTH,
  listOrder,
  primarySessionId,
  rowPlaces,
  rowSignature,
  serverSignature,
  serversWithoutLater,
  type IslandGoal,
  type IslandSession,
  type UnreachableServer,
} from '@/island/status'

const running = (id: string, title = `Task ${id}`): IslandSession =>
  ({ id, title, workspace: 'web', state: 'running', question: null })
const waiting = (id: string, title = `Ask ${id}`): IslandSession =>
  ({ id, title, workspace: 'web', state: 'needs_input', question: 'Which branch?' })
const done = (id: string, title = `Done ${id}`): IslandSession =>
  ({ id, title, workspace: 'web', state: 'done', question: null })
const failed = (id: string, title = `Failed ${id}`): IslandSession =>
  ({ id, title, workspace: 'web', state: 'failed', question: null })
const withGoal = (session: IslandSession, goal: IslandGoal): IslandSession => ({ ...session, goal })
const defaults = DEFAULT_ISLAND_SETTINGS
const hover = { ...defaults, expandOnHover: true }
const lost: UnreachableServer = { id: 'http://nas:4082', name: 'NAS', reason: 'unreachable' }

describe('islandMode', () => {
  it('is hidden with nothing active and nothing unread', () => {
    expect(islandMode([], [], false, defaults)).toBe('hidden')
    expect(islandMode([], [], true, defaults)).toBe('hidden')
  })

  it('lets a waiting session take priority over running ones', () => {
    expect(islandMode([running('a')], [], false, defaults)).toBe('running')
    expect(islandMode([running('a'), waiting('b')], [], false, defaults)).toBe('needs_input')
  })

  it('stays up as done while a finished session is unread, even over running work', () => {
    expect(islandMode([], [done('x')], false, defaults)).toBe('done')
    expect(islandMode([running('a')], [done('x')], false, defaults)).toBe('done')
    expect(islandMode([running('a'), waiting('b')], [done('x')], false, defaults)).toBe('needs_input')
  })

  it('opens on hover by default, and click is always an option', () => {
    expect(defaults.expandOnHover).toBe(true)
    expect(islandMode([running('a')], [], true, defaults)).toBe('expanded')
    expect(islandMode([running('a')], [], false, defaults, true)).toBe('expanded')
    expect(islandMode([], [done('x')], false, defaults, true)).toBe('expanded')
  })

  it('expands on hover to list active and unread sessions when that is chosen', () => {
    expect(islandMode([running('a')], [], true, hover)).toBe('expanded')
    expect(islandMode([], [done('x')], true, hover)).toBe('expanded')
    expect(islandMode([running('a')], [], false, hover)).toBe('running')
  })

  it('has nothing to open while nothing is shown', () => {
    expect(islandMode([], [], true, hover, true)).toBe('hidden')
  })

  it('says a server cannot be reached when that is all there is', () => {
    expect(compactMode([], [], [lost])).toBe('offline')
    expect(compactMode([running('a')], [], [lost])).toBe('running')
    expect(islandMode([], [], false, defaults, true, [lost])).toBe('expanded')
  })
})

describe('compactLabels', () => {
  it('names a single session and counts several', () => {
    expect(compactLabels([running('a', 'Refactor auth')], [])).toEqual({ lead: '', detail: 'Refactor auth' })
    expect(compactLabels([running('a'), running('b')], [])).toEqual({ lead: '', detail: '2 sessions' })
  })

  it('counts only the waiting sessions while any wait', () => {
    expect(compactLabels([waiting('a', 'Plan review'), running('b')], [])).toEqual({ lead: 'Needs you', detail: 'Plan review' })
    expect(compactLabels([waiting('a'), waiting('b'), running('c')], [])).toEqual({ lead: 'Needs you', detail: '2 sessions' })
  })

  // One vocabulary on every surface (the sidebar, the tray).
  it('never says "Needs input", "Working" or "Finished"', () => {
    const words = [
      compactLabels([waiting('a')], []).lead,
      compactLabels([running('a')], []).lead,
      compactLabels([], [done('x')]).lead,
      compactLabels([], [failed('x')]).lead,
      compactLabels([], [], [lost]).lead,
    ]
    // Running work says no word at all.
    expect(words).toEqual(['Needs you', '', 'Done', 'Failed', "Can't reach"])
  })

  it('names the server that cannot be reached, or counts several', () => {
    expect(compactLabels([], [], [lost])).toEqual({ lead: "Can't reach", detail: 'NAS' })
    expect(compactLabels([], [], [lost, { ...lost, id: 'b', name: 'Lab' }])).toEqual({ lead: "Can't reach", detail: '2 servers' })
    expect(compactCount([], [], [lost, { ...lost, id: 'b' }])).toBe(2)
  })

  it('reports unread finishes, or failures', () => {
    expect(compactLabels([], [done('x', 'Fix tooltip slide')])).toEqual({ lead: 'Done', detail: 'Fix tooltip slide' })
    expect(compactLabels([], [failed('x')]).lead).toBe('Failed')
    expect(compactLabels([], [failed('x'), failed('y')])).toEqual({ lead: 'Failed', detail: '2 sessions' })
  })

  // A failure among finished sessions read "Done · 2 sessions" by a green check.
  it('lets a failure lead over other finishes and says how many failed', () => {
    expect(compactLabels([], [done('x'), failed('y')])).toEqual({ lead: 'Failed', detail: '1 of 2 sessions' })
    expect(compactFinish([done('x'), failed('y')])).toBe('failed')
    const blocked = withGoal(done('y'), { status: 'blocked' })
    expect(compactLabels([], [done('x'), blocked])).toEqual({ lead: 'Goal blocked', detail: '1 of 2 sessions' })
    expect(compactFinish([done('x'), blocked])).toBe('blocked')
  })

  it('counts the finished sessions behind "+N more" too', () => {
    expect(compactLabels([], [done('x')], [], 2)).toEqual({ lead: 'Done', detail: '3 sessions' })
    expect(compactLabels([], [failed('x')], [], 2)).toEqual({ lead: 'Failed', detail: '1 of 3 sessions' })
    expect(compactCount([], [done('x'), done('y')], [], 4)).toBe(6)
  })

  it('names a question put off for later quietly, after running work', () => {
    const putOff = { ...waiting('w', 'Plan review'), deferred: true }
    expect(compactMode([putOff], [])).toBe('deferred')
    expect(compactMode([putOff, running('a')], [])).toBe('running')
    expect(compactMode([putOff], [done('x')])).toBe('done')
    expect(compactLabels([putOff], [])).toEqual({ lead: 'Needs you', detail: 'Plan review' })
    expect(compactLabels([putOff, running('a', 'Docs')], [])).toEqual({ lead: '', detail: 'Docs' })
    expect(compactCount([putOff, running('a'), running('b')], [])).toBe(2)
    expect(compactCount([putOff], [])).toBe(1)
  })

  it('shows unread finishes over running work, and a waiting session over both', () => {
    expect(compactLabels([running('a', 'Docs')], [done('x', 'Fix tooltip slide')])).toEqual({ lead: 'Done', detail: 'Fix tooltip slide' })
    expect(compactLabels([running('a'), waiting('b', 'Plan review')], [done('x')])).toEqual({ lead: 'Needs you', detail: 'Plan review' })
  })

  it("shows a goal's progress while it runs, and what became of it once it ended", () => {
    const goal = withGoal(running('a', 'Migrate'), { status: 'active', turn: 7, maxTurns: 50 })
    expect(compactLabels([goal], [])).toEqual({ lead: 'Goal 7/50', detail: 'Migrate' })
    expect(compactLabels([goal, running('b')], [])).toEqual({ lead: '', detail: '2 sessions' })

    expect(compactLabels([], [withGoal(done('x', 'Migrate'), { status: 'achieved' })])).toEqual({ lead: 'Goal achieved', detail: 'Migrate' })
    expect(compactLabels([], [withGoal(done('x'), { status: 'paused' })]).lead).toBe('Goal paused')
    expect(compactLabels([], [withGoal(done('x'), { status: 'blocked' })]).lead).toBe('Goal blocked')
    expect(compactLabels([], [withGoal(done('x'), { status: 'achieved' }), done('y')]).lead).toBe('Done')
  })
})

describe('finishOf and goalProgress', () => {
  it('reads a failed turn first, then what became of the goal, as the notification does', () => {
    expect(finishOf(done('a'))).toBe('done')
    expect(finishOf(failed('a'))).toBe('failed')
    expect(finishOf(withGoal(failed('a'), { status: 'paused' }))).toBe('failed')
    expect(finishOf(withGoal(done('a'), { status: 'blocked' }))).toBe('blocked')
    expect(finishOf(withGoal(done('a'), { status: 'achieved' }))).toBe('achieved')
  })

  it("says a working goal's progress, and nothing otherwise", () => {
    expect(goalProgress(withGoal(running('a'), { status: 'active', turn: 3, maxTurns: 10 }))).toBe('Goal 3/10')
    expect(goalProgress(withGoal(done('a'), { status: 'achieved' }))).toBeNull()
    expect(goalProgress(running('a'))).toBeNull()
    expect(goalProgress({ ...running('a'), goal: null })).toBeNull()
  })
})

describe('islandWidth and islandHeight', () => {
  const notch = { hasNotch: true, width: 188, height: 38 }
  const plain = { hasNotch: false, width: 200, height: 24 }

  it('shrinks into the notch when hidden and grows two equal wings, one either side of it', () => {
    expect(islandWidth('hidden', notch)).toBe(188)
    expect(islandWidth('running', notch)).toBe(188 + 2 * WING_WIDTH)
    expect(islandWidth('done', notch)).toBe(188 + 2 * WING_WIDTH)
    expect(islandWidth('offline', notch)).toBe(188 + 2 * WING_WIDTH)
    // A symbol, or a number up to "99+", fits; a word does not have to.
    expect(WING_WIDTH).toBeGreaterThanOrEqual(32)
    expect(WING_WIDTH).toBeLessThanOrEqual(44)
  })

  // The compact pill used to hang left of the notch only, so it looked lopsided
  // and slid sideways as it opened.
  it('reports a hit area centred on the notch, with both corners, in every mode', () => {
    const width = islandWidth('running', notch)
    expect(islandHitBox(width)).toEqual({ width: 188 + 2 * WING_WIDTH + 2 * EAR_WIDTH, shift: 0 })
    expect(islandHitBox(400)).toEqual({ width: 400 + 2 * EAR_WIDTH, shift: 0 })
  })

  it('puts the same two wings side by side without a notch, and widens when expanded', () => {
    expect(islandWidth('hidden', plain)).toBe(PLAIN_HIDDEN_WIDTH)
    expect(islandWidth('running', plain)).toBe(PLAIN_WIDTH)
    expect(PLAIN_WIDTH).toBe(2 * WING_WIDTH)
    expect(islandWidth('expanded', plain)).toBe(EXPANDED_WIDTH)
    // Room for a count and Dashboard either side of the notch, inside the canvas.
    expect(islandWidth('expanded', notch)).toBe(188 + 2 * OPEN_WING_WIDTH)
    expect(islandWidth('expanded', { ...notch, width: 120 })).toBe(EXPANDED_WIDTH)
    expect(islandWidth('expanded', { ...notch, width: 260 })).toBe(CANVAS_WIDTH - 2 * EAR_WIDTH)
  })

  it('adds the list to the height only when expanded, up to the canvas', () => {
    expect(islandHeight('running', notch, 120)).toBe(38)
    expect(islandHeight('expanded', notch, 120)).toBe(158)
    expect(islandHeight('expanded', notch, 5_000)).toBe(CANVAS_HEIGHT)
    expect(islandHeight('expanded', plain, 120)).toBe(144)
  })
})

describe('compactCount', () => {
  it('counts the sessions the compact pill stands for', () => {
    expect(compactCount([running('a')], [])).toBe(1)
    expect(compactCount([running('a'), running('b')], [])).toBe(2)
    expect(compactCount([running('a'), waiting('b')], [done('x'), done('y')])).toBe(1)
    expect(compactCount([running('a')], [done('x'), done('y')])).toBe(2)
  })

  it('keeps the number inside its wing', () => {
    expect(countLabel(1)).toBe('1')
    expect(countLabel(99)).toBe('99')
    expect(countLabel(100)).toBe('99+')
  })
})

describe('primarySessionId', () => {
  it('opens a waiting session, else the newest unread one, else a running one', () => {
    expect(primarySessionId([waiting('w'), running('r')], [done('x')])).toBe('w')
    expect(primarySessionId([running('r'), waiting('w')], [done('x')])).toBe('w')
    expect(primarySessionId([running('r')], [done('x')])).toBe('x')
    expect(primarySessionId([running('r')], [])).toBe('r')
    expect(primarySessionId([], [done('x'), done('y')])).toBe('x')
    expect(primarySessionId([], [])).toBeNull()
  })
})

describe('listOrder', () => {
  it('lists waiting sessions, then unread finishes, then running work', () => {
    const order = listOrder([running('r'), waiting('w')], [done('x'), failed('y')]).map((s) => s.id)
    expect(order).toEqual(['w', 'x', 'y', 'r'])
  })

  it('lists a question put off for later after the waiting ones, before the finishes', () => {
    const order = listOrder([running('r'), { ...waiting('p'), deferred: true }, waiting('w')], [done('x')]).map((s) => s.id)
    expect(order).toEqual(['w', 'p', 'x', 'r'])
  })
})

describe('countsLine', () => {
  it('counts what waits, works, failed and is done, leaving out what there is none of', () => {
    expect(countsLine([waiting('w'), running('a'), running('b')], [done('x')])).toBe('1 needs you, 2 working, 1 done')
    expect(countsLine([waiting('w'), { ...waiting('p'), deferred: true }], [])).toBe('2 need you')
    expect(countsLine([], [failed('y'), withGoal(done('x'), { status: 'blocked' }), done('z')], 3)).toBe('2 failed, 4 done')
    expect(countsLine([], [])).toBe('')
  })
})

describe('rowPlaces', () => {
  it('names only what tells the rows apart', () => {
    expect(rowPlaces([running('a'), running('b')])).toEqual(['', ''])
    expect(rowPlaces([running('a'), { ...running('b'), workspace: 'api' }])).toEqual(['web', 'api'])
    expect(rowPlaces([{ ...running('a'), server: 'nas' }, { ...running('b'), server: 'mini' }])).toEqual(['nas', 'mini'])
  })
})

describe('Later', () => {
  it('quietens a question until a new one comes, and never drops it', () => {
    const later = new Map([['w', rowSignature({ ...waiting('w'), questionId: 'q1' })]])
    const rows = deferLater([{ ...waiting('w'), questionId: 'q1' }, running('r')], later)
    expect(rows.map((r) => [r.id, r.deferred ?? false])).toEqual([['w', true], ['r', false]])
    // A new question on the same session is news.
    expect(deferLater([{ ...waiting('w'), questionId: 'q2' }], later)[0].deferred).toBeUndefined()
  })

  it('hides a server that cannot be reached until it recovers and drops again', () => {
    const later = new Map([[`server:${lost.id}`, serverSignature(lost)]])
    expect(serversWithoutLater([lost], later)).toEqual([])
    expect(serversWithoutLater([{ ...lost, reason: 'key_rejected' }], later)).toHaveLength(1)
    expect(serversWithoutLater([lost], new Map())).toEqual([lost])
  })
})
