import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'

import { Bubble } from './Bubble'
import { Sprite } from './Sprite'
import {
  BUBBLE_FADE_MS,
  EMPTY_BUBBLES,
  badgeCount,
  badgeLabel,
  bubbleBelow,
  bubbleLeft,
  bubbleReducer,
  reportOnDismiss,
  visibleBubble,
} from './bubbles'
import { FIT_EVERY_MS, fitEveryMs, hitLead, type PetFrameView } from './frame'
import { useReducedMotion, useShellEvent } from './hooks'
import { liftPose } from './lift'
import {
  PANT_MS,
  POUNCE_AFTER_MS,
  WALK_SPEED,
  ZOOM_SPEED,
  clampX,
  clampY,
  dashTarget,
  dropFalls,
  isThrow,
  ledges,
  nextTarget,
  sitPause,
  startX,
  startY,
  throwVelocity,
  throwsAllowed,
  withinPounce,
  zoomDelay,
  zoomsWhenDone,
  type OtherWindow,
  type Perch,
  type PointerSample,
} from './motion'
import {
  CHARACTER_TRAITS,
  FOLD_MS,
  PET_HEIGHT,
  PET_WIDTH,
  SIZE_SCALE,
  petPose,
  reactionFor,
  type Box,
  type PetBubble,
  type PetCharacter,
  type PetMovement,
  type PetReaction,
  type PetView,
} from './state'
import { NO_ZOOM, petZoomMachine, zoomPhase, type PetZoom, type PetZoomEvent } from './pet-zoom-state'
import { LAPTOP_AT_REST, isCarried, laptopFoldOf, petLaptopStep } from './pet-laptop-state'
import {
  PET_SITTING,
  fallsWhenPlaced,
  inMidMove,
  isDragged,
  isSitting,
  jumpPhaseOf,
  jumpsDown,
  liftOf,
  motionHolds,
  petMotionMachine,
  type PetMotion,
  type PetMotionEvent,
} from './pet-motion-state'
import { useFrameFit } from './useFrameFit'
import { useMoves } from './useMoves'

const STATE_COMMAND = 'pet_state'
const OPEN_COMMAND = 'pet_open'
const DISMISS_COMMAND = 'pet_dismiss'
const DRAG_END_COMMAND = 'pet_drag_end'
const MENU_COMMAND = 'pet_menu'
const STATE_EVENT = 'pet-state'
const NOTIFICATION_EVENT = 'pet-notification'
const MENU_EVENT = 'pet-menu-action'
/** A session was read somewhere (an app window, the notch, here). */
const SESSION_READ_EVENT = 'pet-session-read'
/** A session's question was answered somewhere (here, the notch, a notification, the app). */
const QUESTION_ANSWERED_EVENT = 'pet-question-answered'
/** Where the pointer is while it is near the pet (CSS px), or null once it leaves. */
const POINTER_EVENT = 'pet-pointer'
/** Other apps' windows it can climb, front first (CSS px); empty when it may not. */
const WINDOWS_EVENT = 'pet-windows'
/** The window's frame changed: the work area and the window's box in it. */
const FRAME_EVENT = 'pet-frame'
/** A press that moves less than this is a click, not a drag. */
const DRAG_SLOP = 4
const REACTION_MS: Record<PetReaction, number> = { hop: 1700, droop: 2500 }
/** How long the pet's reply to a poke stays up. */
const POKE_SAY_MS = 2500
/** Pointer samples older than this are dropped during a drag (only the last THROW_SAMPLE_MS count). */
const SAMPLE_KEEP_MS = 200

type MenuAction = { action: 'dismiss'; id: string } | { action: 'clear' }

/** Dismissed bubbles: the shell reads their sessions and reports them seen. */
function reportDismissed(items: PetBubble[]): void {
  const notificationIds = reportOnDismiss(items)
  if (notificationIds.length > 0) void invoke(DISMISS_COMMAND, { notificationIds }).catch(() => {})
}
type PointerAt = { x: number; y: number } | null

