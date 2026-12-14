/**
 * The thumb of a segmented track: the raised pill the chosen option sits on,
 * shared by ``SegmentedControl``, ``TabsList`` and any other pick-one track
 * (DESIGN.md → Segmented Controls & Connected Tabs).
 *
 * Two full-size layers inside the track, an edge and a body, are cut to the
 * chosen segment's box by one ``clip-path: inset(… round r)`` each (the edge
 * 1px larger), under one ``drop-shadow``. The track's padding (3px, 2px on
 * ``sm``) is the room the edge and shadow show in; the segment's own corner
 * is the track's minus that padding, so the curves stay concentric. Only
 * ``clip-path`` and ``opacity`` move: no width, no left, and a corner never
 * stretches the way a scaled box's would.
 *
 * Motion (design/motion.md → the elastic thumb):
 * - A pick travels elastically: the leading edge gets most of the way before
 *   the trailing one leaves, then both settle on ``ease-spring-snappy``
 *   (``base``). A new pick mid-flight starts from where the thumb is drawn.
 * - While dragged it follows the segment under the pointer at ``fast``.
 * - Held by a gesture outside the track (``holdThumb`` in ``expanding-tabs``,
 *   a swipe between its panels) it is drawn where the gesture puts it; the
 *   pick that follows glides on from there at ``fast``.
 * - A resize (Text size, a reflow) moves it at once.
 * - Reduced motion: it jumps.
 *
 * Press and drag (pass ``onPick``): a press on the chosen segment pulls the
 * thumb 1px in; moving with the pointer held carries it to the enabled
 * segment under the pointer (a haptic tick on each), and letting go there
 * picks it. More than ``cancelZone`` px above or below the track the drag is
 * cancelled: the thumb fades and goes back to where it started, and letting
 * go there changes nothing. Coming back resumes the drag. A press on another
 * segment is left to its own click.
 */
import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { selectionHapticFeedback } from '@/lib/haptics'
import { DURATIONS_S, EASINGS, cssEasing, prefersReducedMotion } from '@/lib/motion'
import { cn } from '@/lib/utils'

/** How far (px) above or below the track a drag is cancelled. */
export const THUMB_CANCEL_ZONE_PX = 24

/** A segment's box in the track's scrolled coordinates, with its corner radius. */
export interface ThumbBox { x: number; y: number; w: number; h: number; r: number }

/** The layer the thumb is cut from: the track's whole scrolled area. */
interface ThumbLayer { w: number; h: number }

/** Pointer handlers a track takes to let its thumb be dragged. */
export interface SegmentDragHandlers {
  onPointerDown: (event: PointerEvent<HTMLElement>) => void
  onPointerMove: (event: PointerEvent<HTMLElement>) => void
  onPointerUp: (event: PointerEvent<HTMLElement>) => void
  onPointerCancel: (event: PointerEvent<HTMLElement>) => void
  onLostPointerCapture: () => void
  onClick: () => void
}

/** A segment's thumb box: its own rectangle in the track and its corner. */
export function boxOf(segment: HTMLElement): ThumbBox {
  const radius = parseFloat(getComputedStyle(segment).borderTopLeftRadius) || 0
  return { x: segment.offsetLeft, y: segment.offsetTop, w: segment.offsetWidth, h: segment.offsetHeight, r: radius }
}

function sameBox(a: ThumbBox | null, b: ThumbBox | null): boolean {
  return a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && a.r === b.r)
}

/** The clip that cuts ``box`` out of the layer, grown by ``grow`` px on every side. */
export function thumbClip(box: ThumbBox, layer: ThumbLayer, grow = 0): string {
  const top = box.y - grow
  const left = box.x - grow
  const right = layer.w - (box.x + box.w) - grow
  const bottom = layer.h - (box.y + box.h) - grow
  return `inset(${top}px ${right}px ${bottom}px ${left}px round ${Math.max(0, box.r + grow)}px)`
}

