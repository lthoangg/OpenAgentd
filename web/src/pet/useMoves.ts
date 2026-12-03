/* eslint-disable react-hooks/exhaustive-deps -- the refs and setters come in as arguments and never change: the rule cannot tell them from values, and
 * listing them (or `ref.current.x`) would only make a callback new when it need not be. */
import { useCallback, useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react'

import {
  DUST_MS,
  JUMP_CROUCH_MS,
  JUMP_LOOK_MS,
  LAND_MS,
  type Box,
  type PetMovement,
} from './state'
import {
  JUMP_STEPS,
  chooseLift,
  fallCapped,
  fallMs,
  fallTarget,
  followLedge,
  jumpMs,
  jumpPath,
  jumpReach,
  liftsAllowed,
  throwPath,
  type Ledge,
  type Perch,
  type Velocity,
} from './motion'
import type { Geom } from './useFrameFit'
import type { JumpPhase, Lift } from './lift'

const LINEAR = 'var(--ease-linear)'

interface MovesDeps {
  petRef: RefObject<HTMLDivElement | null>
  xRef: RefObject<number>
  yRef: RefObject<number>
  groundRef: RefObject<number>
  perchRef: RefObject<Perch | null>
  targetRef: RefObject<number | null>
  liftRef: RefObject<Lift | null>
  liftTimerRef: RefObject<number>
  dustTimerRef: RefObject<number>
  jumpTimerRef: RefObject<number>
  jumpAnimRef: RefObject<Animation | null>
  fallOnPlaceRef: RefObject<boolean>
  startFallRef: RefObject<() => void>
  frameRef: RefObject<Box>
  reachRef: RefObject<Box | null>
  geomRef: RefObject<Geom>
  ledgesRef: RefObject<Ledge[]>
  climbRef: RefObject<boolean>
  movementRef: RefObject<PetMovement>
  reducedMotionRef: RefObject<boolean>
  heldRef: RefObject<boolean>
  needsInputRef: RefObject<number>
  stopJump: () => void
  needFrame: (reach: Box, go: () => void) => void
  setX: Dispatch<SetStateAction<number | null>>
  setY: Dispatch<SetStateAction<number>>
  setSitting: Dispatch<SetStateAction<boolean>>
  setFacingLeft: Dispatch<SetStateAction<boolean>>
  setJumpPhase: Dispatch<SetStateAction<JumpPhase | null>>
  setJumpDown: Dispatch<SetStateAction<boolean>>
  setLiftState: Dispatch<SetStateAction<Lift | null>>
  setDust: Dispatch<SetStateAction<{ x: number; y: number; at: number } | null>>
  lift: Lift | null
  jumpPhase: JumpPhase | null
  movement: PetMovement
  reducedMotion: boolean
  allLedges: Ledge[]
  petWidth: number
  petHeight: number
}

/**
 * Jumps, falls and throws: a fall is a short chain of timers (a phase per
 * step) that changes the pet's target and lets one CSS transition do the
 * moving; a jump and a throw are one Web Animation along an arc.
 */
export function useMoves({
  petRef, xRef, yRef, groundRef, perchRef, targetRef, liftRef, liftTimerRef, dustTimerRef, jumpTimerRef, jumpAnimRef,
  fallOnPlaceRef, startFallRef, frameRef, reachRef, geomRef, ledgesRef, climbRef, movementRef, reducedMotionRef,
  heldRef, needsInputRef, stopJump, needFrame, setX, setY, setSitting, setFacingLeft, setJumpPhase, setJumpDown,
  setLiftState, setDust, lift, jumpPhase, movement, reducedMotion, allLedges, petWidth, petHeight,
}: MovesDeps) {
  const setLift = useCallback((next: Lift | null) => {
    liftRef.current = next
    if (next === null) reachRef.current = null
    setLiftState(next)
  }, [])

  const place = useCallback((nextX: number, nextY: number) => {
    targetRef.current = null
    xRef.current = nextX
    yRef.current = nextY
    setX(nextX)
    setY(nextY)
  }, [])

  /** Where the pet is drawn now, mid-move, in area pixels; null when it cannot be measured. */
  const visualSpot = useCallback((): { x: number; y: number } | null => {
    const rect = petRef.current?.getBoundingClientRect()
    return rect && rect.width > 0 ? { x: rect.left + frameRef.current.x, y: rect.top + frameRef.current.y } : null
  }, [])

  /** Stop whatever is under way where it stands, without a fall. */
  const dropLift = useCallback(() => {
    window.clearTimeout(liftTimerRef.current)
    window.clearTimeout(dustTimerRef.current)
    fallOnPlaceRef.current = false
    // A jump under way ends where it is drawn (the drag or the fall takes over from there).
    stopJump()
    setJumpPhase(null)
    setLift(null)
    setDust(null)
  }, [setLift, stopJump])
  useEffect(
    () => () => {
      window.clearTimeout(liftTimerRef.current)
      window.clearTimeout(dustTimerRef.current)
    },
    [],
  )

  /**
   * Fall to the nearest surface below (a window edge it is over, or the
   * ground): gravity, a squash on landing and a puff of dust. With motion
   * reduced or told to stay put it is just there. It falls once the window
   * reaches down to where it lands.
   */
  const startFall = useCallback(() => {
    window.clearTimeout(liftTimerRef.current)
    // A jump still landing gives way to the fall.
    stopJump()
    setJumpPhase(null)
    const { petWidth: pw, petHeight: ph } = geomRef.current
    // Mid-move it falls from where it is drawn now.
    const spot = liftRef.current ? visualSpot() : null
    if (spot) {
      xRef.current = spot.x
      yRef.current = spot.y
    }
    const target = fallTarget({ x: xRef.current, y: yRef.current }, climbRef.current ? ledgesRef.current : [], groundRef.current, { width: pw, height: ph })
    const distance = target.y - yRef.current
    const done = () => {
      fallOnPlaceRef.current = false
      setLift(null)
      setSitting(true)
    }
    const fall = () => {
      perchRef.current = target.ledge ? { id: target.ledge.id, ledgeX: target.ledge.x } : null
      if (reducedMotionRef.current || movementRef.current === 'still' || distance < 1) {
        place(target.x, target.y)
        done()
        return
      }
      const capped = fallCapped(distance)
      const ms = fallMs(distance)
      setSitting(false)
      setLift({ phase: 'fall', ms, ease: capped ? 'var(--pet-fall-capped-ease)' : 'var(--pet-fall-ease)' })
      place(target.x, target.y)
      liftTimerRef.current = window.setTimeout(() => {
        setLift({ phase: 'land', ms: 0, ease: LINEAR })
        window.clearTimeout(dustTimerRef.current)
        setDust({ x: target.x + pw / 2, y: target.y + ph, at: Date.now() })
        dustTimerRef.current = window.setTimeout(() => setDust(null), DUST_MS)
        liftTimerRef.current = window.setTimeout(done, LAND_MS)
      }, ms)
    }
    needFrame({ x: target.x, y: Math.min(yRef.current, target.y), width: pw, height: Math.abs(distance) + ph }, fall)
  }, [needFrame, place, setLift, stopJump, visualSpot])
  startFallRef.current = startFall

  /**
   * Thrown: it flies along the path of the fling (gravity, a bounce off the
   * sides and the top of the screen) and lands where that path ends, a
   * window edge or the ground, with the fall's squash and a puff of dust.
   * One Web Animation draws the flight; the page stands at the landing spot
   * from the start. It can be caught mid-air like a fall or a jump. Returns
   * where it lands.
   */
  const startThrow = useCallback(
    (velocity: Velocity): { x: number; y: number } => {
      window.clearTimeout(liftTimerRef.current)
      stopJump()
      setJumpPhase(null)
      const { petWidth: pw, petHeight: ph, width: w, height: h } = geomRef.current
      const pet = { width: pw, height: ph }
      const path = throwPath({
        from: { x: xRef.current, y: yRef.current },
        velocity,
        area: { width: w, height: h },
        pet,
        ledges: climbRef.current ? ledgesRef.current : [],
        groundY: groundRef.current,
      })
      const { land } = path
      if (Math.abs(velocity.vx) > 1) setFacingLeft(velocity.vx < 0)
      const done = () => {
        fallOnPlaceRef.current = false
        setLift(null)
        setSitting(true)
      }
      const landed = () => {
        const el = petRef.current
        jumpAnimRef.current?.cancel()
        jumpAnimRef.current = null
        // Leave the pet at its place, not under an animation, so later moves work.
        if (el) el.style.transform = `translate(${xRef.current}px, ${yRef.current}px)`
        if (land.ledge) {
          // The window may have moved or gone while it was in the air.
          const onto = followLedge({ id: land.ledge.id, ledgeX: land.ledge.x }, land.x, ledgesRef.current, pet)
          if (!onto) {
            startFallRef.current()
            return
          }
          perchRef.current = onto.perch
          if (onto.x !== xRef.current || onto.y !== yRef.current) {
            place(onto.x, onto.y)
            if (el) el.style.transform = `translate(${onto.x}px, ${onto.y}px)`
          }
        }
        setLift({ phase: 'land', ms: 0, ease: LINEAR })
        window.clearTimeout(dustTimerRef.current)
        setDust({ x: xRef.current + pw / 2, y: yRef.current + ph, at: Date.now() })
        dustTimerRef.current = window.setTimeout(() => setDust(null), DUST_MS)
        liftTimerRef.current = window.setTimeout(done, LAND_MS)
      }
      const fly = () => {
        perchRef.current = null
        setSitting(false)
        setLift({ phase: 'fly', ms: 0, ease: LINEAR })
        place(land.x, land.y)
        const el = petRef.current
        if (el && typeof el.animate === 'function') {
          const frames = path.points.map((p) => ({ transform: `translate(${p.x}px, ${p.y}px)`, offset: p.t / path.ms }))
          const anim = el.animate(frames, { duration: path.ms, easing: 'linear', fill: 'forwards' })
          // Cancelling it later rejects its `finished` promise: nobody waits on that.
          anim.finished?.catch(() => {})
          jumpAnimRef.current = anim
        }
        liftTimerRef.current = window.setTimeout(landed, path.ms)
      }
      needFrame(path.reach, fly)
      return { x: land.x, y: land.y }
    },
    [needFrame, place, setLift, stopJump],
  )

  /**
   * Jump to `nextX`, with its top `nextY` (the edge of the window `perch`, or
   * the ground), like a cat: it looks toward where it is going, crouches,
   * leaps along an arc (the Web Animations API moves it, one animation, no
   * per-frame work in the page) and lands with the fall's squash and a puff
   * of dust. Up it clears the window by most of a pet's height; down it
   * hops up a little first. It stays "jumping" (held) through all of it.
   */
  const jumpTo = useCallback(
    (nextX: number, nextY: number, perch: Perch | null) => {
      const { petWidth: pw, petHeight: ph } = geomRef.current
      targetRef.current = null
      stopJump()
      const down = nextY > yRef.current
      if (Math.abs(nextX - xRef.current) > 1) setFacingLeft(nextX < xRef.current)
      setJumpDown(down)
      setJumpPhase('look')
      const next = (ms: number, then: () => void) => {
        window.clearTimeout(jumpTimerRef.current)
        jumpTimerRef.current = window.setTimeout(then, ms)
      }
      const finish = () => {
        setJumpPhase(null)
        setSitting(false)
        reachRef.current = null
      }
      const land = () => {
        const el = petRef.current
        // Leave the pet at its place, not under an animation, so later moves work.
        if (el) el.style.transform = `translate(${nextX}px, ${nextY}px)`
        jumpAnimRef.current?.cancel()
        jumpAnimRef.current = null
        if (perch) {
          // Up: the window may have moved or gone while it was in the air.
          const onto = followLedge(perch, nextX, ledgesRef.current, { width: pw, height: ph })
          if (!onto) {
            setJumpPhase(null)
            startFallRef.current()
            return
          }
          perchRef.current = onto.perch
          if (onto.x !== nextX || onto.y !== nextY) {
            place(onto.x, onto.y)
            if (el) el.style.transform = `translate(${onto.x}px, ${onto.y}px)`
          }
        }
        setJumpPhase('land')
        window.clearTimeout(dustTimerRef.current)
        setDust({ x: xRef.current + pw / 2, y: yRef.current + ph, at: Date.now() })
        dustTimerRef.current = window.setTimeout(() => setDust(null), DUST_MS)
        next(LAND_MS, finish)
      }
      const leap = () => {
        const from = { x: xRef.current, y: yRef.current }
        const to = { x: nextX, y: nextY }
        const ms = jumpMs(Math.hypot(to.x - from.x, to.y - from.y))
        perchRef.current = null
        // The page now stands at the end; the leap draws the way there.
        place(nextX, nextY)
        setJumpPhase('leap')
        const el = petRef.current
        if (el && typeof el.animate === 'function') {
          const frames = jumpPath(from, to, { height: ph }, JUMP_STEPS).map((p) => ({ transform: `translate(${p.x}px, ${p.y}px)` }))
          const anim = el.animate(frames, { duration: ms, easing: 'linear', fill: 'forwards' })
          // Cancelling it later rejects its `finished` promise: nobody waits on that.
          anim.finished?.catch(() => {})
          jumpAnimRef.current = anim
        }
        next(ms, land)
      }
      next(JUMP_LOOK_MS, () => {
        setJumpPhase('crouch')
        next(JUMP_CROUCH_MS, leap)
      })
    },
    [place, stopJump],
  )
  useEffect(() => stopJump, [stopJump])

  /** It may still start something: no bubble, menu or question came while it waited for room. */
  const mayStart = useCallback(
    () => liftsAllowed({ movement: movementRef.current, reducedMotion: reducedMotionRef.current, held: heldRef.current || needsInputRef.current > 0 }),
    [],
  )
  /** What it waited for no longer applies: walk on. */
  const abandon = useCallback(() => {
    reachRef.current = null
    setSitting(false)
  }, [])

  /** Cut a fall short (motion was turned down or it was told to stay put): it is just there. */
  const abortLift = useCallback(() => {
    if (liftRef.current) startFall()
  }, [startFall])

  const liftOff = movement === 'still' || reducedMotion
  useEffect(() => {
    // A fall is never cut short by a bubble: it is over in a moment.
    if (lift && liftOff) abortLift()
  }, [lift, liftOff, abortLift])

  // Its window moved, shrank or went away: ride along, or fall to the ground.
  useEffect(() => {
    const perch = perchRef.current
    // A jump settles on its window itself when it lands; this runs again then.
    if (!perch || (jumpPhase !== null && jumpPhase !== 'land')) return
    const next = followLedge(perch, xRef.current, allLedges, { width: petWidth, height: petHeight })
    if (!next) {
      startFall()
      return
    }
    perchRef.current = next.perch
    if (next.x === xRef.current && next.y === yRef.current) return
    targetRef.current = null
    xRef.current = next.x
    yRef.current = next.y
    if (petRef.current) petRef.current.style.transform = `translate(${next.x}px, ${next.y}px)`
    setX(next.x)
    setY(next.y)
  }, [allLedges, petWidth, petHeight, startFall, jumpPhase])

  /**
   * After a sit: maybe jump onto the nearest window or back down
   * (chooseLift weighs it); else walk on.
   * A move that needs more of the screen waits for the window to reach it.
   */
  const afterSit = useCallback(() => {
    if (liftRef.current) return
    const { petWidth: pw, petHeight: ph, width: w, height: h } = geomRef.current
    const choice = chooseLift(
      {
        movement: movementRef.current,
        climb: climbRef.current,
        reducedMotion: reducedMotionRef.current,
        held: heldRef.current || needsInputRef.current > 0,
        perched: perchRef.current !== null,
        x: xRef.current,
        y: yRef.current,
        ledges: ledgesRef.current,
        pet: { width: pw, height: ph },
        area: { width: w, height: h },
      },
      Math.random,
    )
    const hop = (toX: number, toY: number, perch: Perch | null) => {
      // The window must hold the whole arc, its highest point too.
      const reach = jumpReach({ x: xRef.current, y: yRef.current }, { x: toX, y: toY }, { width: pw, height: ph })
      needFrame(reach, () => {
        if (!mayStart()) {
          abandon()
          return
        }
        jumpTo(toX, toY, perch)
      })
    }
    if (choice.type === 'jump' && choice.ledge) {
      const { ledge } = choice
      hop(Math.min(Math.max(xRef.current, ledge.x), ledge.x + ledge.width - pw), ledge.y - ph, { id: ledge.id, ledgeX: ledge.x })
    } else if (choice.type === 'jump') {
      hop(xRef.current, groundRef.current, null)
    } else {
      setSitting(false)
    }
  }, [abandon, jumpTo, mayStart, needFrame])

  /** Where it may walk: the edge it stands on, or the whole width. */
  const walkRange = useCallback((): [number, number] => {
    const perch = perchRef.current
    const ledge = perch && ledgesRef.current.find((l) => l.id === perch.id)
    return ledge ? [ledge.x, ledge.x + ledge.width] : [0, geomRef.current.width]
  }, [])

  return { dropLift, visualSpot, startFall, startThrow, afterSit, walkRange }
}
