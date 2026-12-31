import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DURATIONS_S, prefersReducedMotion } from '@/lib/motion'
import { registerScrollTopHandler } from '@/lib/page/status-bar-scroll'
import { FOLLOWING, followMachine, followsEnd, type FollowEvent, type FollowMode } from './follow-state'
import { findBlock, firstBlockInView, savedPositions, type SavedPosition } from './saved-scroll-position'

const SCROLL_THRESHOLD = 40
/** Sending from up to this many screens above the end glides there; further jumps. */
const SMOOTH_SEND_SCREENS = 2
/** ms with no scroll event and no finger down before a touch scroll counts as at rest. */
const SCROLL_REST_MS = 140
/** Earlier turns start coming in this many screens above the first one. */
const OLDER_PREFETCH_SCREENS = 2
const OLDER_ZONE_MIN_PX = 300

/**
 * How close (px) the first turn may come to the top of the view before
 * earlier ones are asked for: two screens ahead, so they are in before a
 * fling, of a finger or a trackpad, gets there.
 */
export function olderZonePx(clientHeight: number): number {
  return Math.max(OLDER_ZONE_MIN_PX, clientHeight * OLDER_PREFETCH_SCREENS)
}
const USER_SCROLL_INTENT_MS = 250
/** Quiet time after the last visual-viewport resize before the keyboard counts as settled. */
export const KEYBOARD_SETTLE_MS = 120
const SCROLL_UP_KEYS = new Set(['PageUp', 'Home', 'ArrowUp'])
/** Keys that scroll down; Space is left out, since it also presses a focused fold header. */
const SCROLL_DOWN_KEYS = new Set(['PageDown', 'End', 'ArrowDown'])
const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])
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
  /** The last block, when it is a prompt the user wrote. */
  promptId?: string
  isEmpty?: boolean
  /** The column's width setting: a change reflows every block, and the reader keeps their place in the one they are in. */
  columnWidth?: string
  /** Earlier turns are wanted: the first one is near the top. ``moving`` while a touch scroll is under way. */
  onLoadOlderTop?: (moving: boolean) => void
  /** Empty room above the first turn (the touch runway), left out of "near the top". */
  topInset?: () => number
  /** A touch scroll has come to rest: nothing moving, no finger down. */
  onScrollRest?: () => void
  /** The hook moved the view by hand to keep the reader's place (a fold closing, a new column width). */
  onViewShift?: () => void
  /** The status bar jump has landed: the reader's place-keeping re-notes what
 * is at the top now, or the old place (below) would yank the view back. */
  onJumpLanded?: () => void
}

