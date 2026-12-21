import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DURATIONS_S, prefersReducedMotion } from '@/lib/motion'
import { FOLLOWING, followMachine, followsEnd, type FollowEvent, type FollowMode } from './follow-state'

const SCROLL_THRESHOLD = 40
/** Sending from up to this many screens above the end glides there; further jumps. */
const SMOOTH_SEND_SCREENS = 2
/** ms with no scroll event and no finger down before a touch scroll counts as at rest. */
const SCROLL_REST_MS = 140
/** On touch, earlier turns start coming in this many screens above the first one. */
const OLDER_PREFETCH_SCREENS = 2
const OLDER_ZONE_MIN_PX = 300

/**
 * How close (px) the first turn may come to the top of the view before
 * earlier ones are asked for. With a mouse, near the very top; on touch,
 * two screens ahead, so they are in before a fling gets there.
 */
export function olderZonePx(clientHeight: number, touch: boolean): number {
  return touch ? Math.max(OLDER_ZONE_MIN_PX, clientHeight * OLDER_PREFETCH_SCREENS) : OLDER_ZONE_MIN_PX
}
const USER_SCROLL_INTENT_MS = 250
/** Quiet time after the last visual-viewport resize before the keyboard counts as settled. */
export const KEYBOARD_SETTLE_MS = 120
const SCROLL_UP_KEYS = new Set(['PageUp', 'Home', 'ArrowUp'])
/** Keys that scroll down; Space is left out, since it also presses a focused fold header. */
const SCROLL_DOWN_KEYS = new Set(['PageDown', 'End', 'ArrowDown'])
const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])
/** Text lines one Vim motion step scrolls; kept local so no new module joins startup. */
const VIM_SCROLL_LINES = 3
function scrollTranscriptLines(el: HTMLElement, lines: number): void {
  const style = getComputedStyle(el)
  const line = Number.parseFloat(style.lineHeight)
  const size = Number.parseFloat(style.fontSize)
  const px = Number.isFinite(line) && line > 0 ? line : Number.isFinite(size) && size > 0 ? size * 1.5 : 16
  const max = Math.max(0, el.scrollHeight - el.clientHeight)
  el.scrollTop = Math.max(0, Math.min(el.scrollTop + px * lines, max))
}
/** How long a return to a session waits for its anchor block to render. */
const RESTORE_WAIT_MS = 3000
/** A fold closing in place moves for ``base`` (``Collapsible``); following resumes once it has landed. */
const FOLD_SETTLE_MS = DURATIONS_S.base * 1000 + 80

/** Each transcript's follow hook, so a fold closing in place can shift the view through it. */
const viewShifters = new WeakMap<Element, (dy: number) => void>()

/**
 * Shift a transcript's view by ``dy`` for a layout change the reader did not
 * make: a fold closing in place, its header kept where it was pressed. The
 * follow hook makes the shift, so it never reads as the reader scrolling up;
 * a scroller with no hook shifts as it is.
 */
export function shiftTranscriptView(el: HTMLElement, dy: number): void {
  const shift = viewShifters.get(el)
  if (shift) shift(dy)
  else el.scrollTop += dy
}

/**
 * Where each session was left scrolled up: the first block in view and its
 * offset from the viewport top. A session left at the bottom has no entry
 * and keeps following. In memory only, like the rest of the view state.
 */
interface SavedPosition {
  anchorId: string
  offset: number
}
const savedPositions = new Map<string, SavedPosition>()

/** The block a session was left scrolled up at, if it was: the view returns there. */
export function savedAnchorId(sessionId: string): string | undefined {
  return savedPositions.get(sessionId)?.anchorId
}

export function _resetScrollMemoryForTests(): void {
  savedPositions.clear()
}

/** The first ``[data-block-id]`` whose bottom is below the viewport top. */
function firstBlockInView(root: HTMLElement): HTMLElement | null {
  const blocks = root.querySelectorAll<HTMLElement>('[data-block-id]')
  const top = root.getBoundingClientRect().top
  // Blocks are in document order, so their bottoms only grow: bisect.
  let lo = 0
  let hi = blocks.length - 1
  let found: HTMLElement | null = null
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (blocks[mid].getBoundingClientRect().bottom > top) {
      found = blocks[mid]
      hi = mid - 1
    } else {
      lo = mid + 1
    }
  }
  return found
}

