/**
 * Drag-to-reorder for a short vertical list, by a handle on each row. One
 * path for mouse, pen and touch (pointer events; the handle sets
 * `touch-action: none` so the page does not scroll, and the move and release
 * are followed on the document, since a row moving in the DOM drops pointer
 * capture), and a keyboard path on the same handle: Space or Enter picks the
 * row up, ↑/↓ move it, Space or Enter drops it, Escape puts it back.
 * `onCommit` gets the new order once, on drop, when it changed.
 *
 * Motion: the lifted row follows the pointer (kept inside the list), and the
 * others slide out of its way. Rows move in the DOM as the order changes;
 * each one is put back where it was drawn and eased into its new place
 * (FLIP, on `transform`). On drop the row settles into its slot, and the new
 * order stays on screen until the save returns, so nothing snaps back while
 * it is in flight. Reduced motion: rows jump.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'

import { cssEasing, DURATIONS_S, EASINGS, prefersReducedMotion } from '@/lib/motion'

/** The lifted look (shadow, fill) eases in and out; the slide is added while a row moves. */
const LIFT = `box-shadow ${DURATIONS_S.fast}s ${cssEasing(EASINGS.out)}, background-color ${DURATIONS_S.fast}s ${cssEasing(EASINGS.out)}`
const SLIDE = `transform ${DURATIONS_S.base}s ${cssEasing(EASINGS.out)}, ${LIFT}`

/** A row lifted by the pointer: where it started and how far it has gone. */
type Grab = {
  id: string
  /** Pointer y at pickup. */
  startY: number
  /** The row's `offsetTop` at pickup (layout, not transform). */
  startOffset: number
  /** How far the row is drawn from where it started, kept inside the list. */
  dy: number
  /** Every row's box at pickup, and the order then. */
  boxes: Map<string, { top: number; height: number }>
  startOrder: string[]
}

/** The vertical offset a `transform` draws `el` at right now (mid-transition too). */
function drawnY(el: HTMLElement): number {
  const t = typeof getComputedStyle === 'function' ? getComputedStyle(el).transform : ''
  const m = t && t !== 'none' ? t.match(/^matrix(3d)?\((.+)\)$/) : null
  if (!m) return 0
  const v = m[2].split(',').map(Number)
  const y = m[1] ? v[13] : v[5]
  return Number.isFinite(y) ? y : 0
}

/** Draw `el` `from` px off its place, then ease it home. */
function slideHome(el: HTMLElement, from: number) {
  el.style.transition = 'none'
  if (prefersReducedMotion() || Math.abs(from) < 0.5) {
    el.style.transform = ''
    el.style.transition = LIFT
    return
  }
  el.style.transform = `translate3d(0, ${from}px, 0)`
  void el.offsetHeight // commit the start position before the transition
  el.style.transition = SLIDE
  el.style.transform = ''
}