export function useAutoFollowScroll(options: UseAutoFollowScrollOptions = {}) {
  const { totalLen, lastContent, sessionId, promptId, isEmpty, columnWidth, onLoadOlderTop, topInset, onScrollRest, onViewShift, onJumpLanded } = options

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
  const lastViewHeightRef = useRef(0)
  const smoothScrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const smoothScrollFinishRef = useRef<(() => void) | null>(null)
  // A status bar tap is gliding the view to the start; true until it lands.
  const statusBarJumpRef = useRef(false)
  // Ends the status bar jump: the scroll handler calls it when the view is
  // at the start, whatever ``scrollend`` does.
  const statusBarJumpFinishRef = useRef<(() => void) | null>(null)
  const userScrollIntentUntilRef = useRef(0)
  // A wheel or a finger moved a following view up: where it was, until the
  // gesture ends (``settleNudge``).
  const nudgeFromRef = useRef<number | null>(null)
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
  const onViewShiftRef = useRef(onViewShift)
  const onJumpLandedRef = useRef(onJumpLanded)
  useEffect(() => {
    onLoadOlderTopRef.current = onLoadOlderTop
    topInsetRef.current = topInset
    onScrollRestRef.current = onScrollRest
    onViewShiftRef.current = onViewShift
    onJumpLandedRef.current = onJumpLanded
  }, [onLoadOlderTop, onScrollRest, onViewShift, topInset, onJumpLanded])
  // Touch scroll state, for ``isScrollAtRest``.
  const touchDownRef = useRef(false)
  const lastScrollAtRef = useRef(0)

  /** No finger on the transcript and no scroll event for a moment: a scrollTop write now stops nothing. */
  const isScrollAtRest = useCallback(
    () => !touchDownRef.current && performance.now() - lastScrollAtRef.current >= SCROLL_REST_MS,
    [],
  )

  // The mode on the scroller, for inspection and tests: ``live``, this hook
  // keeps the bottom in view (the ResizeObserver below); ``reading``,
  // ``AgentView/useReadingHold`` keeps what is being read in place.
  const syncAnchor = useCallback(() => {
    if (scrollRef.current) scrollRef.current.dataset.follow = followsEnd(followMode.current) ? 'live' : 'reading'
  }, [])

  /** The one way the follow mode changes; leaving ``settling`` drops its timer. */
  const move = useCallback((event: FollowEvent) => {
    const prev = followMode.current
    followMode.current = followMachine.transition(prev, event)
    if (followMode.current.kind !== 'settling' && foldTimerRef.current) {
      clearTimeout(foldTimerRef.current)
      foldTimerRef.current = null
    }
    if (followsEnd(followMode.current)) {
      nudgeFromRef.current = null
      // Forgotten here, not on the scroll event a glide ends with: WebKit
      // sends none, and the chat would open at the old place next time. A
      // return still waiting for its block follows the end only until then.
      const sid = sessionIdRef.current
      if (sid && !pendingRestoreRef.current) savedPositions.delete(sid)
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
      let continued = false
      const settle = () => finish(true)
      const finish = (reachedOrTimedOut = false) => {
        if (smoothScrollFinishRef.current !== finish) {
          el.removeEventListener('scrollend', settle)
          return
        }
        const target = Math.max(0, el.scrollHeight - el.clientHeight)
        // Late media can put much more content below the glide's original
        // destination. Continue once rather than snapping that distance.
        // The watchdog still settles immediately if the browser never glides.
        if (reachedOrTimedOut && !continued && followsEnd(followMode.current) &&
            Math.abs(el.scrollTop - bottom) <= 1 && target - bottom > SCROLL_THRESHOLD && !prefersReducedMotion()) {
          continued = true
          if (smoothScrollTimeoutRef.current) clearTimeout(smoothScrollTimeoutRef.current)
          el.scrollTo({ top: target, behavior: 'smooth' })
          smoothScrollTimeoutRef.current = setTimeout(settle, 600)
          return
        }
        smoothScrollFinishRef.current = null
        if (smoothScrollTimeoutRef.current) {
          clearTimeout(smoothScrollTimeoutRef.current)
          smoothScrollTimeoutRef.current = null
        }
        el.removeEventListener('scrollend', settle)
        // The reader scrolled against the glide: they stay where they went.
        if (followsEnd(followMode.current)) {
          if (Math.abs(el.scrollTop - target) > 1) {
            el.scrollTop = target
            lastScrollTopRef.current = el.scrollTop
          }
        }
        isProgrammaticScrollRef.current = false
      }
      smoothScrollFinishRef.current = finish
      el.addEventListener('scrollend', settle)
      smoothScrollTimeoutRef.current = setTimeout(settle, 600)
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

  /** Put a view that follows the end back on it, unless the reader or a glide has hold of it. */
  const keepEnd = useCallback(() => {
    const el = scrollRef.current
    if (!el || !followsEnd(followMode.current) || pointerDownRef.current) return
    // A glide to the end is under way; it settles on the new end itself.
    if (smoothScrollFinishRef.current) return
    const target = Math.max(0, el.scrollHeight - el.clientHeight)
    if (Math.abs(el.scrollTop - target) > 0.5) {
      el.scrollTop = target
      lastScrollTopRef.current = el.scrollTop
    }
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    lastScrollTopRef.current = el.scrollTop
    lastScrollHeightRef.current = el.scrollHeight
    lastViewHeightRef.current = el.clientHeight
    if (contentRef.current) {
      lastContentHeightRef.current = contentRef.current.getBoundingClientRect().height
    }

    const touchScroll = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
    let restTimer: ReturnType<typeof setTimeout> | null = null
    // Where a touch scroll under way has itself brought the view, apart from
    // what this hook wrote: put on the end mid-glide, an iOS view glides on
    // from its own place, above it. Touch events cannot tell the two apart,
    // since iOS sends none for a finger that lands on a gliding view.
    let glideTop: number | null = null
    const scheduleRest = () => {
      if (!touchScroll) return
      if (restTimer) clearTimeout(restTimer)
      restTimer = setTimeout(() => {
        restTimer = null
        // The finger is still down: its lift schedules this again.
        if (touchDownRef.current) return
        glideTop = null
        keepEnd()
        onScrollRestRef.current?.()
      }, SCROLL_REST_MS)
    }
    const onScroll = () => {
      const currentScrollTop = el.scrollTop
      const prevScrollTop = lastScrollTopRef.current
      lastScrollTopRef.current = currentScrollTop
      lastScrollAtRef.current = performance.now()
      // The status bar jump has landed: the hold ends with the arrival, so
      // the window re-ranges where the view is, not where the glide started.
      if (statusBarJumpRef.current && currentScrollTop <= 1) statusBarJumpFinishRef.current?.()

      const currentScrollHeight = el.scrollHeight
      const prevScrollHeight = lastScrollHeightRef.current
      lastScrollHeightRef.current = currentScrollHeight

      const scrolledFrom = glideTop ?? prevScrollTop
      // A write of this hook's is already the last known place. Past the end
      // (a bounce) counts as the end.
      if (touchScroll && currentScrollTop !== prevScrollTop) glideTop = Math.min(currentScrollTop, currentScrollHeight - el.clientHeight)

      const prevViewHeight = lastViewHeightRef.current
      lastViewHeightRef.current = el.clientHeight

      const content = contentRef.current
      const currentContentHeight = content ? content.getBoundingClientRect().height : 0
      const prevContentHeight = lastContentHeightRef.current
      if (content) {
        lastContentHeightRef.current = currentContentHeight
      }

      if (isProgrammaticScrollRef.current) return
      const dist = currentScrollHeight - currentScrollTop - el.clientHeight
      const atBottom = dist <= SCROLL_THRESHOLD
      // Content got shorter since the last look, or the view taller (a sent
      // draft gives the composer's lines back): the browser moved the view
      // (a clamp to the new bottom), not the reader.
      const layoutClamped =
        (prevScrollHeight > 0 && currentScrollHeight < prevScrollHeight) ||
        (prevContentHeight > 0 && currentContentHeight < prevContentHeight) ||
        (prevViewHeight > 0 && el.clientHeight > prevViewHeight)

      if (atBottom) {
        // Only the reader's own scroll re-attaches. A rebuild that shrinks
        // the transcript (a turn's end-of-turn sync closing the folds they
        // opened) can clamp them onto the bottom, and following from there
        // would pull them away from what they were reading.
        // Nor does a view on its way up: a prompt jump that starts at the end
        // passes through here, and following would take it back.
        const wentUp = currentScrollTop < prevScrollTop
        if (Date.now() >= userScrollIntentUntilRef.current && (followsEnd(followMode.current) || (!layoutClamped && !wentUp))) {
          move({ type: 'follow' })
          setChip(false)
        } else if (layoutClamped && !followsEnd(followMode.current)) {
          // Set down on the end, the reader has nothing left to jump to.
          // They follow again once they scroll down themselves.
          setChip(false)
        }
      } else if (followsEnd(followMode.current)) {
        if (!layoutClamped && !document.documentElement.hasAttribute('data-keyboard-open')) {
          if (currentScrollTop < scrolledFrom) {
            move({ type: 'leave' })
            setChip(true)
          }
        }
      } else if (followMode.current.kind === 'settling') {
        // While a fold closes, only the reader moves the view up without a shrink.
        if (!layoutClamped && currentScrollTop < prevScrollTop) {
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
      // A status bar jump gliding through the zone asks on landing instead.
      if (!statusBarJumpRef.current) {
        const firstTurnTop = currentScrollTop - (topInsetRef.current?.() ?? 0)
        if (firstTurnTop <= olderZonePx(el.clientHeight)) onLoadOlderTopRef.current?.(touchScroll)
      }
      scheduleRest()
      scheduleSave()
      if (nudgeFromRef.current !== null) {
        // Judged as the reader moves, not when it is over: the runway made at
        // rest changes ``scrollTop`` under them.
        if (nudgeFromRef.current - currentScrollTop > SCROLL_THRESHOLD) nudgeFromRef.current = null
        else scheduleNudge()
      }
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
        const box = anchor.getBoundingClientRect()
        savedPositions.set(sid, { anchorId, offset: box.top - el.getBoundingClientRect().top, height: box.height })
      })
    }

    // A trackpad's bounce, a finger that slipped: the view was at the end and
    // is still beside it once the gesture is over, so it follows again. Until
    // then it is the reader's, or many small steps up would never add up.
    let nudgeTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleNudge = () => {
      if (nudgeTimer) clearTimeout(nudgeTimer)
      nudgeTimer = setTimeout(settleNudge, USER_SCROLL_INTENT_MS)
    }
    const settleNudge = () => {
      nudgeTimer = null
      // The finger's lift schedules this again.
      if (nudgeFromRef.current === null || touchDownRef.current) return
      nudgeFromRef.current = null
      scrollToBottom()
    }

    const detachForUserScrollUp = () => {
      pendingRestoreRef.current = null
      userScrollIntentUntilRef.current = Date.now() + USER_SCROLL_INTENT_MS
      if (el.scrollHeight - el.clientHeight <= 1) return
      const wasFollowing = followsEnd(followMode.current)
      // The browser may have scrolled before it sends the wheel event, so
      // where the view was is what the last look saw.
      const from = Math.max(lastScrollTopRef.current, el.scrollTop)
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
        } else nudgeFromRef.current = from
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
      if (nudgeFromRef.current !== null) scheduleNudge()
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
      if (nudgeFromRef.current !== null) scheduleNudge()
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
      if (up) {
        detachForUserScrollUp()
        nudgeFromRef.current = null
      } else resumeAtEnd()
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
      onViewShiftRef.current?.()
      if (!following) return
      // Pinning the end while the fold closes would pull its header off the
      // place it was pressed; the fold has the view until it lands.
      move({ type: 'fold' })
      foldTimerRef.current = setTimeout(settleFold, FOLD_SETTLE_MS)
    })

    // Only the button that selects text; a context menu can swallow the release.
    const onPointerDown = (e: PointerEvent) => { pointerDownRef.current = !(e.button > 0) }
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
    window.addEventListener('contextmenu', onPointerUp, { passive: true })
    document.addEventListener('keydown', onKeyDown)

    return () => {
      if (restTimer) clearTimeout(restTimer)
      if (nudgeTimer) clearTimeout(nudgeTimer)
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchEnd)
      el.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      window.removeEventListener('contextmenu', onPointerUp)
      document.removeEventListener('keydown', onKeyDown)
      viewShifters.delete(el)
      // A fold mid-close when the transcript goes: its timer goes with it.
      if (followMode.current.kind === 'settling') move({ type: 'leave' })
      cancelAnimationFrame(saveFrameRef.current)
      saveFrameRef.current = 0
    }
  }, [keepEnd, move, scrollToBottom, setChip])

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
    nudgeFromRef.current = null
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

  // The browser does not hold the view when the column itself changes width.
  // A view that follows the end is kept there by the observer below.
  const columnWidthRef = useRef(columnWidth)
  useLayoutEffect(() => {
    if (columnWidthRef.current === columnWidth) return
    columnWidthRef.current = columnWidth
    const el = scrollRef.current
    const saved = sessionIdRef.current ? savedPositions.get(sessionIdRef.current) : undefined
    const anchor = el && saved && !followsEnd(followMode.current) ? findBlock(el, saved.anchorId) : null
    if (!el || !saved || !anchor) return
    const box = anchor.getBoundingClientRect()
    // Part way through a block, the same share of it stays above the view.
    const offset = saved.offset < 0 && saved.height > 0 ? saved.offset * (box.height / saved.height) : saved.offset
    el.scrollTop += box.top - el.getBoundingClientRect().top - offset
    lastScrollTopRef.current = el.scrollTop
    onViewShiftRef.current?.()
  }, [columnWidth])

  const seenRef = useRef<{ sessionId?: string; totalLen: number; promptId?: string }>({ totalLen: 0 })
  useLayoutEffect(() => {
    let behavior: ScrollBehavior = 'auto'
    // A prompt added to the chat on screen, not one that was already last when
    // an older page landed or the chat was opened.
    const seen = seenRef.current
    const sent = promptId !== undefined && promptId !== seen.promptId && seen.sessionId === sessionId && seen.totalLen > 0 && (totalLen ?? 0) > seen.totalLen
    seenRef.current = { sessionId, totalLen: totalLen ?? 0, promptId: promptId ?? (seen.sessionId === sessionId ? seen.promptId : undefined) }
    if (sent) {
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
      // Pressed on the transcript (selecting text): the lift pins the end.
      if (pointerDownRef.current && !sent) return
      // A glide to the end is under way (Jump to latest, a send): a delta
      // must not cut it short with an instant write; it lands on the end
      // as it finishes.
      if (behavior === 'auto' && smoothScrollFinishRef.current) return
      scrollToBottom(behavior)
    }
  }, [totalLen, lastContent, promptId, sessionId, move, scrollToBottom, syncAnchor, tryRestore])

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
      lastViewHeightRef.current = el.clientHeight
      lastScrollTopRef.current = el.scrollTop
      if (!followsEnd(followMode.current)) {
        // Content arrived below a reader set down on the end: the way back is open again.
        if (followMode.current.kind === 'reading' && el.scrollHeight - el.clientHeight - el.scrollTop > SCROLL_THRESHOLD) setChip(true)
        return
      }
      // A smaller view keeps the end in view every frame, the keyboard's
      // rise included: the shell eases its height on the keyboard's curve
      // (index.css, data-vp-rise), and the end rides up with the composer.
      // Left to the settle below, it slid under the composer and snapped
      // back once the keyboard stopped (a hitch, on-device report).
      keepEnd()
    })
    ro.observe(content)
    ro.observe(el)
    if (anchorRef.current) ro.observe(anchorRef.current)
    return () => ro.disconnect()
  }, [hasContent, keepEnd, setChip])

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
  const stopFollowing = useCallback(() => {
    nudgeFromRef.current = null
    move({ type: 'leave' })
  }, [move])

  // A status bar tap (the iOS shell, ``lib/page/status-bar-scroll``) takes the
  // transcript to the start of what is loaded: the follow mode lets go of
  // the end first, so the observer and the rest timers do not pull the view
  // back down.
  //
  // While the glide is under way the jump is a hold (``isProgrammaticJump``):
  // the window's re-range and its place-keeping write ``scrollTop``, and a
  // write stops a smooth scroll mid-glide — the same reason a prompt jump
  // holds the view while its turns land. The older-zone ask waits for the
  // landing too; the rest that follows brings earlier turns in as usual.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    let cancelJump: (() => void) | null = null
    const stop = registerScrollTopHandler(el, () => {
      cancelJump?.()
      pendingRestoreRef.current = null
      stopFollowing()
      setChip(true)
      if (prefersReducedMotion() || typeof el.scrollTo !== 'function' || el.scrollTop <= 1) {
        el.scrollTop = 0
        lastScrollTopRef.current = el.scrollTop
        onJumpLandedRef.current?.()
        return
      }
      statusBarJumpRef.current = true
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = () => {
        if (!statusBarJumpRef.current) return
        statusBarJumpRef.current = false
        statusBarJumpFinishRef.current = null
        el.removeEventListener('scrollend', finish)
        if (timer !== undefined) clearTimeout(timer)
        cancelJump = null
        // A glide can be cut short (a layout write, a WebView that ends it
        // early): the jump still arrives, the last of it instantly.
        if (el.scrollTop > 1) {
          el.scrollTop = 0
          lastScrollTopRef.current = el.scrollTop
        }
        // The view is at the start: re-note what is at the top, so the
        // place-keeping below holds the start instead of the old place.
        onJumpLandedRef.current?.()
        // The window stood down for the glide: put it on the view's new place.
        el.dispatchEvent(new Event('scroll'))
      }
      timer = setTimeout(finish, 1200)
      el.addEventListener('scrollend', finish)
      cancelJump = finish
      statusBarJumpFinishRef.current = finish
      el.scrollTo({ top: 0, behavior: 'smooth' })
    })
    return () => {
      cancelJump?.()
      statusBarJumpFinishRef.current = null
      stop()
    }
  }, [stopFollowing, setChip])

  /** The status bar jump glides the view: while it runs, place-keeping stands down. */
  const isProgrammaticJump = useCallback(() => statusBarJumpRef.current, [])

  return {
    scrollRef,
    contentRef,
    anchorRef,
    isFollowing,
    keepEnd,
    stopFollowing,
    showScrollBtn,
    scrollToBottom,
    jumpToLatest,
    isScrollAtRest,
    isProgrammaticJump,
  }
}
