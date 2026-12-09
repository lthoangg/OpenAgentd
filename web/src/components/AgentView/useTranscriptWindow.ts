/**
 * Draws only the transcript rows near the screen (``utils/transcript-window``).
 *
 * Rows are the turn list ``AgentView`` renders, each in an element with
 * ``data-window-row`` set to its key. After a scroll or a resize, one frame
 * later, the drawn rows are measured and the range moves; rows that leave
 * are replaced by a box of their measured height (``before`` / ``after``).
 * A change is made with the reader's place held: a row drawn before and
 * after it keeps its position on screen, so a height that changed while the
 * row was out of the page (the window was resized) never moves the view.
 *
 * Off with ``localStorage['oa.transcript.window'] = 'off'``: every row drawn,
 * as before the window.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { measureStrides, nextRange, reconcileRange, spacerHeight, type WindowMeasures, type WindowRange } from '@/utils/transcript-window'

/** Screens of rows kept drawn above and below the view, and the drop line. */
const KEEP_SCREENS = 3
const DROP_SCREENS = 6
/** Quiet time after the last scroll event before the window trims to ``keep``. */
const REST_MS = 400
export const TRANSCRIPT_WINDOW_SWITCH = 'oa.transcript.window'

function windowEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem(TRANSCRIPT_WINDOW_SWITCH) !== 'off'
  } catch {
    return true
  }
}

interface Options {
  scrollRef: RefObject<HTMLElement | null>
  /** The element whose direct children are the rows (each with ``data-window-row``). */
  containerRef: RefObject<HTMLElement | null>
  /** Row keys, oldest first. */
  keys: readonly string[]
  /** Measured heights belong to one layout: a change (transcript style, phone) forgets them. */
  layoutKey: string
  /** Following the live end: every row through the end stays drawn. */
  isFollowing: () => boolean
  /** Another part of the view is holding the reader's place; wait for it. */
  isHeld: () => boolean
  /**
   * A list inside a turn: its range and heights are kept under this key when
   * it leaves the page, so coming back draws only the rows near the screen.
   * Without it, a list is drawn whole when it mounts.
   */
  cacheKey?: string
  /** Off: every row drawn. */
  enabled?: boolean
}

/** Lists inside turns that left the page, by ``cacheKey``; the oldest go first. */
const saved = new Map<string, { keys: readonly string[]; layoutKey: string; range: WindowRange; measures: WindowMeasures }>()
const SAVED_LISTS = 200

interface WindowState {
  keys: readonly string[]
  layoutKey: string
  range: WindowRange
}

/** The rows of a list: its container's own children, not a nested list's. */
function rowElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el.dataset.windowRow !== undefined)
}

/** The same keys in the same order, whatever the arrays. */
function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

export interface TranscriptWindow {
  first: number
  last: number
  /** Height of the box above the drawn rows, and below them. */
  before: number
  after: number
  /** Draw the rows around ``index`` now, so it can be scrolled to. */
  drawAround: (index: number) => void
  /** Draw the rows at the end now (jump to latest). */
  drawEnd: () => void
}