/** Part of the way from ``from`` to ``to``: the leading edge 80%, the trailing one 25% (on each axis it moves along). */
export function elasticMidBox(from: ThumbBox, to: ThumbBox): ThumbBox {
  const LEAD = 0.8
  const TRAIL = 0.25
  const span = (start0: number, end0: number, start1: number, end1: number): [number, number] => {
    const forward = start1 + end1 > start0 + end0
    const start = start0 + (start1 - start0) * (forward ? TRAIL : LEAD)
    const end = end0 + (end1 - end0) * (forward ? LEAD : TRAIL)
    return [start, end]
  }
  const [x0, x1] = span(from.x, from.x + from.w, to.x, to.x + to.w)
  const [y0, y1] = span(from.y, from.y + from.h, to.y, to.y + to.h)
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, r: to.r }
}

/** Runs a clip animation; a later one cancels it, which is not an error. */
function play(el: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions): void {
  el.animate(frames, timing).finished?.catch(() => {})
}

/** What moved the thumb last: it decides how the next change animates. */
type ThumbMotion = 'none' | 'pick' | 'drag'

/**
 * The thumb for a pick-one track: put ``trackRef`` on the track (positioned,
 * padded), ``thumb`` first inside it, and ``itemClass`` on every segment.
 * ``chosen`` selects the chosen segment (a checked radio, a selected tab).
 * Until the segments have widths the thumb is not drawn and the chosen
 * segment keeps its own thumb look (``segmentedItemClass``), so the first
 * frame never slides in from 0.
 *
 * Pass ``onPick`` to make the thumb draggable: spread ``trackProps`` on the
 * track and mark each segment ``data-segment-value``.
 */
