/**
 * GapRail — puts a scrollbar's rail in the stage gap beside its panel
 * (design/layout.md → Workbench layout), centred between the two panels
 * rather than at the panel's inner edge, where it is easier to grab.
 *
 * The rail stands for its positioned parent (the scroller's frame): it spans
 * that element's height. On the desktop stage it is portalled into the
 * closest ``[data-gap-rail-host]`` (the stage, or the sidebar's column, which
 * holds its own gap) and laid over the gap right of its panel
 * (``[data-stage-panel]``). There the rail itself takes no pointer, so the
 * gap still resizes the sidebar and drags the window: only what opts in
 * (the thumb, ``group-data-in-gap/rail:pointer-events-auto``) does. A panel
 * that goes inert (covered by the canvas, a collapsed sidebar) hides it.
 *
 * Off the stage (a phone, a test) the rail renders in place with
 * ``inlineClassName``, or not at all without one.
 *
 * The rail is a ``group/rail``: it carries ``data-hover`` while the pointer
 * is over what it spans or over the rail, for the thumb to show
 * (``group-data-hover/rail:``), and ``data-in-gap`` when it sits in the gap.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type RefObject } from 'react'
import { createPortal } from 'react-dom'

import { STAGE_GAP } from '@/lib/workbench-layout'
import { cn } from '@/lib/utils'

interface Box {
  top: number
  left: number
  height: number
}

type Place =
  | { kind: 'inline' }
  | { kind: 'hidden' }
  | { kind: 'gap'; host: HTMLElement; box: Box }

function samePlace(a: Place, b: Place): boolean {
  if (a.kind !== 'gap' || b.kind !== 'gap') return a.kind === b.kind
  return a.host === b.host && a.box.top === b.box.top && a.box.left === b.box.left && a.box.height === b.box.height
}

export function GapRail({ railRef, inlineClassName, className, children, ...props }: Omit<HTMLAttributes<HTMLDivElement>, 'ref'> & {
  railRef?: RefObject<HTMLDivElement | null>
  /** Where the rail sits off the stage; omit to show no rail there. */
  inlineClassName?: string
}) {
  const markerRef = useRef<HTMLSpanElement>(null)
  const [rail, setRail] = useState<HTMLDivElement | null>(null)
  const [place, setPlace] = useState<Place>({ kind: 'hidden' })
  const [overSpan, setOverSpan] = useState(false)
  const [overRail, setOverRail] = useState(false)
  const attachRail = useCallback((el: HTMLDivElement | null) => {
    setRail(el)
    if (railRef) railRef.current = el
  }, [railRef])

  useLayoutEffect(() => {
    const spanned = markerRef.current?.parentElement
    if (!spanned) return
    const host = spanned.closest<HTMLElement>('[data-gap-rail-host]')
    const panel = spanned.closest<HTMLElement>('[data-stage-panel]')
    const update = (next: Place) => setPlace((current) => (samePlace(current, next) ? current : next))
    if (!host || !panel) {
      update({ kind: 'inline' })
      return
    }
    const measure = () => {
      if (panel.closest('[inert]')) return update({ kind: 'hidden' })
      const origin = host.getBoundingClientRect()
      const edge = panel.getBoundingClientRect()
      const span = spanned.getBoundingClientRect()
      update({ kind: 'gap', host, box: { top: span.top - origin.top, left: edge.right - origin.left, height: span.height } })
    }
    measure()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    for (const el of [spanned, panel, host]) resize?.observe(el)
    // A panel going inert, or the sidebar sliding beside it, moves no size here.
    const mutation = typeof MutationObserver === 'undefined' ? null : new MutationObserver(measure)
    mutation?.observe(host, { attributes: true, attributeFilter: ['inert'], subtree: true })
    window.addEventListener('resize', measure)
    spanned.addEventListener('pointerenter', measure)
    return () => {
      resize?.disconnect()
      mutation?.disconnect()
      window.removeEventListener('resize', measure)
      spanned.removeEventListener('pointerenter', measure)
    }
  }, [])

  useEffect(() => {
    const spanned = markerRef.current?.parentElement
    if (!spanned) return
    const enter = () => setOverSpan(true)
    const leave = () => setOverSpan(false)
    // Mounted under a resting pointer (the list just grew long enough), no enter comes.
    if (spanned.matches(':hover')) enter()
    spanned.addEventListener('pointerenter', enter)
    spanned.addEventListener('pointerleave', leave)
    return () => {
      spanned.removeEventListener('pointerenter', enter)
      spanned.removeEventListener('pointerleave', leave)
    }
  }, [])

  useEffect(() => {
    if (!rail) return
    const enter = () => setOverRail(true)
    const leave = () => setOverRail(false)
    rail.addEventListener('pointerenter', enter)
    rail.addEventListener('pointerleave', leave)
    return () => {
      rail.removeEventListener('pointerenter', enter)
      rail.removeEventListener('pointerleave', leave)
      setOverRail(false)
    }
  }, [rail])

  const inGap = place.kind === 'gap'
  const show = inGap || (place.kind === 'inline' && inlineClassName !== undefined)
  const element = show && (
    <div
      {...props}
      ref={attachRail}
      data-in-gap={inGap ? '' : undefined}
      data-hover={overSpan || overRail ? '' : undefined}
      className={cn('group/rail', inGap ? 'pointer-events-none absolute z-20' : inlineClassName, className)}
      style={inGap ? { top: place.box.top, left: place.box.left, height: place.box.height, width: STAGE_GAP } : undefined}
    >
      {children}
    </div>
  )

  return (
    <>
      <span ref={markerRef} hidden />
      {inGap ? createPortal(element, place.host) : element}
    </>
  )
}
