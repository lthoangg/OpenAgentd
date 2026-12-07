/* eslint-disable react-hooks/exhaustive-deps -- the refs and setters come in as arguments and never change: the rule cannot tell them from values, and
 * listing them (or `ref.current.x`) would only make a callback new when it need not be. */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { invoke } from '@tauri-apps/api/core'

import { BUBBLE_ROOM, BUBBLE_WIDTH, bubbleBelow, bubbleLeft } from './bubbles'
import {
  FRAME_SETTLE_MS,
  FRAME_SHRINK_AFTER_MS,
  FRAME_WAIT_MS,
  frameCovers,
  leadRect,
  growFrame,
  neededFrame,
  originMoves,
  shrinkable,
  toArea,
  type PetFrameView,
} from './frame'
import { isDragged, isJumping, liftOf, type PetMotion } from './pet-motion-state'
import { PET_UNPLACED, petFrameMachine, petPlaced, petShifting, type PetFrame, type PetFrameEvent } from './pet-frame-state'
import type { Box } from './state'

const FIT_COMMAND = 'pet_fit'

/** What the pet's size and its world are now (the page keeps it in a ref). */
export interface Geom {
  petWidth: number
  petHeight: number
  width: number
  height: number
}

interface FrameFitDeps {
  petRef: RefObject<HTMLDivElement | null>
  bubbleRef: RefObject<HTMLDivElement | null>
  badgeRef: RefObject<HTMLButtonElement | null>
  xRef: RefObject<number>
  yRef: RefObject<number>
  /** What the body is doing (pet-motion-state), read as it is now. */
  motionRef: RefObject<PetMotion>
  geomRef: RefObject<Geom>
  walkingRef: RefObject<boolean>
}

/**
 * The window's frame. The window is a lane of the work area, as tall as the
 * scene needs: the page asks for it with the hit areas (`pet_fit`), the shell
 * moves the window and says where it is (`pet-frame`). Everything the page
 * keeps is in area pixels; only the drawing is offset by the window's origin.
 * A bigger lane than needed is kept until the pet has been still for a while,
 * and a move that needs more room waits for it.
 * Hiding the pet while the window's corner moves is one machine
 * (``pet-frame-state``).
 */
