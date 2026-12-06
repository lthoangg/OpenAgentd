/**
 * Drag-to-reorder for a short vertical list, by a handle on each row. One
 * path for mouse, pen and touch (pointer events; the handle sets
 * `touch-action: none` so the page does not scroll, and the move and release
 * are followed on the document, since a row moving in the DOM drops pointer
 * capture), and a
 * keyboard path on the same handle: Space or Enter picks the row up, ↑/↓
 * move it, Space or Enter drops it, Escape puts it back. Rows move while
 * dragging; `onCommit` gets the new order once, on drop, when it changed.
 */
import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'

export function useDragOrder(ids: string[], onCommit: (next: string[]) => void, labelOf: (id: string) => string) {
  const [draft, setDraftState] = useState<string[] | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const draftRef = useRef<string[] | null>(null)
  // The latest values, for the document listeners of a pointer drag.
  const latest = useRef({ ids, onCommit, dragging })
  latest.current = { ids, onCommit, dragging }
  const rows = useRef(new Map<string, HTMLElement>())
  const handles = useRef(new Map<string, HTMLElement>())
  /** Lifted with the keyboard: keep focus on its handle as rows move. */
  const byKeyboard = useRef(false)
  const order = draft ?? ids

  // Moving a row in the DOM can drop focus from its handle; put it back.
  useLayoutEffect(() => {
    if (dragging && byKeyboard.current && document.activeElement !== handles.current.get(dragging)) handles.current.get(dragging)?.focus()
  }, [order, dragging])

  const setDraft = (next: string[] | null) => {
    draftRef.current = next
    setDraftState(next)
  }

  const rowRef = useCallback(
    (id: string) => (el: HTMLElement | null) => {
      if (el) rows.current.set(id, el)
      else rows.current.delete(id)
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
    setDraft(list)
    return list
  }

  const start = (id: string, keyboard: boolean) => {
    byKeyboard.current = keyboard
    setDraft([...ids])
    setDragging(id)
  }

  const finish = (commit: boolean) => {
    const { ids: now, onCommit: commitTo } = latest.current
    const next = draftRef.current
    setDraft(null)
    setDragging(null)
    if (commit && next && next.join('\n') !== now.join('\n')) commitTo(next)
    return { next: commit ? next : now }
  }

  /** The row goes after every other row whose middle is above `y`. */
  const followPointer = (id: string, y: number) => {
    const above = current()
      .filter((o) => o !== id)
      .filter((o) => {
        const r = rows.current.get(o)?.getBoundingClientRect()
        return r ? r.top + r.height / 2 < y : false
      }).length
    moveTo(id, above)
  }

  const handleProps = (id: string) => ({
    ref: (el: HTMLElement | null) => {
      if (el) handles.current.set(id, el)
      else handles.current.delete(id)
    },
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return
      e.preventDefault()
      const pointer = e.pointerId
      start(id, false)
      const move = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId === pointer) followPointer(id, ev.clientY)
      }
      const end = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId !== pointer) return
        document.removeEventListener('pointermove', move)
        document.removeEventListener('pointerup', end)
        document.removeEventListener('pointercancel', end)
        finish(ev.type === 'pointerup')
      }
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
          setAnnouncement(`Picked up ${where(ids, id)}. Use the arrow keys to move, Space to drop.`)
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
        if (draftRef.current && document.activeElement !== handles.current.get(id)) finish(true)
      }, 0)
    },
  })

  return { order, dragging, announcement, rowRef, handleProps }
}