export function useSegmentThumb(
  value: string | undefined,
  chosen = '[role="radio"][aria-checked="true"]',
  onPick?: (value: string) => void,
  { cancelZone = THUMB_CANCEL_ZONE_PX }: { cancelZone?: number } = {},
): {
  trackRef: RefObject<HTMLDivElement | null>
  thumb: ReactNode
  itemClass: string
  trackProps: Partial<SegmentDragHandlers>
} {
  const trackRef = useRef<HTMLDivElement>(null)
  const edgeRef = useRef<HTMLSpanElement>(null)
  const bodyRef = useRef<HTMLSpanElement>(null)
  const [box, setBox] = useState<ThumbBox | null>(null)
  const [layer, setLayer] = useState<ThumbLayer>({ w: 0, h: 0 })
  // While dragging: the box under the pointer, whether the thumb is held, and
  // whether the pointer is in the cancel zone.
  const [dragBox, setDragBox] = useState<ThumbBox | null>(null)
  const [pressed, setPressed] = useState(false)
  const [cancelled, setCancelled] = useState(false)
  const drag = useRef<{ over: string | null } | null>(null)
  const motion = useRef<ThumbMotion>('none')
  const lastValue = useRef(value)
  const remeasure = useRef(false)
  const onPickRef = useRef(onPick)
  useLayoutEffect(() => {
    onPickRef.current = onPick
  })

  const measure = useCallback(() => {
    const track = trackRef.current
    if (!track) return
    const segment = track.querySelector<HTMLElement>(chosen)
    const next = segment && segment.offsetWidth > 0 ? boxOf(segment) : null
    setBox((current) => (sameBox(current, next) ? current : next))
    const w = track.scrollWidth
    const h = track.scrollHeight
    setLayer((current) => (current.w === w && current.h === h ? current : { w, h }))
  }, [chosen])

  useLayoutEffect(() => {
    // A new value travels elastically; the first measure and a resize jump.
    if (lastValue.current !== value) motion.current = 'pick'
    lastValue.current = value
    measure()
    const track = trackRef.current
    if (!track || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      motion.current = 'none'
      measure()
    })
    observer.observe(track)
    return () => observer.disconnect()
  }, [value, measure])

  // After a drag picks, the thumb stays where it was let go; once the parent
  // has answered (a new value, or a refusal), it goes to the chosen segment.
  useLayoutEffect(() => {
    if (!remeasure.current) return
    remeasure.current = false
    motion.current = 'pick'
    measure()
  })

  const shown = cancelled ? box : dragBox ?? box
  const press = pressed ? 1 : 0
  const edgeClip = shown ? thumbClip(shown, layer, 1 - press) : null
  const bodyClip = shown ? thumbClip(shown, layer, -press) : null

  // Each change of the drawn clip animates from where the thumb is drawn now.
  const drawn = useRef<{ from: ThumbBox; edge: string; body: string } | null>(null)
  useLayoutEffect(() => {
    const edge = edgeRef.current
    const body = bodyRef.current
    // A thumb a gesture held (``data-thumb-held``) glides on from where it was
    // held, as after a drag, rather than travelling elastically from its
    // old segment.
    const track = trackRef.current
    const held = track?.dataset.thumbHeld === 'true'
    if (held) delete track.dataset.thumbHeld
    const kind = held && motion.current === 'pick' ? 'drag' : motion.current
    motion.current = 'none'
    const previous = drawn.current
    if (!edge || !body || !shown || !edgeClip || !bodyClip) {
      drawn.current = null
      return
    }
    drawn.current = { from: shown, edge: edgeClip, body: bodyClip }
    if (!previous || (previous.edge === edgeClip && previous.body === bodyClip)) return
    if (kind === 'none' || prefersReducedMotion() || typeof body.animate !== 'function') return
    // Mid-flight, start from what is on screen, not from the last target.
    const running = body.getAnimations?.().length ?? 0
    const fromEdge = running ? getComputedStyle(edge).clipPath || previous.edge : previous.edge
    const fromBody = running ? getComputedStyle(body).clipPath || previous.body : previous.body
    for (const layerEl of [edge, body]) for (const animation of layerEl.getAnimations?.() ?? []) animation.cancel()
    if (kind === 'pick' && !sameBox(previous.from, shown)) {
      const mid = elasticMidBox(previous.from, shown)
      const timing = { duration: DURATIONS_S.base * 1000 }
      const frames = (from: string, grow: number, to: string): Keyframe[] => [
        { clipPath: from, easing: cssEasing(EASINGS.inOut) },
        { clipPath: thumbClip(mid, layer, grow), offset: 0.42, easing: cssEasing(EASINGS.springSnappy) },
        { clipPath: to },
      ]
      play(edge, frames(fromEdge, 1 - press, edgeClip), timing)
      play(body, frames(fromBody, -press, bodyClip), timing)
      return
    }
    const timing = { duration: DURATIONS_S.fast * 1000, easing: cssEasing(EASINGS.out) }
    play(edge, [{ clipPath: fromEdge }, { clipPath: edgeClip }], timing)
    play(body, [{ clipPath: fromBody }, { clipPath: bodyClip }], timing)
  }, [edgeClip, bodyClip, shown, layer, press])

  /** The enabled segment under the pointer, or the nearest one across. */
  const segmentAt = useCallback((event: PointerEvent<HTMLElement>): HTMLElement | null => {
    const track = trackRef.current
    if (!track) return null
    const rect = track.getBoundingClientRect()
    const x = event.clientX - rect.left + track.scrollLeft
    const y = event.clientY - rect.top + track.scrollTop
    const segments = Array.from(track.querySelectorAll<HTMLElement>('[data-segment-value]'))
      .filter((segment) => !(segment as HTMLButtonElement).disabled && segment.offsetWidth > 0)
    const inside = segments.find((segment) => (
      x >= segment.offsetLeft && x < segment.offsetLeft + segment.offsetWidth
      && y >= segment.offsetTop && y < segment.offsetTop + segment.offsetHeight
    ))
    if (inside) return inside
    // Between segments or past the ends: the nearest one by horizontal distance.
    let nearest: HTMLElement | null = null
    let best = Infinity
    for (const segment of segments) {
      const gap = Math.max(segment.offsetLeft - x, x - (segment.offsetLeft + segment.offsetWidth), 0)
      if (gap < best) {
        best = gap
        nearest = segment
      }
    }
    return nearest
  }, [])

  /** Whether the pointer is far enough above or below the track to cancel. */
  const inCancelZone = (event: PointerEvent<HTMLElement>): boolean => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || rect.height === 0) return false
    return event.clientY < rect.top - cancelZone || event.clientY > rect.bottom + cancelZone
  }

  const endDrag = useCallback(() => {
    if (!drag.current) return
    drag.current = null
    motion.current = 'drag'
    setPressed(false)
    setCancelled(false)
    setDragBox(null)
  }, [])

  const trackProps: Partial<SegmentDragHandlers> = onPick
    ? {
        onPointerDown: (event) => {
          if (event.button !== 0) return
          const track = trackRef.current
          const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-segment-value]') : null
          const current = track?.querySelector<HTMLElement>(chosen)
          // Only the chosen segment's thumb is picked up; others click as usual.
          if (!track || !target || target !== current || (target as HTMLButtonElement).disabled) return
          drag.current = { over: target.dataset.segmentValue ?? null }
          try {
            track.setPointerCapture?.(event.pointerId)
          } catch {
            // A synthetic or already-gone pointer: the press still works without capture.
          }
          motion.current = 'drag'
          setPressed(true)
        },
        onPointerMove: (event) => {
          if (!drag.current) return
          const off = inCancelZone(event)
          if (off !== cancelled) {
            motion.current = 'drag'
            setCancelled(off)
          }
          if (off) return
          const segment = segmentAt(event)
          const over = segment?.dataset.segmentValue ?? null
          if (!segment || over === drag.current.over) return
          drag.current.over = over
          selectionHapticFeedback()
          motion.current = 'drag'
          setDragBox(boxOf(segment))
        },
        onPointerUp: (event) => {
          if (!drag.current) return
          if (cancelled || inCancelZone(event)) {
            endDrag()
            return
          }
          const segment = segmentAt(event)
          const over = segment?.dataset.segmentValue ?? drag.current.over
          drag.current = null
          setPressed(false)
          motion.current = 'drag'
          if (over != null && over !== value && onPickRef.current) {
            // Stay where it was let go until the parent answers (see above).
            if (segment) {
              const landed = boxOf(segment)
              setBox(landed)
            }
            setDragBox(null)
            remeasure.current = true
            onPickRef.current(over)
            return
          }
          setDragBox(null)
        },
        onPointerCancel: endDrag,
        // A press ends with its click or by losing the pointer, so the thumb
        // lets go even when a pointerup never reached the track.
        onLostPointerCapture: endDrag,
        onClick: endDrag,
      }
    : {}

  const thumb = shown ? (
    <span
      aria-hidden="true"
      data-segment-indicator=""
      data-pressed={pressed || undefined}
      data-cancel={cancelled || undefined}
      className="pointer-events-none absolute top-0 left-0 [filter:drop-shadow(var(--shadow-thumb))] transition-opacity duration-(--motion-fast) ease-(--ease-out) data-cancel:opacity-55"
      style={{ width: layer.w || '100%', height: layer.h || '100%' }}
    >
      <span ref={edgeRef} data-thumb-edge="" className="absolute inset-0 bg-(--color-thumb-edge)" style={{ clipPath: edgeClip ?? undefined }} />
      <span ref={bodyRef} data-thumb-body="" className="absolute inset-0 bg-(--color-thumb)" style={{ clipPath: bodyClip ?? undefined }} />
    </span>
  ) : null
  // Once the thumb is drawn the segments drop their own thumb look; the words
  // cross to the chosen tone at the thumb's pace.
  const itemClass = cn('relative duration-(--motion-fast)', box && 'bg-transparent shadow-none')
  return { trackRef, thumb, itemClass, trackProps }
}