function findBlock(root: HTMLElement, id: string): HTMLElement | null {
  for (const el of root.querySelectorAll<HTMLElement>('[data-block-id]')) if (el.dataset.blockId === id) return el
  return null
}

function isInsideScrollableChild(root: HTMLElement, target: EventTarget | null, deltaY: number): boolean {
  if (!target || !(target instanceof Element)) return false
  let curr: Element | null = target
  while (curr && curr !== root) {
    if (curr instanceof HTMLElement) {
      const style = window.getComputedStyle(curr)
      const isScrollable =
        (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflow === 'auto' || style.overflow === 'scroll') &&
        curr.scrollHeight > curr.clientHeight
      if (isScrollable) {
        const isContain = style.overscrollBehavior === 'contain' || style.overscrollBehaviorY === 'contain'
        if (deltaY < 0 && (curr.scrollTop > 0 || isContain)) return true
        if (deltaY > 0 && (curr.scrollTop < curr.scrollHeight - curr.clientHeight - 1 || isContain)) return true
      }
    }
    curr = curr.parentElement
  }
  return false
}

export interface UseAutoFollowScrollOptions {
  totalLen?: number
  lastContent?: string
  sessionId?: string
  isUserMessage?: boolean
  isEmpty?: boolean
  /** Earlier turns are wanted: the first one is near the top. ``moving`` while a touch scroll is under way. */
  onLoadOlderTop?: (moving: boolean) => void
  /** Empty room above the first turn (the touch runway), left out of "near the top". */
  topInset?: () => number
  /** A touch scroll has come to rest: nothing moving, no finger down. */
  onScrollRest?: () => void
}