export function useTranscriptWindow({ scrollRef, containerRef, keys: passedKeys, layoutKey, isFollowing, isHeld, cacheKey, enabled: wanted = true }: Options): TranscriptWindow {
  const [switchedOn] = useState(windowEnabled)
  const enabled = switchedOn && wanted
  const [restored] = useState(() => {
    const entry = cacheKey === undefined ? undefined : saved.get(cacheKey)
    return entry && entry.layoutKey === layoutKey && enabled ? entry : undefined
  })
  const measuresRef = useRef<WindowMeasures>(restored?.measures ?? { strides: new Map(), gap: 12 })
  const [state, setState] = useState<WindowState>(() => (
    restored
      ? { keys: passedKeys, layoutKey, range: reconcileRange(restored.keys, passedKeys, restored.range) }
      : { keys: passedKeys, layoutKey, range: { first: 0, last: passedKeys.length } }
  ))
  // A parent maps its rows to keys on every render (each streamed delta):
  // the same keys in a new array are the list held, so no state update (and
  // second run of the render) is made for a change of nothing.
  const keys = sameKeys(state.keys, passedKeys) ? state.keys : passedKeys
  // Turned off (a list grew past the size for a window, or shrank under it): every row.
  if (!enabled && (state.range.first !== 0 || state.range.last !== keys.length) && state.keys === keys) setState({ ...state, range: { first: 0, last: keys.length } })
  let current = state
  if (state.keys !== keys || state.layoutKey !== layoutKey) {
    if (state.layoutKey !== layoutKey) measuresRef.current = { strides: new Map(), gap: measuresRef.current.gap }
    const range = !enabled || state.layoutKey !== layoutKey ? { first: 0, last: keys.length } : reconcileRange(state.keys, keys, state.range)
    current = { keys, layoutKey, range }
    setState(current)
  }
  const { range } = current

  const keysRef = useRef(keys)
  const rangeRef = useRef(range)
  const layoutKeyRef = useRef(layoutKey)
  const enabledRef = useRef(enabled)
  useLayoutEffect(() => {
    keysRef.current = keys
    rangeRef.current = range
    layoutKeyRef.current = layoutKey
    enabledRef.current = enabled
  })
  const isFollowingRef = useRef(isFollowing)
  const isHeldRef = useRef(isHeld)
  useEffect(() => {
    isFollowingRef.current = isFollowing
    isHeldRef.current = isHeld
  })

  /** A row to keep in place across the next change: its key and top on screen. */
  const anchorRef = useRef<{ key: string; top: number } | null>(null)

  const apply = useCallback((next: WindowRange, sync: boolean) => {
    const set = () => setState((s) => (s.range.first === next.first && s.range.last === next.last ? s : { ...s, range: next }))
    if (sync) flushSync(set)
    else set()
  }, [])

  /**
   * ``atRest``: the scroll stopped, so trim to ``keep`` with no gap held for
   * scrolling back. False when it could not look (held, or rows not in yet).
   */
  const update = useCallback((atRest = false): boolean => {
    const root = scrollRef.current
    const container = containerRef.current
    if (!enabled || !root || !container) return true
    if (isHeldRef.current()) return false
    const drawn = rowElements(container)
    const at = rangeRef.current
    const rowKeys = keysRef.current
    if (drawn.length !== at.last - at.first || drawn.some((el, j) => el.dataset.windowRow !== rowKeys[at.first + j])) return false
    if (drawn.length === 0) return true
    const viewTop = root.getBoundingClientRect().top
    const boxes = drawn.map((el) => el.getBoundingClientRect())
    const view = { tops: boxes.map((b) => b.top - viewTop), bottom: boxes[boxes.length - 1].bottom - viewTop, height: root.clientHeight }
    measureStrides(rowKeys, at, view, boxes.map((b) => b.height), measuresRef.current)
    const keep = KEEP_SCREENS * view.height
    const margins = { keep, drop: atRest ? keep : DROP_SCREENS * view.height }
    const next = nextRange(rowKeys, at, view, margins, measuresRef.current, isFollowingRef.current())
    if (next.first === at.first && next.last === at.last) return true
    // Hold the reader's place on the first row in view that stays drawn.
    let anchor: { key: string; top: number } | null = null
    for (let j = 0; j < drawn.length && !anchor; j++) {
      const index = at.first + j
      if (index >= next.first && index < next.last && boxes[j].bottom - viewTop > 0) anchor = { key: rowKeys[index], top: boxes[j].top - viewTop }
    }
    anchorRef.current = anchor
    // The list is on screen but none of its drawn rows are (a drag of the
    // scrubber, a jump): draw before the next paint.
    const box = container.getBoundingClientRect()
    const blank = box.bottom > viewTop && box.top < viewTop + view.height && (view.tops[0] > view.height || view.bottom < 0)
    apply(next, blank)
    return true
  }, [apply, containerRef, enabled, scrollRef])

  // After a change: put the anchor row back where it was.
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    const root = scrollRef.current
    const container = containerRef.current
    anchorRef.current = null
    if (!anchor || !root || !container || isHeldRef.current()) return
    const el = rowElements(container).find((row) => row.dataset.windowRow === anchor.key)
    if (!el) return
    const dy = el.getBoundingClientRect().top - root.getBoundingClientRect().top - anchor.top
    if (Math.abs(dy) >= 1) root.scrollTop += dy
  }, [containerRef, range.first, range.last, scrollRef])

  // A frame after a scroll or a resize; and after every commit, when rows
  // came or went or grew. Once the scroll rests, a trim to ``keep``.
  const frameRef = useRef(0)
  const restRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const schedule = useCallback(() => {
    if (frameRef.current) return
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0
      update()
    })
  }, [update])
  const trimAtRest = useCallback(function trim(delay: number, tries = 40) {
    if (restRef.current) clearTimeout(restRef.current)
    restRef.current = setTimeout(() => {
      restRef.current = null
      // Held (earlier turns landing): try again once they have.
      if (!update(true) && tries > 0) trim(REST_MS / 4, tries - 1)
    }, delay)
  }, [update])
  const onScroll = useCallback(() => {
    schedule()
    trimAtRest(REST_MS)
  }, [schedule, trimAtRest])
  useEffect(() => {
    const root = scrollRef.current
    if (!enabled || !root) return
    root.addEventListener('scroll', onScroll, { passive: true })
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
    resize?.observe(root)
    return () => {
      root.removeEventListener('scroll', onScroll)
      resize?.disconnect()
      cancelAnimationFrame(frameRef.current)
      frameRef.current = 0
      if (restRef.current) clearTimeout(restRef.current)
      restRef.current = null
    }
  }, [enabled, onScroll, schedule, scrollRef])
  useEffect(() => {
    if (enabled) schedule()
  })
  // Leaving the page: keep what was measured, for coming back.
  useEffect(() => {
    if (cacheKey === undefined) return
    return () => {
      if (!enabledRef.current) return
      saved.delete(cacheKey)
      saved.set(cacheKey, { keys: keysRef.current, layoutKey: layoutKeyRef.current, range: rangeRef.current, measures: measuresRef.current })
      if (saved.size > SAVED_LISTS) saved.delete(saved.keys().next().value as string)
    }
  }, [cacheKey])

  /** Rows from ``from`` outwards until ``px`` of measured height is drawn each way. */
  const around = useCallback((from: number, to: number, px: number): WindowRange => {
    const rowKeys = keysRef.current
    const strides = measuresRef.current.strides
    let first = from
    let last = to
    for (let sum = 0; first > 0 && sum < px; ) sum += strides.get(rowKeys[--first]) ?? px
    for (let sum = 0; last < rowKeys.length && sum < px; ) sum += strides.get(rowKeys[last++]) ?? px
    return { first, last }
  }, [])

  const drawAround = useCallback((index: number) => {
    const n = keysRef.current.length
    if (!enabled || index < 0 || index >= n) return
    const at = rangeRef.current
    if (index >= at.first && index < at.last) return
    const height = scrollRef.current?.clientHeight ?? 800
    anchorRef.current = null
    apply(around(index, index + 1, KEEP_SCREENS * height), true)
  }, [apply, around, enabled, scrollRef])

  const drawEnd = useCallback(() => {
    const n = keysRef.current.length
    if (!enabled || rangeRef.current.last === n) return
    const height = scrollRef.current?.clientHeight ?? 800
    anchorRef.current = null
    const tail = around(n, n, (KEEP_SCREENS + 1) * height)
    apply({ first: tail.first, last: n }, true)
  }, [apply, around, enabled, scrollRef])

  const measures = measuresRef.current
  return {
    first: range.first,
    last: range.last,
    before: spacerHeight(keys, 0, range.first, measures),
    after: spacerHeight(keys, range.last, keys.length, measures),
    drawAround,
    drawEnd,
  }
}