export function useFrameFit({ petRef, bubbleRef, badgeRef, xRef, yRef, motionRef, geomRef, walkingRef }: FrameFitDeps) {
  const [frameView, setFrameView] = useState<PetFrameView | null>(null)
  // Whether the window is placed and its corner moving (pet-frame-state).
  // A ref, so the shell's answers and the timers read it as it is now;
  // ``frameShift`` mirrors it for drawing.
  const petFrame = useRef<PetFrame>(PET_UNPLACED)
  const [frameShift, setFrameShift] = useState<PetFrame>(PET_UNPLACED)
  const move = useCallback((event: PetFrameEvent) => {
    petFrame.current = petFrameMachine.transition(petFrame.current, event)
    setFrameShift(petFrame.current)
  }, [])
  /** The window's box in the area, as last told by the shell: the offset the page draws at. */
  const frameRef = useRef<Box>({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight })
  /** The frame last asked for (a bigger one is kept a while before it shrinks). */
  const wantRef = useRef<Box | null>(null)
  /** The pet's whole path in a move under way, or null: the window must hold all of it. */
  const reachRef = useRef<Box | null>(null)
  const shiftTimerRef = useRef(0)
  const shrinkTimerRef = useRef(0)
  const waitTimerRef = useRef(0)
  /** A move waiting for the window to have the room it needs. */
  const pendingRef = useRef<(() => void) | null>(null)
  const flushPendingRef = useRef<() => void>(() => {})
  const lastAreaRef = useRef<{ width: number; height: number } | null>(null)
  const lastFitRef = useRef('')

  /** Show the pet again after ``ms``, and start the move that waits for the room. */
  const settleAfter = useCallback((ms: number) => {
    window.clearTimeout(shiftTimerRef.current)
    shiftTimerRef.current = window.setTimeout(() => {
      move({ type: 'settled' })
      flushPendingRef.current()
    }, ms)
  }, [move])

  /** The shell placed or moved the window: draw at its offset, and show the pet again once it has settled. */
  const adoptFrame = useCallback((next: PetFrameView) => {
    const sameArea = lastAreaRef.current?.width === next.area.width && lastAreaRef.current.height === next.area.height
    lastAreaRef.current = next.area
    frameRef.current = next.frame
    // Another display: the frame asked for was in the old one's pixels.
    if (!sameArea) wantRef.current = null
    setFrameView((current) => {
      const same =
        current &&
        current.area.width === next.area.width &&
        current.area.height === next.area.height &&
        ['x', 'y', 'width', 'height'].every((k) => current.frame[k as keyof Box] === next.frame[k as keyof Box])
      return same ? current : next
    })
    const want = wantRef.current
    const wasShifting = petShifting(petFrame.current)
    // The shell's answer to an older request (or none of ours) keeps the wait.
    const answers = !want || !originMoves(next.frame, want)
    move({ type: 'framed', answers })
    if (!wasShifting) {
      // The room a move waits for came without the corner moving.
      if (pendingRef.current && (!want || frameCovers(next.frame, want))) flushPendingRef.current()
      return
    }
    if (answers) settleAfter(FRAME_SETTLE_MS)
  }, [move, settleAfter])

  const tryShrinkRef = useRef<() => void>(() => {})

  /** What the window needs now, in area pixels. */
  const currentNeed = useCallback((capture: boolean): Box => {
    const { petWidth: pw, petHeight: ph, width: w, height: h } = geomRef.current
    const top = yRef.current
    const rects: Box[] = []
    const bubble = bubbleRef.current
    if (bubble) {
      // Over the pet, or under it near the top; room for its tail and shadow.
      const bubbleHeight = bubble.offsetHeight || BUBBLE_ROOM
      const below = bubbleBelow(top)
      rects.push({
        x: bubbleLeft(xRef.current, w) - 24,
        y: (below ? top + ph + 16 : top - 16 - bubbleHeight) - 24,
        width: BUBBLE_WIDTH + 48,
        height: bubbleHeight + 48,
      })
    }
    return neededFrame({ area: { width: w, height: h }, pet: { x: xRef.current, y: top, width: pw, height: ph }, reach: reachRef.current, rects, dragging: capture })
  }, [])

  const scheduleShrink = useCallback(() => {
    if (shrinkTimerRef.current) return
    shrinkTimerRef.current = window.setTimeout(() => {
      shrinkTimerRef.current = 0
      tryShrinkRef.current()
    }, FRAME_SHRINK_AFTER_MS)
  }, [])

  /** Tell the shell where the pet can be clicked (area pixels), and the lane it needs. */
  const reportFit = useCallback(
    (capture: boolean, lead = 0) => {
      const origin = frameRef.current
      // The pet first (the shell reads the pointer near the first), then what hangs on it.
      const rects = [petRef.current, bubbleRef.current, badgeRef.current]
        .filter((el): el is HTMLDivElement | HTMLButtonElement => el !== null)
        .map((el, index) => {
          const r = el.getBoundingClientRect()
          const box = toArea({ x: r.left, y: r.top, width: r.width, height: r.height }, origin)
          // A little margin so the edge of the pet is easy to grab; a moving
          // pet's reaches ahead of it (`hitLead`).
          const margin = { x: box.x - 4, y: box.y - 4, width: box.width + 8, height: box.height + 8 }
          return index === 0 && el === petRef.current ? leadRect(margin, lead) : margin
        })
      let want: Box | undefined
      if (petPlaced(petFrame.current)) {
        const need = currentNeed(capture)
        let next = wantRef.current ?? frameRef.current
        if (!frameCovers(next, need)) next = growFrame(next, need)
        else if (shrinkable(next, need)) scheduleShrink()
        wantRef.current = want = next
        // Its top-left corner moves: hide the pet until the webview has redrawn there.
        if (petFrame.current.kind === 'placed' && originMoves(frameRef.current, next)) {
          move({ type: 'shift', key: JSON.stringify(next) })
          // Or not, for a frame it was hidden for already.
          if (petShifting(petFrame.current)) settleAfter(FRAME_WAIT_MS)
        }
      }
      const round = (b: Box) => [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]
      const key = JSON.stringify([rects.map(round), capture, want ? round(want) : null])
      if (key === lastFitRef.current) return
      lastFitRef.current = key
      void invoke(FIT_COMMAND, { rects, capture, frame: want }).catch(() => {})
    },
    [currentNeed, scheduleShrink, move, settleAfter],
  )

  // Still for a while: the lane shrinks to what the pet needs now.
  tryShrinkRef.current = () => {
    const motion = motionRef.current
    const quiet = !walkingRef.current && !isJumping(motion) && !isDragged(motion) && liftOf(motion) === null
    if (!quiet) {
      scheduleShrink()
      return
    }
    const want = wantRef.current
    const need = currentNeed(false)
    if (want && shrinkable(want, need)) {
      wantRef.current = need
      reportFit(false)
    }
  }

  flushPendingRef.current = () => {
    window.clearTimeout(waitTimerRef.current)
    const go = pendingRef.current
    pendingRef.current = null
    go?.()
  }

  /**
   * Start a move once the window holds all of its path (`reach`): ask for
   * the room, and go at once if it is there, else when the shell has made it
   * (or after a short wait). Without a shell frame it goes at once.
   */
  const needFrame = useCallback(
    (reach: Box, go: () => void) => {
      reachRef.current = reach
      if (!petPlaced(petFrame.current)) {
        go()
        return
      }
      reportFit(isDragged(motionRef.current))
      if (!petShifting(petFrame.current) && frameCovers(frameRef.current, wantRef.current ?? frameRef.current)) {
        go()
        return
      }
      pendingRef.current = go
      window.clearTimeout(waitTimerRef.current)
      waitTimerRef.current = window.setTimeout(() => flushPendingRef.current(), FRAME_WAIT_MS)
    },
    [reportFit],
  )
  useEffect(
    () => () => {
      window.clearTimeout(shiftTimerRef.current)
      window.clearTimeout(shrinkTimerRef.current)
      window.clearTimeout(waitTimerRef.current)
    },
    [],
  )

  return { frameView, shifting: petShifting(frameShift), frameRef, reachRef, adoptFrame, reportFit, needFrame }
}
