import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { Profiler } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import {
  DEFAULT_ISLAND_SETTINGS,
  EAR_WIDTH,
  WING_WIDTH,
  type IslandSession,
  type IslandSettings,
  type IslandStatus,
  type IslandView,
  type UnreachableServer,
} from '@/island/status'
import { useFakeTimers } from '../fake-timers'

type Call = [string, Record<string, unknown> | undefined]
let calls: Call[] = []
let view: IslandView
let closeMenu: (() => void) | undefined
/** How many more times the shell refuses `island_state` (it is not up yet). */
let stateFailures = 0
const handlers = new Map<string, (event: { payload: unknown }) => void>()

mock.module('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args])
    if (cmd === 'island_state') {
      if (stateFailures > 0) {
        stateFailures -= 1
        throw new Error('state not managed yet')
      }
      return view
    }
    if (cmd === 'island_context_menu') return new Promise<void>((resolve) => { closeMenu = resolve })
    return undefined
  },
}))

mock.module('@tauri-apps/api/event', () => ({
  listen: async (event: string, handler: (event: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return () => handlers.delete(event)
  },
}))

const { Island } = await import('@/island/Island')

const running = (id: string, title: string): IslandSession =>
  ({ id, title, workspace: 'web', state: 'running', question: null })
const waiting = (id: string, title: string, question: string): IslandSession =>
  ({ id, title, workspace: 'api', state: 'needs_input', question })
const asking = (id: string, title: string, question: string, questionId = `q-${id}`): IslandSession =>
  ({ ...waiting(id, title, question), questionId })

const done = (id: string, title: string): IslandSession =>
  ({ id, title, workspace: 'web', state: 'done', question: null })

const lost: UnreachableServer = { id: 'http://nas:4082', name: 'NAS', reason: 'unreachable' }

function status(seq: number, sessions: IslandSession[], unread: IslandSession[] = [], unreachable: UnreachableServer[] = []): IslandStatus {
  return { seq, sessions, unread, unreachable }
}

function emit(event: string, payload: unknown) {
  act(() => handlers.get(event)?.({ payload }))
}
const push = (next: IslandStatus) => emit('island-status', next)
const point = (inside: boolean) => emit('island-pointer', { inside, x: 10, y: 10 })

const fits = () => calls.filter(([cmd]) => cmd === 'island_fit').map(([, args]) => args)
const lastFit = () => fits().at(-1)
const opened = () => calls.filter(([cmd]) => cmd === 'island_open_session').map(([, args]) => args?.sessionId)
/** Every command the page sent besides reading its state and sizing its window. */
const asked = () => calls.map(([cmd]) => cmd).filter((cmd) => cmd !== 'island_state' && cmd !== 'island_fit')
const pill = () => document.querySelector('.island') as HTMLElement
/** The number in the compact pill's right wing. */
const trail = () => document.querySelector('.island-trail')?.textContent
const list = () => screen.getByRole('list', { name: 'Sessions' })
/** The open list's session and server rows, without its counts and its foot. */
const rows = () => within(list()).getAllByRole('listitem').filter((li) => li.classList.contains('island-row-item'))
const onlyRow = () => {
  const [row, ...rest] = rows()
  expect(rest).toHaveLength(0)
  return row
}
/** The title of each row of the open list, in order. */
const rowTitles = () => rows().map((li) => li.querySelector('.island-row-title')?.textContent)
/** Open the list the way a click does. */
const openList = () => fireEvent.click(screen.getByRole('button', { name: /Show the list/ }))

async function mount(settings: Partial<IslandSettings> = {}) {
  view = { ...view, settings: { ...DEFAULT_ISLAND_SETTINGS, expandOnHover: false, ...settings } }
  render(<Island />)
  await waitFor(() => expect(handlers.has('island-pointer')).toBe(true))
  await waitFor(() => expect(lastFit()).toBeDefined())
}

beforeEach(() => {
  calls = []
  closeMenu = undefined
  stateFailures = 0
  handlers.clear()
  view = { status: status(1, []), geometry: { hasNotch: true, width: 188, height: 38 }, settings: DEFAULT_ISLAND_SETTINGS }
})
afterEach(cleanup)

describe('Island', () => {
  it('asks to stay hidden while nothing is active', async () => {
    await mount()
    expect(lastFit()).toMatchObject({ visible: false })
  })

  // One failed read used to leave the notch empty until the next status change.
  it('asks the shell for its state again when the first read fails', async () => {
    stateFailures = 2
    view = { ...view, status: status(5, [running('a', 'Refactor auth')]) }
    const timers = useFakeTimers()
    try {
      render(<Island />)
      const reads = () => calls.filter(([cmd]) => cmd === 'island_state').length
      await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() })
      expect(reads()).toBe(1)
      expect(lastFit()).toBeUndefined()

      for (const expected of [2, 3]) {
        act(() => timers.tick(1000))
        await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() })
        expect(reads()).toBe(expected)
      }
      expect(lastFit()).toMatchObject({ visible: true })

      // Read: nothing more is asked.
      act(() => timers.tick(10_000))
      expect(reads()).toBe(3)
    } finally {
      timers.restore()
    }
  })

  it('shows a running session without a word, then grows out of the notch evenly on both sides', async () => {
    await mount()
    push(status(2, [running('a', 'Refactor auth')]))
    // The spinner says it on screen; only a screen reader hears the word.
    expect(screen.getByText('Running')).toHaveClass('island-sr')
    expect(screen.getByRole('button', { name: /Refactor auth/ })).toBeInTheDocument()
    // The canvas comes up with the pill still notch-sized…
    expect(lastFit()).toMatchObject({ visible: true, width: 188 + 16, shift: 0 })
    // …then the pill grows a wing either side of the notch and stays centred
    // on it: the symbol on the left, the number on the right.
    await waitFor(() => expect(pill().dataset.open).toBe('true'))
    expect(lastFit()).toMatchObject({ visible: true, width: 188 + 2 * WING_WIDTH + 2 * EAR_WIDTH, shift: 0 })
    expect(pill().style.getPropertyValue('--pill-shift')).toBe('')
    expect(pill().querySelector('.island-lead .island-spinner')).not.toBeNull()
    expect(trail()).toBe('1')
  })

  // The hidden island kept its last spinner mounted, spinning forever in a
  // window that was no longer on screen.
  it('lets its spinner go once it has shrunk away', async () => {
    await mount()
    push(status(2, [running('a', 'Refactor auth')]))
    await waitFor(() => expect(pill().dataset.open).toBe('true'))
    expect(pill().querySelector('.island-spinner')).not.toBeNull()
    const timers = useFakeTimers()
    try {
      push(status(3, []))
      // Still shrinking back in: it shows what it showed.
      expect(pill().querySelector('.island-spinner')).not.toBeNull()
      act(() => timers.tick(1000))
      expect(lastFit()).toMatchObject({ visible: false })
      expect(pill().querySelector('.island-spinner')).toBeNull()
    } finally {
      timers.restore()
    }
  })

  // Every pointer reading re-rendered the whole island (25 a second while
  // hovering); only crossing onto another control or out of it changes it.
  it('renders again only when the pointer crosses onto something else', async () => {
    let commits = 0
    view = { ...view, settings: DEFAULT_ISLAND_SETTINGS }
    render(<Profiler id="island" onRender={() => { commits += 1 }}><Island /></Profiler>)
    await waitFor(() => expect(handlers.has('island-pointer')).toBe(true))
    push(status(2, [running('a', 'Refactor auth')]))
    point(true)
    await waitFor(() => expect(pill().dataset.open).toBe('true'))
    await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() })
    // React may render once more before it bails out of an unchanged state.
    emit('island-pointer', { inside: true, x: 11, y: 10 })
    const before = commits
    for (let i = 0; i < 5; i += 1) emit('island-pointer', { inside: true, x: 12 + i, y: 10 })
    expect(commits).toBe(before)
    point(false)
    expect(commits).toBeGreaterThan(before)
  })

  // The pill shows a symbol; the word is still there for screen readers.
  it('says each state in a word for screen readers, in one vocabulary', async () => {
    await mount()
    push(status(2, [waiting('w', 'Plan review', 'Ship it?')]))
    expect(screen.getByText('Needs you')).toBeInTheDocument()
    push(status(3, [running('a', 'Docs')]))
    expect(screen.getByText('Running')).toBeInTheDocument()
    push(status(4, [], [{ ...done('d', 'Docs'), state: 'failed' }]))
    expect(screen.getByText('Failed')).toBeInTheDocument()
    expect(screen.queryByText(/Needs input|Working|Finished/)).toBeNull()
  })

  it('counts the sessions in the right wing, and drops the number when expanded', async () => {
    await mount({ expandOnHover: true })
    push(status(2, [running('a', 'Refactor auth'), running('b', 'Docs')]))
    await waitFor(() => expect(pill().dataset.open).toBe('true'))
    expect(trail()).toBe('2')

    point(true)
    expect(lastFit()).toMatchObject({ width: 188 + 240 + 16, shift: 0 })
    expect(pill().dataset.mode).toBe('expanded')
  })

  // An empty right wing left the pill lopsided.
  it('shows the number for a single session too', async () => {
    await mount()
    push(status(2, [running('a', 'Refactor auth')]))
    await waitFor(() => expect(pill().dataset.open).toBe('true'))
    expect(trail()).toBe('1')
  })

  it('caps the number at 99+', async () => {
    await mount()
    push(status(2, Array.from({ length: 120 }, (_, i) => running(`s${i}`, `Task ${i}`))))
    expect(trail()).toBe('99+')
  })

  it('opens on a click when hover is off: the panel never lands on the menu bar by chance', async () => {
    await mount()
    push(status(2, [waiting('w', 'Plan review', 'Keep the old token format?'), running('a', 'Docs')]))
    expect(screen.getByText('Needs you')).toBeInTheDocument()
    point(true)
    expect(screen.queryByRole('list')).toBeNull()
    expect(lastFit()).not.toMatchObject({ width: 188 + 240 + 16 })

    openList()
    expect(list()).toBeInTheDocument()
    expect(screen.getByText('Keep the old token format?')).toBeInTheDocument()
    expect(opened()).toEqual([])
    expect(screen.getByRole('button', { name: /Close the list/ })).toHaveAttribute('aria-expanded', 'true')

    fireEvent.click(screen.getByRole('button', { name: /Close the list/ }))
    expect(screen.queryByRole('list')).toBeNull()
    expect(opened()).toEqual([])
  })

  it('closes a list a click opened once the pointer has been away a while', async () => {
    await mount()
    push(status(2, [running('a', 'Refactor auth')]))
    const timers = useFakeTimers()
    try {
      point(true)
      openList()
      expect(list()).toBeInTheDocument()
      act(() => timers.tick(10_000))
      expect(list()).toBeInTheDocument()

      point(false)
      act(() => timers.tick(1_000))
      expect(list()).toBeInTheDocument()
      act(() => timers.tick(2_000))
      expect(screen.queryByRole('list')).toBeNull()
    } finally {
      timers.restore()
    }
  })

  it('expands on hover instead when that is chosen, and a click on the pill then opens its session', async () => {
    await mount({ expandOnHover: true })
    push(status(2, [waiting('w', 'Plan review', 'Keep the old token format?'), running('a', 'Docs')]))
    expect(screen.queryByText('Keep the old token format?')).toBeNull()

    point(true)
    expect(list()).toBeInTheDocument()
    expect(screen.getByText('Keep the old token format?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Needs you: Plan review/ }))
    await waitFor(() => expect(opened()).toEqual(['w']))
    point(false)
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('applies changed settings at once', async () => {
    await mount()
    push(status(2, [running('a', 'Refactor auth')]))
    point(true)
    expect(screen.queryByRole('list')).toBeNull()
    emit('island-settings-changed', { ...DEFAULT_ISLAND_SETTINGS, expandOnHover: true })
    expect(list()).toBeInTheDocument()
  })

  it('opens the clicked session', async () => {
    await mount()
    push(status(2, [running('a', 'Refactor auth'), running('b', 'Docs')]))
    openList()
    fireEvent.click(screen.getByRole('button', { name: /Docs/ }))
    await waitFor(() => expect(opened()).toEqual(['b']))
  })

  it('right-clicks a row without opening it and keeps the list up until the menu closes', async () => {
    await mount({ expandOnHover: true })
    push(status(2, [running('a', 'Refactor auth'), running('b', 'Docs')]))
    point(true)
    expect(fireEvent.contextMenu(screen.getByRole('button', { name: /Docs/ }), { clientX: 120, clientY: 80 })).toBe(false)
    await waitFor(() => expect(calls).toContainEqual(['island_context_menu', { sessionId: 'b', x: 120, y: 80 }]))
    expect(asked()).toEqual(['island_context_menu'])
    point(false)
    expect(list()).toBeInTheDocument()
    await act(async () => closeMenu?.())
    expect(screen.queryByRole('list')).toBeNull()
    expect(asked()).toEqual(['island_context_menu'])
  })

  it('uses the same priority for right-clicking the pill as for opening it', async () => {
    await mount()
    push(status(2, [running('a', 'Docs')], [done('d', 'Fix tooltip')]))
    const bar = screen.getByRole('button', { name: /Done:/ })
    fireEvent.contextMenu(bar, { clientX: 200, clientY: 20 })
    await waitFor(() => expect(calls).toContainEqual(['island_context_menu', { sessionId: 'd', x: 200, y: 20 }]))
    expect(opened()).toEqual([])
    await act(async () => closeMenu?.())

    push(status(3, [waiting('w', 'Review', 'Ship it?'), running('a', 'Docs')], [done('d', 'Fix tooltip')]))
    fireEvent.contextMenu(screen.getByRole('button', { name: /Needs you:/ }), { clientX: 210, clientY: 22 })
    await waitFor(() => expect(calls).toContainEqual(['island_context_menu', { sessionId: 'w', x: 210, y: 22 }]))
    await act(async () => closeMenu?.())
  })

  it('does not request a session menu while the pill has nothing to show', async () => {
    await mount()
    fireEvent.contextMenu(screen.getByRole('button', { name: 'No active sessions' }))
    expect(calls.filter(([cmd]) => cmd === 'island_context_menu')).toEqual([])
  })

  it('suppresses the WebKit menu on canvas padding without requesting a session action', async () => {
    await mount()
    expect(fireEvent.contextMenu(document.querySelector('.island-canvas')!)).toBe(false)
    expect(calls.filter(([cmd]) => cmd === 'island_context_menu')).toEqual([])
  })

  it('holds the displayed snapshot during a menu and applies updates after cancellation', async () => {
    await mount({ expandOnHover: true })
    push(status(2, [running('a', 'Docs')]))
    point(true)
    fireEvent.contextMenu(within(list()).getByRole('button', { name: /Docs$/ }), { clientX: 100, clientY: 60 })
    push(status(3, []))
    point(false)
    expect(list()).toBeInTheDocument()
    expect(within(list()).getByRole('button', { name: /Docs$/ })).toBeInTheDocument()
    await act(async () => closeMenu?.())
    expect(screen.queryByRole('list')).toBeNull()
    expect(pill().dataset.open).toBe('false')
    expect(asked()).toEqual(['island_context_menu'])
  })

  // A seventh finished session fell off the list without a trace, and
  // finished rows could only be read one at a time.
  it('says how many finished sessions did not fit, and marks them all read at once', async () => {
    await mount()
    push({ ...status(2, [], [done('a', 'Docs'), done('b', 'Tests')]), moreUnread: 3 })
    openList()
    expect(within(list()).getByText('+3 more')).toBeInTheDocument()
    fireEvent.click(within(list()).getByRole('button', { name: 'Mark all read' }))
    expect(calls).toContainEqual(['island_mark_all_read', undefined])
    // Reading opens nothing.
    expect(opened()).toEqual([])
  })

  it('offers no Mark all read for a single finished row', async () => {
    await mount()
    push(status(2, [], [done('a', 'Docs')]))
    openList()
    expect(within(list()).queryByRole('button', { name: 'Mark all read' })).toBeNull()
    expect(within(list()).queryByText(/more$/)).toBeNull()
  })

  it('opens the Dashboard from the open list, whatever is unread', async () => {
    await mount()
    push(status(2, [running('a', 'Docs')]))
    openList()
    fireEvent.click(within(pill()).getByRole('button', { name: 'Open Dashboard' }))
    expect(calls).toContainEqual(['island_open_dashboard', undefined])
    expect(opened()).toEqual([])
  })

  it('keeps a finished session up until it is read, then shrinks away', async () => {
    await mount()
    push(status(2, [running('a', 'Refactor auth')]))
    const timers = useFakeTimers()
    try {
      push(status(3, [], [done('a', 'Refactor auth')]))
      expect(screen.getByText('Done')).toBeInTheDocument()
      act(() => timers.tick(60_000))
      expect(lastFit()).toMatchObject({ visible: true })

      push(status(4, [], []))
      // Shrinking back in: still up, and still showing what it showed.
      expect(pill().dataset.open).toBe('false')
      expect(lastFit()).toMatchObject({ visible: true })
      expect(screen.getByText('Done')).toBeInTheDocument()

      // The pill takes 240 ms to shrink in (--motion-base in island.css);
      // the window used to stay up, empty, for 400.
      act(() => timers.tick(239))
      expect(lastFit()).toMatchObject({ visible: true })
      act(() => timers.tick(1))
      expect(lastFit()).toMatchObject({ visible: false })
    } finally {
      timers.restore()
    }
  })

  // The render that stopped wanting it up told the shell to hide the canvas,
  // and only the next one (after an effect set "closing") showed it again
  // for the shrink: a hide and a show in one frame.
  it('keeps the canvas up from the first frame it starts shrinking back in', async () => {
    await mount()
    push(status(2, [running('a', 'Refactor auth')]))
    await waitFor(() => expect(pill().dataset.open).toBe('true'))
    const timers = useFakeTimers()
    try {
      const before = fits().length
      push(status(3, []))
      expect(fits().slice(before).map((fit) => fit?.visible)).not.toContain(false)
      act(() => timers.tick(1000))
      expect(lastFit()).toMatchObject({ visible: false })
    } finally {
      timers.restore()
    }
  })

  it('lists what needs you, then unread sessions, then running ones, each with its mark, under their counts', async () => {
    await mount()
    push(status(2, [running('a', 'Docs'), waiting('w', 'Plan', 'Ship it?')], [done('d', 'Fix tooltip slide')]))
    openList()
    expect(rowTitles()).toEqual(['Plan', 'Fix tooltip slide', 'Docs'])
    expect(rows().map((li) => li.querySelector('.island-mark, .island-spinner')?.getAttribute('class')?.match(/island-(mark--\w+|spinner)/)?.[1])).toEqual(['mark--needs', 'mark--done', 'spinner'])
    expect(within(pill()).getByText('1 needs you, 1 working, 1 done')).toBeInTheDocument()
  })

  // They had a line of their own under the notch, with the bar beside it empty.
  it('puts the counts and Dashboard on the bar, so the first row starts right under the notch', async () => {
    await mount()
    push(status(2, [running('a', 'Docs'), waiting('w', 'Plan', 'Ship it?')], [done('d', 'Fix tooltip slide')]))
    openList()
    expect(list().firstElementChild).toHaveClass('island-row-item')
    // Beside a notch only the most urgent count shows; a screen reader gets them all.
    expect(within(pill()).getByText('1 needs you')).toHaveAttribute('aria-hidden', 'true')
    expect(within(pill()).getByText('1 needs you, 1 working, 1 done')).toHaveClass('island-sr')
  })

  // × on a finished row only hid it in the notch: it stayed unread in the
  // app and the phone was still told, unlike Dismiss.
  it('dismisses a finished row with its 28px × button: it is read, as Dismiss in its menu', async () => {
    await mount()
    push(status(2, [running('a', 'Docs')], [done('d', 'Fix tooltip slide')]))
    openList()
    const dismiss = screen.getByRole('button', { name: 'Dismiss: Fix tooltip slide' })
    expect(dismiss).toHaveAttribute('data-tip', 'Dismiss')
    expect(dismiss).not.toHaveAttribute('title')
    fireEvent.click(dismiss)
    expect(calls).toContainEqual(['island_dismiss_session', { sessionId: 'd' }])
    expect(opened()).toEqual([])
  })

  // Later used to drop the question from the notch altogether: with nothing
  // else on, the pill went away while the agent still waited.
  it('quietens a question put off for later, keeps it listed, and calls again when the agent asks again', async () => {
    await mount()
    push(status(2, [asking('w', 'Plan', 'Which branch?', 'q1')]))
    openList()
    fireEvent.click(screen.getByRole('button', { name: 'Later: Plan' }))
    expect(asked()).toEqual([])
    expect(pill().dataset.mode).toBe('expanded')
    expect(rowTitles()).toEqual(['Plan'])
    const row = onlyRow()
    expect(row.querySelector('.island-mark--paused')).not.toBeNull()
    expect(within(row).queryByRole('button', { name: /^Later/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Close the list/ }))
    expect(pill().dataset.mode).toBe('deferred')
    expect(lastFit()).toMatchObject({ visible: true })

    push(status(3, [asking('w', 'Plan', 'Which branch?', 'q1')]))
    expect(pill().dataset.mode).toBe('deferred')
    push(status(4, [asking('w', 'Plan', 'And the tag?', 'q2')]))
    expect(pill().dataset.mode).toBe('needs_input')
  })

  it('lets running work lead over a question put off for later', async () => {
    await mount()
    push(status(2, [asking('w', 'Plan', 'Which branch?'), running('a', 'Docs')]))
    openList()
    fireEvent.click(screen.getByRole('button', { name: 'Later: Plan' }))
    fireEvent.click(screen.getByRole('button', { name: /Close the list/ }))
    expect(pill().dataset.mode).toBe('running')
    openList()
    expect(rowTitles()).toEqual(['Plan', 'Docs'])
  })

  // One failure among finished sessions showed a green check and "Done".
  it('lets a failure lead the pill over other finished sessions', async () => {
    await mount()
    push(status(2, [], [done('a', 'Docs'), { ...done('b', 'Tests'), state: 'failed' }]))
    expect(pill().querySelector('.island-lead .island-mark--failed')).not.toBeNull()
    expect(screen.getByRole('button', { name: /^Failed: 1 of 2 sessions/ })).toBeInTheDocument()
  })

  // The wing said 6 while the list said "+9 more".
  it('counts the finished sessions behind "+N more" in the right wing', async () => {
    await mount()
    push({ ...status(2, [], [done('a', 'Docs'), done('b', 'Tests')]), moreUnread: 3 })
    await waitFor(() => expect(pill().dataset.open).toBe('true'))
    expect(trail()).toBe('5')
  })

  // The notch only tells: what the agent asks is answered in the app.
  it('shows a waiting row with its question and no buttons but Later; a click opens the session', async () => {
    await mount()
    push(status(2, [asking('w', 'Pin credentials', 'What should this session do?'), waiting('t', 'Name it', 'What should it be called?')]))
    openList()
    for (const row of rows()) {
      const names = within(row).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)
      expect(names).toHaveLength(2)
      expect(names[1]).toMatch(/^Later: /)
    }
    expect(screen.getByText('What should this session do?')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open to answer' })).toBeNull()

    fireEvent.click(within(list()).getByRole('button', { name: /^Needs you Pin credentials/ }))
    await waitFor(() => expect(opened()).toEqual(['w']))
  })

  it("shows a goal's turn while it works, and its outcome once its last turn ends", async () => {
    await mount()
    push(status(2, [{ ...running('a', 'Migrate'), goal: { status: 'active', turn: 7, maxTurns: 50 } }]))
    expect(screen.getByText('Goal 7/50')).toBeInTheDocument()
    openList()
    const working = onlyRow()
    expect(working.querySelector('.island-row-goal')?.textContent).toBe('Goal 7/50')
    fireEvent.click(screen.getByRole('button', { name: /Close the list/ }))

    push(status(3, [], [{ ...done('a', 'Migrate'), goal: { status: 'achieved' } }]))
    expect(screen.getByText('Goal achieved')).toBeInTheDocument()
    expect(pill().querySelector('.island-mark--goal')).not.toBeNull()

    openList()
    const row = within(list()).getByRole('button', { name: /^Migrate/ })
    expect(row.querySelector('.island-row-meta')?.textContent).toBe('Goal achieved')
  })

  // A blocked goal showed a red alert on the pill and a green Done on its row.
  it('says a blocked goal the same way on the pill and on its row', async () => {
    await mount()
    push(status(2, [], [{ ...done('a', 'Migrate'), goal: { status: 'blocked' } }]))
    expect(pill().querySelector('.island-lead .island-mark--failed')).not.toBeNull()
    openList()
    const word = onlyRow().querySelector('.island-row-finish')
    expect(word?.textContent).toBe('Goal blocked')
    expect(word).toHaveAttribute('data-finish', 'blocked')
    expect(onlyRow().querySelector('.island-mark--failed')).not.toBeNull()
  })

  it('ignores a snapshot older than the one it has', async () => {
    await mount()
    push(status(5, [running('a', 'Newer')]))
    push(status(4, []))
    openList()
    expect(rowTitles()).toEqual(['Newer'])
  })

  it('names the server of each row when sessions come from more than one', async () => {
    await mount()
    push(status(2, [
      { ...waiting('w', 'Plan review', 'Ship it?'), server: 'Built-in server' },
      { ...running('r', 'Deploy'), server: 'LAN server' },
    ], [{ ...done('d', 'Migrate'), server: 'LAN server' }]))
    openList()
    const metas = rows().map((li) => li.querySelector('.island-row-meta')?.textContent)
    expect(metas).toEqual(['Built-in server, api', 'Done, LAN server, web', 'LAN server, web'])
  })

  it('names no place when every row shares it', async () => {
    await mount()
    push(status(2, [running('a', 'Docs'), running('b', 'Tests')]))
    openList()
    expect(rows().map((li) => li.querySelector('.island-row-meta')?.textContent)).toEqual(['', ''])
  })

  // A server that dropped off used to take its rows with it, in silence.
  it("says a server can't be reached, retries on a click of the row, and lets you put that off", async () => {
    await mount()
    push(status(2, [running('a', 'Docs')], [], [lost]))
    openList()
    const row = within(list()).getByText('NAS').closest('li')!
    // One word for it ("Can't reach"), then what a click does.
    expect(within(row).getByText("Can't reach. Retry")).toBeInTheDocument()
    expect(within(row).queryByText('Not answering')).toBeNull()

    expect(within(row).queryByRole('button', { name: 'Retry' })).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: /^Can't reach NAS/ }))
    const retry = calls.find(([cmd]) => cmd === 'island_retry')
    expect(retry?.[1]).toEqual({ server: lost.id })

    fireEvent.click(within(row).getByRole('button', { name: 'Later: NAS' }))
    expect(rowTitles()).toEqual(['Docs'])
  })

  it("puts \"Can't reach\" on the pill when nothing else is active, and names a refused key", async () => {
    await mount()
    push(status(2, [], [], [{ ...lost, reason: 'key_rejected' }]))
    expect(screen.getByText("Can't reach")).toBeInTheDocument()
    expect(lastFit()).toMatchObject({ visible: true })
    openList()
    expect(within(list()).getByText('Access key rejected')).toBeInTheDocument()
  })

  // Trying again with the same key gets the same refusal: the row used to
  // offer that and nothing on screen changed.
  it('opens Settings to fix a refused key instead of trying the same key again', async () => {
    await mount()
    push(status(2, [], [], [{ ...lost, reason: 'key_rejected' }]))
    openList()
    const row = within(list()).getByText('NAS').closest('li')!
    expect(within(row).queryByRole('button', { name: /Try again/ })).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: "Can't reach NAS: Access key rejected. Fix in Settings" }))
    expect(calls.some(([cmd]) => cmd === 'island_fix_key')).toBe(true)
    expect(calls.some(([cmd]) => cmd === 'island_retry')).toBe(false)
  })
})