export function Pet() {
  const [view, setView] = useState<PetView | null>(null)
  const [bubbles, dispatch] = useReducer(bubbleReducer, EMPTY_BUBBLES)
  // The menu's Clear arrives as an event: it reads what is up then.
  const bubblesRef = useRef(bubbles)
  bubblesRef.current = bubbles
  const [reaction, setReaction] = useState<PetReaction | null>(null)
  const [lastActivity, setLastActivity] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())
  // The pet lives in the work area (the shell says how big it is), drawn
  // through a window that is only a lane of it. Without that (older shell, or
  // before the window is placed) the window is the whole world.
  const [windowSize, setWindowSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }))
  const [x, setX] = useState<number | null>(null)
  const [y, setY] = useState(0)
  const [facingLeft, setFacingLeft] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  /**
   * What its body is doing (pet-motion-state), in a ref: the moves' timer
   * chains and the pointer read it as it is now. ``motion`` mirrors it for
   * drawing.
   */
  const petMotion = useRef<PetMotion>(PET_SITTING)
  const [motion, setMotionView] = useState<PetMotion>(PET_SITTING)
  const move = useCallback((event: PetMotionEvent) => {
    petMotion.current = petMotionMachine.transition(petMotion.current, event)
    setMotionView(petMotion.current)
  }, [])
  const sitting = isSitting(motion)
  const dragging = isDragged(motion)
  /** Where a jump is: looking, crouching, in the air or landing; null when it is not jumping. */
  const jumpPhase = jumpPhaseOf(motion)
  /** Whether the jump goes down (it leans forward, not up). */
  const jumpDown = jumpsDown(motion)
  const jumping = jumpPhase !== null
  const lift = liftOf(motion)
  /**
   * A bout of zoomies (pet-zoom-state), in a ref: the walk loop reads the
   * dashes left between frames. ``zoom`` mirrors it for drawing.
   */
  const petZoom = useRef<PetZoom>(NO_ZOOM)
  const [zoom, setZoomView] = useState<PetZoom>(NO_ZOOM)
  const moveZoom = useCallback((event: PetZoomEvent) => {
    petZoom.current = petZoomMachine.transition(petZoom.current, event)
    setZoomView(petZoom.current)
  }, [])
  /**
   * Where the pointer is while it is near the pet: a ref, not state. The
   * shell sends it up to 20 times a second, and the pet only acts on it to
   * pounce, so a reading renders nothing.
   */
  const pointerRef = useRef<PointerAt>(null)
  /** The shell only sends the pointer while it is near the pet. */
  const pointerNearRef = useRef(false)
  const [windows, setWindows] = useState<OtherWindow[]>([])
  const [dust, setDust] = useState<{ x: number; y: number; at: number } | null>(null)
  const [say, setSay] = useState<{ text: string; at: number } | null>(null)
  /** The laptop folded before a walk, carried, and opened after one (pet-laptop-state). */
  const [laptop, sendLaptop] = useReducer(petLaptopStep, LAPTOP_AT_REST)
  const reducedMotion = useReducedMotion()

  const petRef = useRef<HTMLDivElement>(null)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const badgeRef = useRef<HTMLButtonElement>(null)
  const xRef = useRef(0)
  /** The height it stands at on the ground (where it was placed or dropped). */
  const groundRef = useRef(0)
  /** The window it stands on, if any. */
  const perchRef = useRef<Perch | null>(null)
  /** The timer of the next phase of the jump under way. */
  const jumpTimerRef = useRef(0)
  /** The leap's animation while it runs (the Web Animations API moves the pet along the arc). */
  const jumpAnimRef = useRef<Animation | null>(null)
  /** Stop a jump's timers and its leap; the caller says where the pet is (or clears the phase). */
  const stopJump = useCallback(() => {
    window.clearTimeout(jumpTimerRef.current)
    jumpAnimRef.current?.cancel()
    jumpAnimRef.current = null
  }, [])
  /** The timer of the next step of the fall under way. */
  const liftTimerRef = useRef(0)
  const dustTimerRef = useRef(0)
  /** Where the page last told the shell the pet was dropped, to tell the shell's echo from a move. */
  const reportedRef = useRef<{ x: number; y: number; frame: string } | null>(null)
  const startFallRef = useRef<() => void>(() => {})
  const yRef = useRef(0)
  /** What the page keeps of the pet's size and its world (read by the frame and the moves). */
  const geomRef = useRef({ petWidth: 0, petHeight: 0, width: 0, height: 0 })
  const walkingRef = useRef(false)
  const { frameView, shifting, frameRef, reachRef, adoptFrame, reportFit, needFrame } = useFrameFit({
    petRef, bubbleRef, badgeRef, xRef, yRef, motionRef: petMotion, geomRef, walkingRef,
  })
  const targetRef = useRef<number | null>(null)
  /**
   * A press on the pet: where it started (area px, and on the screen), where
   * the pet was, and the pointer's way since (for a throw). Past the drag
   * slop the motion is ``drag``; until then the press is a poke.
   */
  const dragRef = useRef<{ startX: number; startY: number; screen: { x: number; y: number }; petX: number; petY: number; samples: PointerSample[] } | null>(null)
  const movementRef = useRef<PetMovement>('calm')

  const width = frameView?.area.width ?? windowSize.width
  const height = frameView?.area.height ?? windowSize.height
  const frame: Box = frameView?.frame ?? { x: 0, y: 0, width, height }

  const settings = view?.settings
  movementRef.current = settings?.movement ?? 'calm'
  // An unknown name (a newer shell) draws the cat.
  const character: PetCharacter = settings && settings.character in CHARACTER_TRAITS ? settings.character : 'cat'
  const traits = CHARACTER_TRAITS[character]
  const status = view?.status ?? { running: 0, needsInput: 0 }
  const busy = status.running > 0
  const scale = settings ? SIZE_SCALE[settings.size] : 1
  const petWidth = PET_WIDTH * scale
  const petHeight = PET_HEIGHT * scale
  const visible = visibleBubble(bubbles)
  const badge = badgeCount(bubbles)
  const badgeText = badgeLabel(bubbles)
  const active = Boolean(settings?.enabled && view?.shown)

  // ── Shell data ──────────────────────────────────────────────────────────
  const applyView = useCallback((next: PetView) => {
    if (next.area && next.frame) adoptFrame({ area: next.area, frame: next.frame })
    setView(next)
    // Question bubbles on: a waiting session the pet has no bubble for gets one.
    const addMissing = next.settings.enabled && next.settings.bubbles && next.settings.bubbleKinds.inputNeeded
    dispatch({ type: 'status', status: next.status, addMissing })
    if (next.status.running > 0 || next.status.needsInput > 0) setLastActivity(Date.now())
    if (!next.settings.enabled) dispatch({ type: 'clear' })
  }, [adoptFrame])

  useEffect(() => {
    void invoke<PetView>(STATE_COMMAND).then(applyView).catch(() => {})
  }, [applyView])
  useShellEvent<PetView>(STATE_EVENT, applyView)
  // The shell sends notifications here only once the page listens for them
  // (one sent before is lost); until then they go to the OS banner.
  const announceListening = useCallback(() => {
    void invoke<PetView>(STATE_COMMAND, { listening: true }).then(applyView).catch(() => {})
  }, [applyView])
  useShellEvent<PetBubble>(
    NOTIFICATION_EVENT,
    useCallback((bubble: PetBubble) => {
      dispatch({ type: 'notify', bubble })
      setLastActivity(Date.now())
      setReaction(reactionFor(bubble.tone))
      if (bubble.tone === 'done' && zoomsWhenDone(movementRef.current)) moveZoom({ type: 'due' })
    }, [moveZoom]),
    announceListening,
  )
  // Items of the right-click menu that change the bubbles.
  useShellEvent<MenuAction>(
    MENU_EVENT,
    useCallback((payload: MenuAction) => {
      if (payload.action === 'dismiss') dispatch({ type: 'dismiss', id: payload.id })
      else {
        const { current, unread } = bubblesRef.current
        reportDismissed(current ? [current, ...unread] : unread)
        dispatch({ type: 'clearUnread' })
      }
    }, []),
  )
  useShellEvent<{ sessionKey: string }>(
    SESSION_READ_EVENT,
    useCallback((payload: { sessionKey: string }) => {
      if (typeof payload?.sessionKey === 'string') dispatch({ type: 'readSession', key: payload.sessionKey })
    }, []),
  )
  useShellEvent<{ sessionKey: string }>(
    QUESTION_ANSWERED_EVENT,
    useCallback((payload: { sessionKey: string }) => {
      if (typeof payload?.sessionKey === 'string') dispatch({ type: 'answered', key: payload.sessionKey })
    }, []),
  )
  const pounceTimerRef = useRef(0)
  /** Whether a resting pointer may make it pounce now (set each render). */
  const pounceOkRef = useRef(false)
  // When the pointer rests close beside it, it pounces (not when told to
  // stay put). It does not turn to follow the pointer. Each reading starts
  // the wait over: only a pointer at rest counts.
  const onPointer = useCallback((next: PointerAt) => {
    pointerRef.current = next
    pointerNearRef.current = next !== null
    window.clearTimeout(pounceTimerRef.current)
    if (!next || !pounceOkRef.current) return
    const { petWidth: w, petHeight: h } = geomRef.current
    if (!withinPounce({ x: xRef.current, y: yRef.current, width: w, height: h }, next)) return
    pounceTimerRef.current = window.setTimeout(() => setReaction('hop'), POUNCE_AFTER_MS)
  }, [])
  useShellEvent<PointerAt>(POINTER_EVENT, onPointer)
  useShellEvent<OtherWindow[]>(WINDOWS_EVENT, setWindows)
  useShellEvent<PetFrameView>(
    FRAME_EVENT,
    useCallback(
      (next: PetFrameView) => {
        if (next?.area && next.frame) adoptFrame(next)
      },
      [adoptFrame],
    ),
  )

  useEffect(() => {
    const onResize = () => {
      setWindowSize({ width: window.innerWidth, height: window.innerHeight })
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // The clock only matters for falling asleep.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!reaction) return
    const timer = window.setTimeout(() => setReaction(null), REACTION_MS[reaction])
    return () => window.clearTimeout(timer)
  }, [reaction])

  useEffect(() => {
    if (!say) return
    const timer = window.setTimeout(() => setSay(null), POKE_SAY_MS)
    return () => window.clearTimeout(timer)
  }, [say])

  // A finished or failed turn fades behind the badge.
  const fadingId = visible?.type === 'bubble' && visible.fades ? visible.bubble.id : null
  useEffect(() => {
    if (!fadingId) return
    const timer = window.setTimeout(() => dispatch({ type: 'fade', id: fadingId }), BUBBLE_FADE_MS)
    return () => window.clearTimeout(timer)
  }, [fadingId])

  // ── Position ────────────────────────────────────────────────────────────
  // The window covers the display's work area. The pet is placed once its
  // size and the saved spot are known, and again when the shell moves it
  // (dropped on another display). It walks left and right at that height.
  const savedFraction = settings?.position?.x
  const savedHeight = settings?.position?.y
  const savedDisplay = settings?.position?.display
  const ready = settings !== undefined
  useEffect(() => {
    if (!ready || width <= 0 || height <= 0) return
    const saved = savedFraction === undefined ? null : { display: savedDisplay ?? '', x: savedFraction, y: savedHeight }
    // The shell echoes the spot the page just reported (a drop that falls
    // reports where it will land): the pet is there already, or on its way.
    const echo = reportedRef.current
    const frame = `${width}|${height}|${petWidth}|${petHeight}`
    if (echo && echo.frame === frame && saved && Math.abs(saved.x - echo.x / width) < 0.002 && Math.abs((saved.y ?? 1) - echo.y / height) < 0.002) return
    const start = startX(saved, width, petWidth)
    window.clearTimeout(liftTimerRef.current)
    stopJump()
    move({ type: 'placed' })
    xRef.current = start
    yRef.current = startY(saved, height, petHeight)
    groundRef.current = yRef.current
    perchRef.current = null
    targetRef.current = null
    setX(start)
    setY(yRef.current)
    // Dropped onto another display, in mid-air: it falls there too.
    if (fallsWhenPlaced(petMotion.current)) {
      groundRef.current = Math.max(0, height - petHeight)
      liftTimerRef.current = window.setTimeout(() => startFallRef.current(), 60)
    }
  }, [ready, savedFraction, savedHeight, savedDisplay, width, height, petWidth, petHeight, stopJump, move])

  const held = motionHolds(motion) || menuOpen || visible !== null
  const pose = petPose({
    status,
    reaction,
    sitting,
    held,
    zoom: zoomPhase(zoom),
    lift: liftPose(lift),
    idleMs: now - lastActivity,
    reducedMotion,
    movement: settings?.movement ?? 'calm',
  })
  const zooming = pose === 'zoom'
  const walking = active && (pose === 'walk' || zooming)
  /** An agent runs and it is on the move: the laptop rides folded on its back. */
  const carrying = busy && (pose === 'walk' || jumping)
  // Back from a walk with the laptop: set it down and open it. The move
  // happens in this render, so the opening starts on the frame the walk ends.
  if (carrying !== isCarried(laptop)) sendLaptop(carrying ? { type: 'carry' } : { type: 'putDown', unfold: pose === 'work' && !reducedMotion })
  const heldRef = useRef(held)
  // Asleep, it does not leap onto windows either.
  heldRef.current = held || pose === 'sleep'
  const busyRef = useRef(busy)
  busyRef.current = busy
  const reducedMotionRef = useRef(reducedMotion)
  reducedMotionRef.current = reducedMotion

  // ── Zoomies ─────────────────────────────────────────────────────────────
  const startZoom = useCallback(() => {
    moveZoom({ type: 'start' })
    targetRef.current = null
    move({ type: 'wander' })
  }, [moveZoom, move])

  // Now and then on its own (chaotic only, and not while an agent runs).
  const zoomKind = zoom.kind
  useEffect(() => {
    if (!settings || zoomKind !== 'none' || reducedMotion) return
    const delay = zoomDelay(settings.movement, Math.random(), busy)
    if (delay === null) return
    const timer = window.setTimeout(startZoom, delay)
    return () => window.clearTimeout(timer)
  }, [settings, zoomKind, reducedMotion, startZoom, busy])

  // A turn starting ends a bout: it goes back to work.
  useEffect(() => {
    if (busy) moveZoom({ type: 'work' })
  }, [busy, moveZoom])

  // After a finished turn, once its bubble and hop are over.
  const zoomDue = zoom.due
  useEffect(() => {
    if (!zoomDue || !active || zoomKind !== 'none' || held || reaction || busy) return
    if (reducedMotion || !zoomsWhenDone(settings?.movement ?? 'calm')) {
      moveZoom({ type: 'forget' })
      return
    }
    startZoom()
  }, [zoomDue, active, zoomKind, held, reaction, busy, reducedMotion, settings?.movement, startZoom, moveZoom])

  useEffect(() => {
    if (zoomKind !== 'pant') return
    const timer = window.setTimeout(() => {
      moveZoom({ type: 'rest' })
      move({ type: 'settle' })
    }, PANT_MS)
    return () => window.clearTimeout(timer)
  }, [zoomKind, moveZoom, move])

  // ── The window's frame (useFrameFit reads these) ────────────────────────
  geomRef.current = { petWidth, petHeight, width, height }
  walkingRef.current = walking

  // ── Climbing on windows ─────────────────────────────────────────────────
  const allLedges = useMemo(() => ledges(windows, { width, height }, { width: petWidth, height: petHeight }), [windows, width, height, petWidth, petHeight])
  const ledgesRef = useRef(allLedges)
  ledgesRef.current = allLedges
  const movement = settings?.movement ?? 'calm'

  // ── Jumps and falls ─────────────────────────────────────────────────────
  // A fall is a short chain of timers (a phase per step) that changes the
  // pet's target and lets one CSS transition do the moving.
  const climbRef = useRef(false)
  climbRef.current = Boolean(settings?.climb)
  const needsInputRef = useRef(0)
  needsInputRef.current = status.needsInput

  const { grab, visualSpot, startFall, startThrow, afterSit, walkRange } = useMoves({
    petRef, xRef, yRef, groundRef, perchRef, targetRef, motionRef: petMotion, liftTimerRef, dustTimerRef, jumpTimerRef, jumpAnimRef,
    startFallRef, frameRef, reachRef, geomRef, ledgesRef, climbRef, movementRef, reducedMotionRef,
    heldRef, needsInputRef, stopJump, needFrame, move, setX, setY, setFacingLeft,
    setDust, lift, jumpPhase, movement, reducedMotion, allLedges, petWidth, petHeight,
  })

  // ── The pointer ─────────────────────────────────────────────────────────
  // Free to pounce again (it stopped, was let go): a pointer already resting
  // beside it counts from now; held or moving, nothing waits.
  const pounceOk = !walking && !dragging && movement !== 'still' && !reducedMotion
  pounceOkRef.current = pounceOk
  useEffect(() => {
    if (pounceOk) onPointer(pointerRef.current)
    else window.clearTimeout(pounceTimerRef.current)
  }, [pounceOk, onPointer, petWidth, petHeight])
  useEffect(() => () => window.clearTimeout(pounceTimerRef.current), [])

  // ── Hit areas ───────────────────────────────────────────────────────────
  useLayoutEffect(() => {
    if (active && x !== null) reportFit(dragging)
  })

  // While it jumps or falls the hit areas follow it (the page does
  // not re-render as the transition or the leap moves it).
  const lifting = lift !== null || jumping
  useEffect(() => {
    if (!lifting) return
    const timer = window.setInterval(() => reportFit(false), FIT_EVERY_MS)
    return () => window.clearInterval(timer)
  }, [lifting, reportFit])

  // ── Walking ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!walking || !settings) return
    const speed = zooming ? ZOOM_SPEED : WALK_SPEED[settings.movement] * traits.pace
    let frame = 0
    let last = performance.now()
    let lastFit = 0
    const step = (t: number) => {
      const dt = Math.min(0.05, (t - last) / 1000)
      last = t
      if (targetRef.current === null) {
        const [lo, hi] = walkRange()
        const pick = zooming ? dashTarget : nextTarget
        targetRef.current = lo + pick(xRef.current - lo, hi - lo, petWidth, Math.random())
        setFacingLeft(targetRef.current < xRef.current)
      }
      const target = targetRef.current
      const delta = target - xRef.current
      const stride = Math.sign(delta) * Math.min(Math.abs(delta), speed * dt)
      const [lo, hi] = walkRange()
      xRef.current = lo + clampX(xRef.current + stride - lo, hi - lo, petWidth)
      if (petRef.current) petRef.current.style.transform = `translate(${xRef.current}px, ${yRef.current}px)`
      if (t - lastFit > fitEveryMs(pointerNearRef.current)) {
        lastFit = t
        // Its hit area reaches ahead of it: the shell acts on a slightly old one.
        reportFit(false, Math.sign(stride) * hitLead(speed, pointerNearRef.current))
      }
      if (Math.abs(target - xRef.current) < 0.5) {
        targetRef.current = null
        if (zooming) {
          // Turn and dash again until the bout is over, then pant.
          moveZoom({ type: 'dash' })
          if (petZoom.current.kind === 'run') {
            frame = requestAnimationFrame(step)
            return
          }
          setX(xRef.current)
          return
        }
        setX(xRef.current)
        move({ type: 'settle' })
        return
      }
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => {
      cancelAnimationFrame(frame)
      setX(xRef.current)
    }
  }, [walking, zooming, settings, traits, petWidth, reportFit, walkRange, moveZoom, move])

  // Sit a while between walks. While an agent runs it works longer, and
  // folds its laptop away before it sets off.
  useEffect(() => {
    if (!sitting || !settings) return
    const [min, max] = sitPause(settings.movement, busy)
    if (!Number.isFinite(min)) return
    let foldTimer = 0
    const timer = window.setTimeout(() => {
      if (!busyRef.current || heldRef.current || reducedMotionRef.current) {
        afterSit()
        return
      }
      sendLaptop({ type: 'fold' })
      foldTimer = window.setTimeout(() => {
        sendLaptop({ type: 'folded' })
        afterSit()
      }, FOLD_MS)
    }, min + Math.random() * (max - min))
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(foldTimer)
      sendLaptop({ type: 'stopFold' })
    }
  }, [sitting, settings, afterSit, busy])

  const laptopKind = laptop.kind
  useEffect(() => {
    if (laptopKind !== 'unfolding') return
    const timer = window.setTimeout(() => sendLaptop({ type: 'unfolded' }), FOLD_MS)
    return () => window.clearTimeout(timer)
  }, [laptopKind])

  // ── Drag and click ──────────────────────────────────────────────────────
  /**
   * Where a press or move is in area pixels. From the screen when the event
   * has screen coordinates: the window may grow under a drag before the
   * page hears of its new origin, and a move read against the old one made
   * the pet jump. Synthetic events (tests) fall back to the window offset.
   */
  const areaPoint = (event: PointerEvent<HTMLDivElement>, drag: { screen: { x: number; y: number }; startX: number; startY: number } | null) => {
    if (drag && (event.screenX || event.screenY) && (drag.screen.x || drag.screen.y)) {
      return { x: drag.startX + event.screenX - drag.screen.x, y: drag.startY + event.screenY - drag.screen.y }
    }
    return { x: event.clientX + frameRef.current.x, y: event.clientY + frameRef.current.y }
  }
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    // Grabbed mid-move, it is held where it is drawn.
    const spot = inMidMove(petMotion.current) ? visualSpot() : null
    // In area pixels: the window's frame may change under a drag.
    const start = areaPoint(event, null)
    dragRef.current = {
      startX: start.x,
      startY: start.y,
      screen: { x: event.screenX, y: event.screenY },
      petX: spot?.x ?? xRef.current,
      petY: spot?.y ?? yRef.current,
      samples: [{ ...start, t: performance.now() }],
    }
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    const at = { ...areaPoint(event, drag), t: performance.now() }
    drag.samples.push(at)
    if (drag.samples[0].t < at.t - SAMPLE_KEEP_MS) drag.samples = drag.samples.filter((s) => s.t >= at.t - SAMPLE_KEEP_MS)
    const dx = at.x - drag.startX
    const dy = at.y - drag.startY
    const grabbed = isDragged(petMotion.current)
    if (!grabbed && Math.hypot(dx, dy) < DRAG_SLOP) return
    if (!grabbed) {
      perchRef.current = null
      grab()
      reportFit(true)
    }
    targetRef.current = null
    xRef.current = clampX(drag.petX + dx, width, petWidth)
    yRef.current = clampY(drag.petY + dy, height, petHeight)
    if (dx !== 0) setFacingLeft(dx < 0)
    setX(xRef.current)
    setY(yRef.current)
  }
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    dragRef.current = null
    if (!drag) return
    if (isDragged(petMotion.current)) {
      // Let go mid-fling, it is thrown: it flies on with the pointer's speed
      // and lands where that takes it (on the ground, whatever climbing says,
      // or on a window edge it comes down onto when it may climb).
      const velocity = event.type === 'pointercancel' ? { vx: 0, vy: 0 } : throwVelocity(drag.samples, performance.now())
      if (isThrow(velocity) && throwsAllowed({ movement: movementRef.current, reducedMotion: reducedMotionRef.current })) {
        groundRef.current = Math.max(0, height - petHeight)
        const feet = groundRef.current + petHeight
        move({ type: 'drop', falls: true })
        const land = startThrow(velocity)
        reportedRef.current = { x: land.x, y: feet, frame: `${width}|${height}|${petWidth}|${petHeight}` }
        void invoke(DRAG_END_COMMAND, { x: land.x, y: feet }).catch(() => {})
        return
      }
      // Dropped in mid-air it falls to the nearest surface below (a window
      // edge or the ground), unless it may not climb: then the height it was
      // dropped at is where it stands from now on. What is saved is the
      // height it stands at once down: the ground, not a window's edge.
      const falls = dropFalls({ movement: movementRef.current, climb: climbRef.current, reducedMotion: reducedMotionRef.current })
      // In mid-air it waits for room and falls; else it stands where it was let go, and sits.
      move({ type: 'drop', falls })
      groundRef.current = falls ? Math.max(0, height - petHeight) : yRef.current
      const feet = groundRef.current + petHeight
      reportedRef.current = { x: xRef.current, y: feet, frame: `${width}|${height}|${petWidth}|${petHeight}` }
      void invoke(DRAG_END_COMMAND, { x: xRef.current, y: feet }).catch(() => {})
      if (falls) startFall()
      return
    }
    // A click on the body is only a poke: the pet answers where it is and
    // opens nothing. The badge opens the unread list; a right-click, the menu.
    setSay({ text: traits.voice, at: Date.now() })
    setReaction('hop')
    // A poke wakes it for good, not only for the hop.
    setLastActivity(Date.now())
  }

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault()
    const unread = bubbles.unread.map(({ id, title }) => ({ id, title }))
    // What waits on you is listed first.
    const questions = bubbles.questions.map(({ id, title }) => ({ id, title }))
    // It stands where it was clicked until the menu closes (the command
    // returns then), and sits a while after.
    setMenuOpen(true)
    void invoke(MENU_COMMAND, { x: event.clientX, y: event.clientY, unread, questions })
      .catch(() => {})
      .finally(() => {
        setMenuOpen(false)
        move({ type: 'settle' })
      })
  }

  const open = (bubble: PetBubble) => {
    if (bubble.sessionId) void invoke(OPEN_COMMAND, { notificationId: bubble.id }).catch(() => {})
    // A question stays (folded behind the badge) until it is answered.
    dispatch({ type: 'dismiss', id: bubble.id })
  }

  const dismiss = (bubble: PetBubble) => {
    reportDismissed([bubble])
    dispatch({ type: 'dismiss', id: bubble.id })
  }

  if (!active || !settings || x === null) return null

  const left = walking ? xRef.current : x
  const bubbleX = bubbleLeft(left, width)
  const top = y
  const below = bubbleBelow(top)
  const tailX = `${Math.max(16, left - bubbleX + petWidth / 2 - 6)}px`
  // Above the pet, or below it when it stands too near the top.
  const bubbleStyle = below
    ? { left: bubbleX, top: top + petHeight + 16, ['--tail-x' as string]: tailX }
    : { left: bubbleX, bottom: height - top + 16, ['--tail-x' as string]: tailX }
  const showLaptop = carrying || pose === 'work' || pose === 'alert'
  const laptopFold = !carrying && pose === 'work' ? laptopFoldOf(laptop) : null
  const laptopClass = carrying ? ' pet-laptop--carried' : laptopFold ? ` pet-laptop--${laptopFold}` : ''
  const petLabel = status.needsInput > 0 ? 'Desktop pet: an agent needs you' : 'Desktop pet'

  return (
    // The browser's own menu (Reload, Inspect) never shows over the pet.
    <div
      className={`pet-strip${shifting ? ' pet-strip--shifting' : ''}`}
      style={{ left: -frame.x, top: -frame.y, width, height }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {/* What the pet is doing, for screen readers: apart from the buttons. */}
      <div className="pet-sr" role="status" aria-live="polite">{status.needsInput > 0 ? petLabel : ''}</div>
      <Bubble visible={visible} bubbleRef={bubbleRef} style={bubbleStyle} below={below} dispatch={dispatch} onOpen={open} onDismiss={dismiss} />
      <div
        ref={petRef}
        className={`pet pet--${pose} pet--${character}${facingLeft && !traits.sideways ? ' pet--left' : ''}${dragging ? ' pet--dragging' : ''}${jumpPhase && jumpPhase !== 'land' ? ` pet--jump-${jumpPhase}` : ''}${jumpPhase === 'look' && jumpDown ? ' pet--jump-down' : ''}${lift ? ' pet--moving' : ''}${lift?.phase === 'land' || jumpPhase === 'land' ? ' pet--land' : ''}${laptopFold ? ` pet--${laptopFold}` : ''}`}
        style={{
          width: petWidth,
          height: petHeight,
          transform: `translate(${left}px, ${top}px)`,
          ...(lift ? { ['--pet-move-ms' as string]: `${lift.ms}ms`, ['--pet-move-ease' as string]: lift.ease } : {}),
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onContextMenu={onContextMenu}
      >
        {badge > 0 && (
          <button
            ref={badgeRef}
            type="button"
            className="pet-badge"
            data-needs-you={bubbles.questions.length > 0 ? '' : undefined}
            aria-label={badgeText}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => dispatch({ type: 'toggleList' })}
          >
            {badge}
          </button>
        )}
        {say && (
          <span key={say.at} className="pet-say" aria-live="polite">
            {say.text}
          </span>
        )}
        {pose === 'alert' && <span className="pet-mark pet-mark--alert">!</span>}
        {pose === 'pant' && <span className="pet-mark pet-mark--pant">~</span>}
        {pose === 'sleep' && <span className="pet-zzz">z z</span>}
        <div className="pet-body" role="img" aria-label={petLabel}>
          <Sprite character={character} pose={pose} colour={settings.colour} />
        </div>
        {showLaptop && (
          <span className={`pet-laptop${laptopClass}`} aria-hidden="true">
            <i />
            <b />
            <span className="pet-laptop-puff" />
            <span className="pet-laptop-spark">✦</span>
          </span>
        )}
      </div>
      {dust && (
        <span key={dust.at} className="pet-dust" style={{ left: dust.x, top: dust.y }} aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      )}
    </div>
  )
}
