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
 * The list keeps its old height as a floor until that is done: the boxes'
 * heights are guesses, and a page that was shorter for a moment had its
 * scroll position cut to its new end by the browser, thousands of px lost.
 *
 * A list that starts afresh with ``startNear`` (a chat opening, its history
 * arriving, another chat in the same view) draws about two screens around
 * where the reader is put, not every row; before paint, once the view is
 * in place, the window grows to its usual margins. Where the page has no
 * layout (a hidden view, a test) it draws every row instead.
 *
 * Off with ``localStorage['oa.transcript.window'] = 'off'``: every row drawn,
 * as before the window.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { contentTop } from './transcript-dom'
import { averageStride, measureStrides, nextRange, reconcileRange, spacerHeight, startRange, type WindowMeasures, type WindowRange } from '@/utils/transcript-window'

/** Screens of rows kept drawn above and below the view, and the drop line. */
const KEEP_SCREENS = 3
const DROP_SCREENS = 6
/** Screens of rows a fresh list draws first, each way from where it starts. */
const START_SCREENS = 2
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
  /**
   * Keeps the reader's place across a change itself (``useReadingHold``);
   * false when it could not, and the first row in view that stays is held.
   */
  holdPlace?: () => boolean
  /** Puts a view that follows the end back on it after a change (``useAutoFollowScroll``). */
  keepEnd?: () => void
  /** Another part of the view is holding the reader's place; wait for it. */
  isHeld: () => boolean
  /**
   * A list inside a turn: its range and heights are kept under this key when
   * it leaves the page, so coming back draws only the rows near the screen.
   * Without it, a list is drawn whole when it mounts.
   */
  cacheKey?: string
  /**
   * The chat's own list: a fresh list draws only the rows around the row
   * this returns (where the reader left off), or the rows at the end when
   * it returns null. Without it, a fresh list is drawn whole.
   */
  startNear?: () => number | null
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
  /** Started afresh from ``startNear``: grow to the margins before paint. */
  fresh: boolean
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

const whole = (n: number): WindowRange => ({ first: 0, last: n })

