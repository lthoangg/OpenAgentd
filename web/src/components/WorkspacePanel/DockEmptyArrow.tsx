/**
 * DockEmptyArrow — the hand-drawn dotted arrow an empty canvas points at "+"
 * with (``DockLauncher``'s desktop state).
 *
 * It runs from just above the "No tab open" message to just under the
 * strip's "+" (``data-dock-add``), wherever that sits: both are measured
 * against the canvas body, again on every resize or maximize
 * (ResizeObserver). Without a "+", or without room between the two, it
 * does not show. The curve is one shape, stretched and turned to fit
 * (``arrowGeometry``).
 *
 * Motion plays once per mount (index.css, ``oa-arrow-*``): the dots draw in
 * behind a mask, the head pops in, the arrow nudges toward "+" twice and
 * rests. Reduce motion shows it drawn and still.
 */
import { useEffect, useId, useRef, useState, type CSSProperties, type RefObject } from 'react'

interface Point { x: number; y: number }

export interface ArrowGeometry {
  /** The curve, from above the message to just under "+". */
  line: string
  /** The open head at the tip. */
  head: string
  /** The curve's length, for the draw-in. */
  length: number
  /** One nudge toward "+", along the tip's direction. */
  nudge: Point
}

// The curve as drawn in the approved sketch, from its start to its end: it
// swings out to the side of the message, then up to "+". Its control points
// are kept as fractions along and across the start→end line, so the shape
// stretches and turns to any two points.
const SKETCH_START = { x: 60, y: 205 }
const SKETCH_END = { x: 177, y: 12 }
const SKETCH_CONTROLS = [{ x: 30, y: 150 }, { x: 60, y: 100 }, { x: 115, y: 92 }, { x: 170, y: 84 }, { x: 180, y: 70 }]
const SKETCH_FRACTIONS = SKETCH_CONTROLS.map((point) => alongAcross(SKETCH_START, SKETCH_END, point))
/** The head's arms, and their angle off the curve's last direction. */
const HEAD_ARM = 13
const HEAD_ANGLE = (36 * Math.PI) / 180
/** How far the tip sits past the curve's end, and the nudge's reach. */
const TIP_GAP = 2
const NUDGE = 3
/** Shorter than this, the start and "+" are too close for an arrow. */
const MIN_RISE = 48

function alongAcross(start: Point, end: Point, point: Point): Point {
  const ux = end.x - start.x
  const uy = end.y - start.y
  const dx = point.x - start.x
  const dy = point.y - start.y
  const squared = ux * ux + uy * uy
  return { x: (dx * ux + dy * uy) / squared, y: (dx * -uy + dy * ux) / squared }
}

function cubicLength(p0: Point, p1: Point, p2: Point, p3: Point): number {
  let length = 0
  let last = p0
  for (let step = 1; step <= 24; step++) {
    const t = step / 24
    const s = 1 - t
    const next = {
      x: s * s * s * p0.x + 3 * s * s * t * p1.x + 3 * s * t * t * p2.x + t * t * t * p3.x,
      y: s * s * s * p0.y + 3 * s * s * t * p1.y + 3 * s * t * t * p2.y + t * t * t * p3.y,
    }
    length += Math.hypot(next.x - last.x, next.y - last.y)
    last = next
  }
  return length
}

const round = (value: number) => Math.round(value * 10) / 10
const pt = (point: Point) => `${round(point.x)} ${round(point.y)}`

/**
 * The arrow from ``start`` to ``end`` (y grows down), or ``null`` when "+"
 * is not far enough above the start. Mirrored when "+" is to the start's
 * left, so it always swings out on the side away from "+".
 */