export function useAutoFollowScroll(options: UseAutoFollowScrollOptions = {}) {
  const { totalLen, lastContent, sessionId, isUserMessage, isEmpty, onLoadOlderTop, topInset, onScrollRest } = options

  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const anchorRef = useRef<HTMLDivElement>(null)
  // Following the end, reading, or a fold settling (``follow-state.ts``);
  // changed only through ``move``.
  const followMode = useRef<FollowMode>(FOLLOWING)
  const isProgrammaticScrollRef = useRef(false)
  const lastScrollTopRef = useRef(0)
  const lastScrollHeightRef = useRef(0)
  const lastContentHeightRef = useRef(0)
  const smoothScrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const smoothScrollFinishRef = useRef<(() => void) | null>(null)
  const userScrollIntentUntilRef = useRef(0)
  const pointerDownRef = useRef(false)
  const [showScrollBtn, setShowScrollBtn] = useState(false)
  // ``showScrollBtn`` for the listeners, which must not re-render to read it.
  const chipRef = useRef(false)
  // Lands a fold closing in place (the ``settling`` mode).
  const foldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sessionIdRef = useRef(sessionId)
  // A return to a session left scrolled up, until its anchor renders.
  const pendingRestoreRef = useRef<(SavedPosition & { until: number }) | null>(null)
  const saveFrameRef = useRef(0)

  const onLoadOlderTopRef = useRef(onLoadOlderTop)
  const topInsetRef = useRef(topInset)
  const onScrollRestRef = useRef(onScrollRest)
  useEffect(() => {
    onLoadOlderTopRef.current = onLoadOlderTop
    topInsetRef.current = topInset
    onScrollRestRef.current = onScrollRest
  }, [onLoadOlderTop, onScrollRest, topInset])
  // Touch scroll state, for ``isScrollAtRest``.
  const touchDownRef = useRef(false)
  const lastScrollAtRef = useRef(0)

  /** No finger on the transcript and no scroll event for a moment: a scrollTop write now stops nothing. */
  const isScrollAtRest = useCallback(
    () => !touchDownRef.current && performance.now() - lastScrollAtRef.current >= SCROLL_REST_MS,
    [],
  )

  // Two anchoring modes, keyed on ``data-follow`` (index.css):
  // - ``live``: the scroller opts out of native anchoring and this hook keeps
  //   the bottom in view (the ResizeObserver below). The sentinel's own
  //   ``overflow-anchor`` is kept in step for engines that honour it.
  // - ``reading``: the reader scrolled up, so the scroller opts in and the
  //   browser holds the first visible block still when content above it
  //   grows or shrinks (an image, KaTeX, a late highlight, a tool row).
  const syncAnchor = useCallback(() => {
    const following = followsEnd(followMode.current)
    const el = scrollRef.current
    if (el) el.dataset.follow = following ? 'live' : 'reading'
    const anchor = anchorRef.current
    if (!anchor) return
    anchor.style.overflowAnchor = following ? 'auto' : 'none'
  }, [])

  /** The one way the follow mode changes; leaving ``settling`` drops its timer. */
  const move = useCallback((event: FollowEvent) => {
    const prev = followMode.current
    followMode.current = followMachine.transition(prev, event)
    if (followMode.current.kind !== 'settling' && foldTimerRef.current) {
      clearTimeout(foldTimerRef.current)
      foldTimerRef.current = null
    }
    syncAnchor()
  }, [syncAnchor])

  /**
   * "Jump to latest" shows while the view is away from the end and not
   * following it, whatever moved it there: the reader, a prompt jump, a
   * restore. A layout that sets a reader down on the end takes it away.
   */
  const setChip = useCallback((shown: boolean) => {
    if (chipRef.current === shown) return
    chipRef.current = shown
    setShowScrollBtn(shown)
  }, [])

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = scrollRef.current
    if (!el) return
    const bottom = Math.max(0, el.scrollHeight - el.clientHeight)
    move({ type: 'follow' })
    userScrollIntentUntilRef.current = 0
    setChip(false)
    if (behavior === 'smooth' && typeof el.scrollTo === 'function') {
      if (smoothScrollTimeoutRef.current) {
        clearTimeout(smoothScrollTimeoutRef.current)
        smoothScrollTimeoutRef.current = null
      }
      if (smoothScrollFinishRef.current) {
        smoothScrollFinishRef.current()
      }
      isProgrammaticScrollRef.current = true
      el.scrollTo({ top: bottom, behavior: 'smooth' })
      let finished = false
      const finish = () => {
        if (finished) return
        finished = true
        smoothScrollFinishRef.current = null
        if (smoothScrollTimeoutRef.current) {
          clearTimeout(smoothScrollTimeoutRef.current)
          smoothScrollTimeoutRef.current = null
        }
        el.removeEventListener('scrollend', finish)
        // The reader scrolled against the glide: they stay where they went.
        if (followsEnd(followMode.current)) {
          const target = Math.max(0, el.scrollHeight - el.clientHeight)
          if (Math.abs(el.scrollTop - target) > 1) {
            el.scrollTop = target
            lastScrollTopRef.current = el.scrollTop
          }
        }
        isProgrammaticScrollRef.current = false
      }
      smoothScrollFinishRef.current = finish
      el.addEventListener('scrollend', finish)
      smoothScrollTimeoutRef.current = setTimeout(finish, 600)
    } else {
      if (smoothScrollTimeoutRef.current) {
        clearTimeout(smoothScrollTimeoutRef.current)
        smoothScrollTimeoutRef.current = null
      }
      if (smoothScrollFinishRef.current) {
        smoothScrollFinishRef.current = null
      }
      isProgrammaticScrollRef.current = false
      el.scrollTop = bottom
      lastScrollTopRef.current = el.scrollTop
    }
  }, [move, setChip])

  /**
   * Jump to latest: a glide from up to two screens away, as a send makes.
   * From further back the view first cuts to a screen above the end (a
   * glide there only paints the turns in between) and glides the rest, so
   * it never lands with a bare snap. Reduced motion jumps.
   */
  const jumpToLatest = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const distance = el.scrollHeight - el.clientHeight - el.scrollTop
    if (prefersReducedMotion()) {
      scrollToBottom('auto')
      return
    }
    if (distance > el.clientHeight * SMOOTH_SEND_SCREENS) {
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight * 2)
      lastScrollTopRef.current = el.scrollTop
    }
    scrollToBottom('smooth')
  }, [scrollToBottom])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    lastScrollTopRef.current = el.scrollTop
    lastScrollHeightRef.current = el.scrollHeight
    if (contentRef.current) {
      lastContentHeightRef.current = contentRef.current.getBoundingClientRect().height
    }

    const touchScroll = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
    let restTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleRest = () => {
      if (!touchScroll) return
      if (restTimer) clearTimeout(restTimer)
      restTimer = setTimeout(() => {
        restTimer = null
        // The finger is still down: its lift schedules this again.
        if (!touchDownRef.current) onScrollRestRef.current?.()
      }, SCROLL_REST_MS)
    }
    const onScroll = () => {
      const currentScrollTop = el.scrollTop
      const prevScrollTop = lastScrollTopRef.current
      lastScrollTopRef.current = currentScrollTop
      lastScrollAtRef.current = performance.now()

      const currentScrollHeight = el.scrollHeight
      const prevScrollHeight = lastScrollHeightRef.current
      lastScrollHeightRef.current = currentScrollHeight

      const content = contentRef.current
      const currentContentHeight = content ? content.getBoundingClientRect().height : 0
      const prevContentHeight = lastContentHeightRef.current
      if (content) {
        lastContentHeightRef.current = currentContentHeight
      }

      if (isProgrammaticScrollRef.current) return
      const dist = currentScrollHeight - currentScrollTop - el.clientHeight
      const atBottom = dist <= SCROLL_THRESHOLD
      // Content got shorter since the last look: the browser moved the view
      // (a clamp to the new bottom), not the reader.
      const layoutShrank =
        (prevScrollHeight > 0 && currentScrollHeight < prevScrollHeight) ||
        (prevContentHeight > 0 && currentContentHeight < prevContentHeight)

      if (atBottom) {
        // Only the reader's own scroll re-attaches. A rebuild that shrinks
        // the transcript (a turn's end-of-turn sync closing the folds they
        // opened) can clamp them onto the bottom, and following from there
        // would pull them away from what they were reading.
        if (Date.now() >= userScrollIntentUntilRef.current && (followsEnd(followMode.current) || !layoutShrank)) {
          move({ type: 'follow' })
          setChip(false)
        } else if (layoutShrank && !followsEnd(followMode.current)) {
          // Set down on the end, the reader has nothing left to jump to.
          // They follow again once they scroll down themselves.
          setChip(false)
        }
      } else if (followsEnd(followMode.current)) {
        if (!layoutShrank && !document.documentElement.hasAttribute('data-keyboard-open')) {
          const isScrollUp = currentScrollTop < prevScrollTop
          if (isScrollUp) {
            move({ type: 'leave' })
            setChip(true)
          }
        }
      } else if (followMode.current.kind === 'settling') {
        // While a fold closes, only the reader moves the view up without a shrink.
        if (!layoutShrank && currentScrollTop < prevScrollTop) {
          move({ type: 'leave' })
          setChip(true)
        }
      } else {
        // Away from the end and not following (the reader's scroll, or a
        // jump the app made): offer the way back.
        setChip(true)
      }

      // Near the first turn earlier ones are asked for. On touch that is
      // two screens ahead and mid-fling too: AgentView lands them in the
      // runway above, so the turns in view never move and nothing writes
      // scrollTop, which would stop the fling (an iOS flicker, on-device).
      const firstTurnTop = currentScrollTop - (topInsetRef.current?.() ?? 0)
      if (firstTurnTop <= olderZonePx(el.clientHeight, touchScroll)) onLoadOlderTopRef.current?.(touchScroll)
      scheduleRest()
      scheduleSave()
    }

    // Remember where the reader is, once a frame while they scroll, so a
    // switch away (whose re-render replaces the blocks) has it on record.
    const scheduleSave = () => {
      if (saveFrameRef.current) return
      const sid = sessionIdRef.current
      saveFrameRef.current = requestAnimationFrame(() => {
        saveFrameRef.current = 0
        if (!sid || sid !== sessionIdRef.current || pendingRestoreRef.current) return
        if (followsEnd(followMode.current)) {
          savedPositions.delete(sid)
          return
        }
        const anchor = firstBlockInView(el)
        const anchorId = anchor?.dataset.blockId
        if (!anchor || !anchorId) return
        savedPositions.set(sid, { anchorId, offset: anchor.getBoundingClientRect().top - el.getBoundingClientRect().top })
      })
    }

    const detachForUserScrollUp = () => {
      pendingRestoreRef.current = null
      userScrollIntentUntilRef.current = Date.now() + USER_SCROLL_INTENT_MS
      if (el.scrollHeight - el.clientHeight <= 1) return
      const wasFollowing = followsEnd(followMode.current)
      move({ type: 'leave' })
      if (wasFollowing) {
        // A glide to the end is under way: the reader took the view back.
        // Chromium keeps a scripted glide running through the wheel; an
        // instant scroll to where it is now stops it.
        const finishGlide = smoothScrollFinishRef.current
        if (finishGlide) {
          if (typeof el.scrollTo === 'function') el.scrollTo({ top: el.scrollTop, behavior: 'instant' })
          lastScrollTopRef.current = el.scrollTop
          finishGlide()
        }
      }
      setChip(true)
    }

    // A scroll down at the end moves nothing and fires no scroll event: the
    // reader is back at the end, so the transcript follows again.
    const resumeAtEnd = () => {
      if (followsEnd(followMode.current)) return
      if (el.scrollHeight - el.clientHeight - el.scrollTop > SCROLL_THRESHOLD) return
      pendingRestoreRef.current = null
      move({ type: 'follow' })
      setChip(false)
    }

    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0 || isInsideScrollableChild(el, e.target, e.deltaY)) return
      if (e.deltaY > 0) {
        resumeAtEnd()
        return
      }
      detachForUserScrollUp()
      // A scroll up at the top moves nothing and fires no scroll event: a
      // reader who got there while a page was landing would wait for ever.
      if (el.scrollTop - (topInsetRef.current?.() ?? 0) <= 1) onLoadOlderTopRef.current?.(false)
    }
    let lastTouchY: number | null = null
    let lastTouchTarget: EventTarget | null = null
    const onTouchStart = (e: TouchEvent) => {
      touchDownRef.current = true
      lastTouchY = e.touches[0]?.clientY ?? null
      lastTouchTarget = e.target
    }
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length > 0) return
      touchDownRef.current = false
      scheduleRest()
    }
    const onTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY
      if (y === undefined) return
      if (lastTouchY !== null && y > lastTouchY) {
        if (!isInsideScrollableChild(el, lastTouchTarget ?? e.target, -1)) {
          detachForUserScrollUp()
        }
      } else if (lastTouchY !== null && y < lastTouchY) {
        if (!isInsideScrollableChild(el, lastTouchTarget ?? e.target, 1)) resumeAtEnd()
      }
      lastTouchY = y
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const up = SCROLL_UP_KEYS.has(e.key)
      if (!up && !SCROLL_DOWN_KEYS.has(e.key)) return
      const target = e.target as HTMLElement | null
      if (target && target !== document.body && !el.contains(target)) return
      if (target && (target.isContentEditable || EDITABLE_TAGS.has(target.tagName))) return
      // Vim mode's j/k/gg/G arrive as untrusted synthetic arrows, Home and
      // End. Move the transcript by three text lines or to its ends only for
      // those presses that no widget already took; native presses keep the
      // browser's and the focused child's own answer.
      const vimPress = !e.isTrusted && !e.defaultPrevented && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey
      if (vimPress) {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          scrollTranscriptLines(el, (e.key === 'ArrowDown' ? 1 : -1) * VIM_SCROLL_LINES)
          e.preventDefault()
        } else if (e.key === 'Home') {
          el.scrollTop = 0
          lastScrollTopRef.current = el.scrollTop
          e.preventDefault()
        } else if (e.key === 'End') {
          scrollToBottom()
          e.preventDefault()
        }
      }
      if (up) detachForUserScrollUp()
      else resumeAtEnd()
    }

    // A fold closing in place shifts the view through here (``shiftTranscriptView``).
    const settleFold = () => {
      foldTimerRef.current = null
      if (followMode.current.kind !== 'settling') return
      // Everything after the fold was on screen, so it has landed with the
      // end in view; anything that streamed in meanwhile is followed now.
      scrollToBottom()
    }
    viewShifters.set(el, (dy) => {
      const following = followsEnd(followMode.current)
      el.scrollTop += dy
      lastScrollTopRef.current = el.scrollTop
      if (!following) return
      // Pinning the end while the fold closes would pull its header off the
      // place it was pressed; the fold has the view until it lands.
      move({ type: 'fold' })
      foldTimerRef.current = setTimeout(settleFold, FOLD_SETTLE_MS)
    })

    const onPointerDown = () => { pointerDownRef.current = true }
    const onPointerUp = () => {
      if (!pointerDownRef.current) return
      pointerDownRef.current = false
      if (!followsEnd(followMode.current)) return
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight)
      lastScrollTopRef.current = el.scrollTop
    }

    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', onWheel, { passive: true })
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })
    el.addEventListener('touchend', onTouchEnd, { passive: true })
    el.addEventListener('touchcancel', onTouchEnd, { passive: true })
    el.addEventListener('pointerdown', onPointerDown, { passive: true })
    window.addEventListener('pointerup', onPointerUp, { passive: true })
    window.addEventListener('pointercancel', onPointerUp, { passive: true })
    document.addEventListener('keydown', onKeyDown)

    return () => {
      if (restTimer) clearTimeout(restTimer)
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchEnd)
      el.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      document.removeEventListener('keydown', onKeyDown)
      viewShifters.delete(el)
      // A fold mid-close when the transcript goes: its timer goes with it.
      if (followMode.current.kind === 'settling') move({ type: 'leave' })
      cancelAnimationFrame(saveFrameRef.current)
      saveFrameRef.current = 0
    }
  }, [move, scrollToBottom, setChip])

  // A view too short to scroll never comes to rest by scrolling, so on touch
  // a session's content appearing counts as a rest once (the transcript
  // draws its newest turns first and fills from there).
  useEffect(() => {
    if (isEmpty || typeof window.matchMedia !== 'function' || !window.matchMedia('(pointer: coarse)').matches) return
    const timer = setTimeout(() => { if (!touchDownRef.current) onScrollRestRef.current?.() }, SCROLL_REST_MS)
    return () => clearTimeout(timer)
  }, [isEmpty, sessionId])

  /** Put a returning session back where it was left; false until its anchor renders. */
  const tryRestore = useCallback((): boolean => {
    const pending = pendingRestoreRef.current
    const el = scrollRef.current
    if (!pending || !el) return false
    if (Date.now() > pending.until) {
      pendingRestoreRef.current = null
      return false
    }
    const anchor = findBlock(el, pending.anchorId)
    if (!anchor) return false
    pendingRestoreRef.current = null
    move({ type: 'leave' })
    el.scrollTop += anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - pending.offset
    lastScrollTopRef.current = el.scrollTop
    setChip(true)
    return true
  }, [move, setChip])

  // Before paint, so a scroll event the swap causes is neither saved under
  // the session being left nor saved over the one being entered.
  useLayoutEffect(() => {
    sessionIdRef.current = sessionId
    cancelAnimationFrame(saveFrameRef.current)
    saveFrameRef.current = 0
    const saved = sessionId ? savedPositions.get(sessionId) : undefined
    pendingRestoreRef.current = saved ? { ...saved, until: Date.now() + RESTORE_WAIT_MS } : null
  }, [sessionId])

  // Layout effects, like the one above: a switch's or a load's first frame
  // paints already at the bottom (or the restored spot), never at the top.
  useLayoutEffect(() => {
    if (tryRestore()) return
    // Until a returning session's anchor renders, follow the bottom.
    move({ type: 'follow' })
    setChip(false)
    scrollToBottom()
  }, [sessionId, move, scrollToBottom, setChip, tryRestore])

  useLayoutEffect(() => {
    let behavior: ScrollBehavior = 'auto'
    if (isUserMessage) {
      // Sending in a session returns it to the live end: a glide when the
      // reader was a short way up (as a prompt jump within two screens),
      // a jump from further back.
      pendingRestoreRef.current = null
      const el = scrollRef.current
      if (!followsEnd(followMode.current) && el && !prefersReducedMotion()) {
        const distance = el.scrollHeight - el.clientHeight - el.scrollTop
        if (distance <= el.clientHeight * SMOOTH_SEND_SCREENS) behavior = 'smooth'
      }
      move({ type: 'follow' })
    }
    if (pendingRestoreRef.current && tryRestore()) return
    if (followsEnd(followMode.current)) {
      syncAnchor()
      // A glide to the end is under way (Jump to latest, a send): a delta
      // must not cut it short with an instant write; it lands on the end
      // as it finishes.
      if (behavior === 'auto' && smoothScrollFinishRef.current) return
      scrollToBottom(behavior)
    }
  }, [totalLen, lastContent, isUserMessage, move, scrollToBottom, syncAnchor, tryRestore])

  useEffect(() => {
    if (!isEmpty) return
    move({ type: 'follow' })
    setChip(false)
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [isEmpty, move, setChip])

  const hasContent = !isEmpty
  useEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      const nextContentHeight = content.getBoundingClientRect().height
      // Recorded while reading too, so a later shrink is measured against
      // the content as it was, not as it was at the last scroll event. The
      // view too: a shrink clamps it to the new end, and when the layout
      // grows back before that clamp's scroll event (the sidebar closing
      // beside the Review panel widens the chat for a frame), the event must
      // not read as the reader scrolling up from where they were before.
      lastContentHeightRef.current = nextContentHeight
      lastScrollHeightRef.current = el.scrollHeight
      lastScrollTopRef.current = el.scrollTop
      if (!followsEnd(followMode.current)) {
        // Content arrived below a reader set down on the end: the way back is open again.
        if (followMode.current.kind === 'reading' && el.scrollHeight - el.clientHeight - el.scrollTop > SCROLL_THRESHOLD) setChip(true)
        return
      }
      if (pointerDownRef.current) return
      // A glide to the end is under way; it settles on the new end itself.
      if (smoothScrollFinishRef.current) return
      // A smaller view keeps the end in view every frame, the keyboard's
      // rise included: the shell eases its height on the keyboard's curve
      // (index.css, data-vp-rise), and the end rides up with the composer.
      // Left to the settle below, it slid under the composer and snapped
      // back once the keyboard stopped (a hitch, on-device report).
      const target = Math.max(0, el.scrollHeight - el.clientHeight)
      if (Math.abs(el.scrollTop - target) > 0.5) {
        el.scrollTop = target
        lastScrollTopRef.current = el.scrollTop
      }
    })
    ro.observe(content)
    ro.observe(el)
    if (anchorRef.current) ro.observe(anchorRef.current)
    return () => ro.disconnect()
  }, [hasContent, setChip])

  // A backstop for the soft keyboard: the observer above keeps the end in
  // view as the scrollport shrinks, and this re-pins once more after the
  // keyboard has settled, for a WebView that resizes without a layout the
  // observer sees.
  useEffect(() => {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return
    const root = document.documentElement
    const vv = window.visualViewport
    let open = root.hasAttribute('data-keyboard-open')
    let timer: ReturnType<typeof setTimeout> | null = null
    const repin = () => {
      timer = null
      vv?.removeEventListener('resize', settle)
      if (followsEnd(followMode.current)) scrollToBottom()
    }
    function settle() {
      if (timer) clearTimeout(timer)
      timer = setTimeout(repin, KEYBOARD_SETTLE_MS)
    }
    const observer = new MutationObserver(() => {
      const next = root.hasAttribute('data-keyboard-open')
      if (next === open) return
      open = next
      if (!next) return
      vv?.addEventListener('resize', settle)
      settle()
    })
    observer.observe(root, { attributes: true, attributeFilter: ['data-keyboard-open'] })
    return () => {
      observer.disconnect()
      if (timer) clearTimeout(timer)
      vv?.removeEventListener('resize', settle)
    }
  }, [scrollToBottom])

  /** The end is kept in view as content arrives. */
  const isFollowing = useCallback(() => followsEnd(followMode.current), [])
  /** The app moved the view away from the end (a prompt jump): stop following it. */
  const stopFollowing = useCallback(() => move({ type: 'leave' }), [move])

  return {
    scrollRef,
    contentRef,
    anchorRef,
    isFollowing,
    stopFollowing,
    showScrollBtn,
    scrollToBottom,
    jumpToLatest,
    isScrollAtRest,
  }
}