export function useTranscriptWindow({ scrollRef, containerRef, keys: passedKeys, layoutKey, isFollowing, isHeld, holdPlace, keepEnd, cacheKey, startNear, enabled: wanted = true }: Options): TranscriptWindow {
  const [switchedOn] = useState(windowEnabled)
  const enabled = switchedOn && wanted
  const [restored] = useState(() => {
    const entry = cacheKey === undefined ? undefined : saved.get(cacheKey)
    return entry && entry.layoutKey === layoutKey && enabled ? entry : undefined
  })
  const measuresRef = useRef<WindowMeasures>(restored?.measures ?? { strides: new Map(), gap: 12 })
  /** Where a fresh list starts; ``fresh`` says it was used. */
  const startFor = (rowKeys: readonly string[]) => {
    const start = { used: false, range: (n: number) => whole(n) }
    if (!enabled || !startNear) return start
    start.range = (n: number) => {
      start.used = true
      const height = scrollRef.current?.clientHeight || globalThis.innerHeight || 800
      return n === 0 ? whole(0) : startRange(rowKeys, measuresRef.current, startNear(), START_SCREENS * height)
    }
    return start
  }
  const [state, setState] = useState<WindowState>(() => {
    if (restored) return { keys: passedKeys, layoutKey, range: reconcileRange(restored.keys, passedKeys, restored.range), fresh: false }
    const start = startFor(passedKeys)
    const range = start.range(passedKeys.length)
    return { keys: passedKeys, layoutKey, range, fresh: start.used && passedKeys.length > 0 }
  })
  // A parent maps its rows to keys on every render (each streamed delta):
  // the same keys in a new array are the list held, so no state update (and
  // second run of the render) is made for a change of nothing.
  const keys = sameKeys(state.keys, passedKeys) ? state.keys : passedKeys
  // Turned off (a list grew past the size for a window, or shrank under it): every row.
  if (!enabled && (state.range.first !== 0 || state.range.last !== keys.length) && state.keys === keys) setState({ ...state, range: whole(keys.length), fresh: false })
  let current = state
  if (state.keys !== keys || state.layoutKey !== layoutKey) {
    if (state.layoutKey !== layoutKey) measuresRef.current = { strides: new Map(), gap: measuresRef.current.gap }
    const start = startFor(keys)
    const range = !enabled || state.layoutKey !== layoutKey ? whole(keys.length) : reconcileRange(state.keys, keys, state.range, start.range)
    current = { keys, layoutKey, range, fresh: (start.used && keys.length > 0) || state.fresh }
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
  const holdPlaceRef = useRef(holdPlace)
  const keepEndRef = useRef(keepEnd)
  useEffect(() => {
    isFollowingRef.current = isFollowing
    isHeldRef.current = isHeld
    holdPlaceRef.current = holdPlace
    keepEndRef.current = keepEnd
  })

  /** A row to keep in place across the next change: its key and top in the content. */
  const anchorRef = useRef<{ key: string; top: number } | null>(null)

  const apply = useCallback((next: WindowRange, sync: boolean) => {
    const set = () => setState((s) => (s.range.first === next.first && s.range.last === next.last ? s : { ...s, range: next }))
    if (sync) flushSync(set)
    else set()
  }, [])

  /**
   * ``atRest``: the scroll stopped, so trim to ``keep`` with no gap held for
   * scrolling back. False when it could not look (held, or rows not in yet).
   * ``inCommit``: called from a layout effect, whose update lands before
   * paint anyway (and where ``flushSync`` may not run).
   */
  const update = useCallback((atRest = false, inCommit = false): boolean => {
    const root = scrollRef.current
    const container = containerRef.current
    if (!enabled || !root || !container) return true
    if (isHeldRef.current()) return false
    container.style.minHeight = ''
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
      if (index >= next.first && index < next.last && boxes[j].bottom - viewTop > 0) anchor = { key: rowKeys[index], top: boxes[j].top - viewTop + root.scrollTop }
    }
    anchorRef.current = anchor
    // The list is on screen but none of its drawn rows are (a drag of the
    // scrubber, a jump): draw before the next paint.
    const box = container.getBoundingClientRect()
    container.style.minHeight = `${box.height}px`
    measuresRef.current.estimate = averageStride(measuresRef.current)
    const blank = box.bottom > viewTop && box.top < viewTop + view.height && (view.tops[0] > view.height || view.bottom < 0)
    apply(next, blank && !inCommit)
    return true
  }, [apply, containerRef, enabled, scrollRef])

  const measures = measuresRef.current
  const before = spacerHeight(keys, 0, range.first, measures)
  const after = spacerHeight(keys, range.last, keys.length, measures)

  // After a change, of the drawn rows or only of the height guessed above
  // them: put what the reader was looking at back where it was.
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    const root = scrollRef.current
    const container = containerRef.current
    anchorRef.current = null
    if (!root || !container || isHeldRef.current()) return
    // Following: the end is what stays put. Held on a row, a corrected guess
    // of the height above moved a chat that had just opened up from its end;
    // left alone, the view was blank until the next resize put it back.
    if (isFollowingRef.current()) {
      container.style.minHeight = ''
      keepEndRef.current?.()
      return
    }
    if (!holdPlaceRef.current?.() && anchor) {
      const el = rowElements(container).find((row) => row.dataset.windowRow === anchor.key)
      const dy = el ? contentTop(root, el) - anchor.top : 0
      if (Math.abs(dy) >= 1) root.scrollTop += dy
    }
    container.style.minHeight = ''
  }, [before, containerRef, range.first, range.last, scrollRef])

  // A fresh list, once the view is in place (the chat put at its end or
  // where the reader left off, by layout effects that ran first): grow to
  // the margins now, before paint. With no layout to read, every row.
  const fresh = current.fresh
  useLayoutEffect(() => {
    if (!fresh) return
    const root = scrollRef.current
    const noLayout = !root || root.clientHeight === 0
    setState((s) => ({ ...s, fresh: false, range: noLayout ? whole(s.keys.length) : s.range }))
    if (!noLayout) update(false, true)
  }, [fresh, scrollRef, update])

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

  const drawAround = useCallback((index: number) => {
    const n = keysRef.current.length
    if (!enabled || index < 0 || index >= n) return
    const at = rangeRef.current
    if (index >= at.first && index < at.last) return
    const height = scrollRef.current?.clientHeight ?? 800
    anchorRef.current = null
    apply(startRange(keysRef.current, measuresRef.current, index, KEEP_SCREENS * height), true)
  }, [apply, enabled, scrollRef])

  const drawEnd = useCallback(() => {
    const n = keysRef.current.length
    if (!enabled || rangeRef.current.last === n) return
    const height = scrollRef.current?.clientHeight ?? 800
    anchorRef.current = null
    apply(startRange(keysRef.current, measuresRef.current, null, (KEEP_SCREENS + 1) * height), true)
  }, [apply, enabled, scrollRef])

  return { first: range.first, last: range.last, before, after, drawAround, drawEnd }
}