export function arrowGeometry(start: Point, end: Point): ArrowGeometry | null {
  if (start.y - end.y < MIN_RISE) return null
  const ux = end.x - start.x
  const uy = end.y - start.y
  const side = end.x >= start.x ? 1 : -1
  const [c1, c2, middle, c3, c4] = SKETCH_FRACTIONS.map(({ x: along, y: across }) => ({
    x: start.x + along * ux - side * across * uy,
    y: start.y + along * uy + side * across * ux,
  }))
  const last = Math.hypot(end.x - c4.x, end.y - c4.y) || 1
  const dir = { x: (end.x - c4.x) / last, y: (end.y - c4.y) / last }
  const tip = { x: end.x + dir.x * TIP_GAP, y: end.y + dir.y * TIP_GAP }
  const arm = (angle: number) => ({
    x: tip.x - HEAD_ARM * (dir.x * Math.cos(angle) - dir.y * Math.sin(angle)),
    y: tip.y - HEAD_ARM * (dir.x * Math.sin(angle) + dir.y * Math.cos(angle)),
  })
  return {
    line: `M${pt(start)} C${pt(c1)} ${pt(c2)} ${pt(middle)} C${pt(c3)} ${pt(c4)} ${pt(end)}`,
    head: `M${pt(arm(HEAD_ANGLE))} L${pt(tip)} L${pt(arm(-HEAD_ANGLE))}`,
    length: Math.ceil(cubicLength(start, c1, c2, middle) + cubicLength(middle, c3, c4, end)),
    nudge: { x: round(dir.x * NUDGE), y: round(dir.y * NUDGE) },
  }
}

/** Where the arrow starts: right of the message's middle (toward "+"), above it. */
const START_ABOVE = 24
const START_ASIDE = 40
/** How far under "+" the tip ends. */
const UNDER_PLUS = 4

/**
 * Measures the body (``bodyRef``), the message and the canvas's "+", and
 * draws the arrow between them. ``itemCount`` re-measures as "+" comes and goes.
 */
export function DockEmptyArrow({ bodyRef, messageRef, itemCount }: {
  bodyRef: RefObject<HTMLElement | null>
  messageRef: RefObject<HTMLElement | null>
  itemCount: number
}) {
  const maskId = useId()
  const [geometry, setGeometry] = useState<ArrowGeometry | null>(null)
  const lastLine = useRef('')
  // An effect, not a layout effect: the body's ref is set after this child's
  // layout effects run. The arrow waits for its draw-in delay anyway.
  useEffect(() => {
    const body = bodyRef.current
    const message = messageRef.current
    if (!body || !message) return
    const canvas = body.closest('[data-dock-canvas]') ?? body.parentElement
    const measure = () => {
      const plus = canvas?.querySelector<HTMLElement>('[data-dock-add]')
      const frame = body.getBoundingClientRect()
      const text = message.getBoundingClientRect()
      let next: ArrowGeometry | null = null
      if (plus && frame.width > 0) {
        const at = plus.getBoundingClientRect()
        const end = { x: at.left + at.width / 2 - frame.left, y: Math.max(at.bottom - frame.top + UNDER_PLUS, UNDER_PLUS + TIP_GAP) }
        const middle = text.left + text.width / 2 - frame.left
        const start = { x: middle + (end.x >= middle ? START_ASIDE : -START_ASIDE), y: text.top - frame.top - START_ABOVE }
        next = arrowGeometry(start, end)
      }
      const key = next ? next.line : ''
      if (key === lastLine.current) return
      lastLine.current = key
      setGeometry(next)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    const strip = canvas?.querySelector('[data-dock-strip]')
    if (strip) observer.observe(strip)
    return () => observer.disconnect()
  }, [bodyRef, messageRef, itemCount])

  if (!geometry) return null
  const style = {
    '--arrow-length': `${geometry.length}px`,
    '--nudge-x': `${geometry.nudge.x}px`,
    '--nudge-y': `${geometry.nudge.y}px`,
  } as CSSProperties
  return (
    <svg
      aria-hidden="true"
      data-dock-empty-arrow=""
      className="pointer-events-none absolute inset-0 h-full w-full overflow-visible text-(--color-text-muted)"
      style={style}
    >
      <mask id={maskId} maskUnits="userSpaceOnUse" x="-100%" y="-100%" width="300%" height="300%">
        <path d={geometry.line} className="oa-arrow-draw [stroke-width:6]" fill="none" stroke="white" strokeLinecap="round" />
      </mask>
      <g className="oa-arrow-nudge [stroke-width:1.6]" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        <path d={geometry.line} strokeDasharray="1 7" mask={`url(#${maskId})`} />
        <path d={geometry.head} className="oa-arrow-head" />
      </g>
    </svg>
  )
}