export function useDragOrder(ids: string[], onCommit: (next: string[]) => unknown, labelOf: (id: string) => string) {
  const [draft, setDraftState] = useState<string[] | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const draftRef = useRef<string[] | null>(null)
  // The latest values, for the document listeners of a pointer drag.
  const latest = useRef({ ids, onCommit, dragging })
  latest.current = { ids, onCommit, dragging }
  const rows = useRef(new Map<string, HTMLElement>())
  const handles = useRef(new Map<string, HTMLElement>())
  /** Each row's layout top at the last render, to slide it from there. */
  const tops = useRef(new Map<string, number>())
  /** The next render moves rows because of a drag: animate them. */
  const animate = useRef(false)
  const grab = useRef<Grab | null>(null)
  /** Removes the document listeners of a pointer drag in progress. */
  const stopListening = useRef<(() => void) | null>(null)
  /** Lifted with the keyboard: keep focus on its handle as rows move. */
  const byKeyboard = useRef(false)
  const order = draft ?? ids

  /** Draw the pointer-lifted row under the pointer, wherever layout put it. */
  const placeGrabbed = () => {
    const g = grab.current
    const el = g && rows.current.get(g.id)
    if (!g || !el) return
    el.style.transition = LIFT
    el.style.transform = `translate3d(0, ${g.dy - (el.offsetTop - g.startOffset)}px, 0)`
  }

  // After each render: rows a drag moved slide from where they were drawn.
  useLayoutEffect(() => {
    const run = animate.current
    animate.current = false
    for (const [id, el] of rows.current) {
      const top = el.offsetTop
      const before = tops.current.get(id)
      tops.current.set(id, top)
      if (grab.current?.id === id) placeGrabbed()
      else if (run) slideHome(el, drawnY(el) + (before === undefined ? 0 : before - top))
    }
    // Moving a row in the DOM can drop focus from its handle; put it back.
    if (dragging && byKeyboard.current && document.activeElement !== handles.current.get(dragging)) handles.current.get(dragging)?.focus()
  })

  useEffect(() => () => stopListening.current?.(), [])

  const setDraft = (next: string[] | null) => {
    draftRef.current = next
    setDraftState(next)
  }

  const rowRef = useCallback(
    (id: string) => (el: HTMLElement | null) => {
      if (el) rows.current.set(id, el)
      else {
        rows.current.delete(id)
        tops.current.delete(id)
      }
    },
    [],
  )

  const current = () => draftRef.current ?? latest.current.ids
  const where = (list: string[], id: string) => `${labelOf(id)}, position ${list.indexOf(id) + 1} of ${list.length}`

  const moveTo = (id: string, index: number) => {
    const list = [...current()]
    const from = list.indexOf(id)
    const to = Math.max(0, Math.min(list.length - 1, index))
    if (from < 0 || from === to) return list
    list.splice(from, 1)
    list.splice(to, 0, id)
    animate.current = true
    setDraft(list)
    return list
  }

  const start = (id: string, keyboard: boolean) => {
    byKeyboard.current = keyboard
    setDraft([...current()])
    setDragging(id)
  }

  const finish = (commit: boolean) => {
    const { ids: now, onCommit: commitTo } = latest.current
    const next = draftRef.current
    grab.current = null
    animate.current = true
    setDragging(null)
    if (commit && next && next.join('\n') !== now.join('\n')) {
      // Keep the new order on screen until the save returns; if it fails,
      // the rows slide back.
      void Promise.resolve(commitTo(next))
        .catch(() => {})
        .finally(() => {
          if (draftRef.current !== next) return
          animate.current = true
          setDraft(null)
        })
    } else {
      setDraft(null)
    }
    return { next: commit ? next : now }
  }

  /**
   * Follow the pointer: the row is drawn under it (inside the list), and it
   * goes past each other row once its leading edge crosses that row's middle.
   */
  const followPointer = (y: number) => {
    const g = grab.current
    const box = g?.boxes.get(g.id)
    if (!g || !box) return
    const all = [...g.boxes.values()]
    const listTop = Math.min(...all.map((b) => b.top))
    const listBottom = Math.max(...all.map((b) => b.top + b.height))
    const top = Math.max(listTop, Math.min(listBottom - box.height, box.top + y - g.startY))
    g.dy = top - box.top
    placeGrabbed()
    const mine = g.startOrder.indexOf(g.id)
    const index = g.startOrder.filter((o, i) => {
      const b = g.boxes.get(o)
      if (o === g.id || !b) return false
      const middle = b.top + b.height / 2
      return i < mine ? top >= middle : top + box.height > middle
    }).length
    moveTo(g.id, index)
  }

  const handleProps = (id: string) => ({
    ref: (el: HTMLElement | null) => {
      if (el) handles.current.set(id, el)
      else handles.current.delete(id)
    },
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return
      e.preventDefault()
      stopListening.current?.()
      const pointer = e.pointerId
      const startOrder = [...current()]
      const boxes = new Map(
        startOrder.flatMap((o) => {
          const r = rows.current.get(o)?.getBoundingClientRect()
          return r ? [[o, { top: r.top, height: r.height }] as const] : []
        }),
      )
      grab.current = { id, startY: e.clientY, startOffset: rows.current.get(id)?.offsetTop ?? 0, dy: 0, boxes, startOrder }
      start(id, false)
      const cursor = document.body.style.cursor
      document.body.style.cursor = 'grabbing'
      const move = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId === pointer) followPointer(ev.clientY)
      }
      const end = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId !== pointer) return
        stop()
        finish(ev.type === 'pointerup')
      }
      const stop = () => {
        document.removeEventListener('pointermove', move)
        document.removeEventListener('pointerup', end)
        document.removeEventListener('pointercancel', end)
        document.body.style.cursor = cursor
        stopListening.current = null
      }
      stopListening.current = stop
      document.addEventListener('pointermove', move)
      document.addEventListener('pointerup', end)
      document.addEventListener('pointercancel', end)
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      const lifted = dragging === id
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        if (lifted) {
          const { next } = finish(true)
          setAnnouncement(`Dropped. ${where(next ?? ids, id)}`)
        } else {
          start(id, true)
          setAnnouncement(`Picked up ${where(current(), id)}. Use the arrow keys to move, Space to drop.`)
        }
      } else if (lifted && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        const list = current()
        const next = moveTo(id, list.indexOf(id) + (e.key === 'ArrowUp' ? -1 : 1))
        setAnnouncement(where(next, id))
      } else if (lifted && e.key === 'Escape') {
        e.preventDefault()
        finish(false)
        setAnnouncement(`Cancelled. ${where(ids, id)}`)
      }
    },
    // Leaving a lifted row (Tab, a click elsewhere) drops it where it is;
    // a blur from the row moving in the DOM is undone by the effect above.
    onBlur: () => {
      if (dragging !== id || !byKeyboard.current) return
      setTimeout(() => {
        if (latest.current.dragging === id && document.activeElement !== handles.current.get(id)) finish(true)
      }, 0)
    },
  })

  return { order, dragging, announcement, rowRef, handleProps }
}
