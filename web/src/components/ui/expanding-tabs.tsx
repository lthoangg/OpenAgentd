/**
 * ExpandingTabs — a tab bar for the foot of a phone sheet, in the thumb's
 * reach. The selected tab is wider (2.3 shares to the others' 1) and shows
 * its icon, its name and its value ("Thinking / High"); the others shrink to
 * their icon and value. It sits on the segmented thumb (``segment-thumb``):
 * the pill travels to a new tab elastically and stretches to its new width.
 *
 * On a change (DESIGN.md → Motion, design/motion.md → expanding tabs):
 * - the widths change at once, and each tab's contents slide from where they
 *   were drawn (FLIP on ``transform``, ``base``, ``ease-spring-soft``);
 * - the selected tab's name rises 4px into place and fades in (``fast``,
 *   60ms after the pill), and its icon pops from .8 to 1 (``fast``,
 *   ``ease-spring-snappy``);
 * - a change mid-flight starts from where everything is drawn.
 * Reduced motion: everything jumps.
 *
 * A gesture elsewhere (a swipe between the panels) can move the pill part of
 * the way toward a tab through ``handleRef``: ``preview(tab, progress)`` holds
 * it there without a render, ``release()`` lets it glide back, and a change of
 * ``value`` carries it on from where it was held.
 *
 * Tabs semantics: ``tablist`` of ``tab``s, each naming its panel
 * (``idFor``). ←/→, Home and End move and select.
 */
import { useImperativeHandle, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react'

import { boxOf, thumbClip, useSegmentThumb, type ThumbBox } from '@/components/ui/segment-thumb'
import { selectionHapticFeedback } from '@/lib/haptics'
import { DURATIONS_S, EASINGS, cssEasing, prefersReducedMotion } from '@/lib/motion'
import { cn } from '@/lib/utils'

export interface ExpandingTab<T extends string> {
  value: T
  /** Shown over the value on the selected tab, and in every tab's accessible name. */
  name: string
  icon: ReactNode
  /** What it is set to now ("High", a model's name, an account). */
  detail: string
}

export interface ExpandingTabsHandle<T extends string> {
  /** Draws the pill ``progress`` (0…1) of the way to ``toward``'s place as the selected tab. */
  preview: (toward: T, progress: number) => void
  /** Lets a previewed pill glide back to the selected tab. */
  release: () => void
}

interface ExpandingTabsProps<T extends string> {
  label: string
  value: T
  onChange: (value: T) => void
  tabs: readonly ExpandingTab<T>[]
  /** The ids of a tab and of the panel it shows. */
  idFor: (value: T) => { tab: string; panel: string }
  handleRef?: Ref<ExpandingTabsHandle<T>>
  className?: string
}

/** The FLIP slide of the contents and the name's rise share the thumb's pace. */
const SLIDE_MS = DURATIONS_S.base * 1000
const RISE_MS = DURATIONS_S.fast * 1000
const RISE_DELAY_MS = 60

/** How far a box's contents are drawn from where they are laid out (a running slide). */
function drawnShift(el: HTMLElement): number {
  const transform = getComputedStyle(el).transform
  if (!transform || transform === 'none' || typeof DOMMatrixReadOnly === 'undefined') return 0
  return new DOMMatrixReadOnly(transform).m41
}

/** ``from`` moved ``progress`` (0…1) of the way to ``to``. */
export function lerpBox(from: ThumbBox, to: ThumbBox, progress: number): ThumbBox {
  const p = Math.min(1, Math.max(0, progress))
  const at = (a: number, b: number) => a + (b - a) * p
  return { x: at(from.x, to.x), y: at(from.y, to.y), w: at(from.w, to.w), h: at(from.h, to.h), r: at(from.r, to.r) }
}

/**
 * Holds a track's thumb (``segment-thumb``) at ``box`` outside React, for a
 * gesture that moves it frame by frame: each layer gets a zero-length
 * animation that fills, so no render runs per move, and ``data-thumb-held``
 * tells the thumb's next pick to glide on from there. ``null`` lets go: the
 * thumb glides back to its chosen tab at ``fast`` (at once under reduced
 * motion).
 */
export function holdThumb(track: HTMLElement, box: ThumbBox | null): void {
  const layer = { w: track.scrollWidth, h: track.scrollHeight }
  if (box) track.dataset.thumbHeld = 'true'
  else delete track.dataset.thumbHeld
  for (const [selector, grow] of [['[data-thumb-edge]', 1], ['[data-thumb-body]', 0]] as const) {
    const el = track.querySelector<HTMLElement>(selector)
    if (!el || typeof el.animate !== 'function') continue
    const from = getComputedStyle(el).clipPath
    for (const animation of el.getAnimations?.() ?? []) animation.cancel()
    if (box) {
      el.animate([{ clipPath: thumbClip(box, layer, grow) }], { duration: 0, fill: 'forwards' })
    } else if (from && el.style.clipPath && from !== el.style.clipPath && !prefersReducedMotion()) {
      // A later change cancels it, which is not an error.
      el.animate([{ clipPath: from }, { clipPath: el.style.clipPath }], { duration: DURATIONS_S.fast * 1000, easing: cssEasing(EASINGS.out) }).finished?.catch(() => {})
    }
  }
}

export function ExpandingTabs<T extends string>({ label, value, onChange, tabs, idFor, handleRef, className }: ExpandingTabsProps<T>) {
  const { trackRef, thumb, itemClass } = useSegmentThumb(value, '[role="tab"][aria-selected="true"]')
  // Where each tab's contents were laid out at the last commit (left edge in the bar).
  const laidOut = useRef(new Map<string, number>())
  const lastValue = useRef(value)
  // The pill's box as the selected tab, per tab, measured once per gesture.
  const previewBoxes = useRef(new Map<string, ThumbBox>())

  const tabEl = (v: string) => trackRef.current?.querySelector<HTMLElement>(`[role="tab"][data-tab-value="${CSS.escape(v)}"]`) ?? null

  useLayoutEffect(() => {
    const track = trackRef.current
    if (!track) return
    const changed = lastValue.current !== value
    lastValue.current = value
    previewBoxes.current.clear()
    const reduced = prefersReducedMotion()
    for (const tab of track.querySelectorAll<HTMLElement>('[role="tab"]')) {
      const content = tab.querySelector<HTMLElement>('[data-tab-content]')
      const key = tab.dataset.tabValue ?? ''
      if (!content) continue
      const left = tab.offsetLeft + content.offsetLeft
      const before = laidOut.current.get(key)
      laidOut.current.set(key, left)
      if (!changed || reduced || before === undefined || typeof content.animate !== 'function') continue
      // From where it is drawn now: its old place plus any slide still running.
      const dx = before + drawnShift(content) - left
      for (const animation of content.getAnimations?.() ?? []) animation.cancel()
      if (Math.abs(dx) > 0.5) {
        content.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: SLIDE_MS, easing: cssEasing(EASINGS.springSoft) })
      }
      if (key !== value) continue
      content.querySelector('[data-tab-name]')?.animate(
        [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }],
        { duration: RISE_MS, delay: RISE_DELAY_MS, easing: cssEasing(EASINGS.out), fill: 'backwards' },
      )
      content.querySelector('[data-tab-icon]')?.animate(
        [{ transform: 'scale(0.8)' }, { transform: 'scale(1)' }],
        { duration: RISE_MS, easing: cssEasing(EASINGS.springSnappy) },
      )
    }
  })

  useImperativeHandle(handleRef, () => ({
    preview: (toward, progress) => {
      const track = trackRef.current
      const current = tabEl(value)
      const target = tabEl(toward)
      if (!track || !current || !target) return
      let to = previewBoxes.current.get(toward)
      if (!to) {
        // Its place as the selected tab: swap the mark, read, swap back (no paint between).
        current.removeAttribute('data-selected')
        target.setAttribute('data-selected', '')
        to = boxOf(target)
        target.removeAttribute('data-selected')
        current.setAttribute('data-selected', '')
        previewBoxes.current.set(toward, to)
      }
      holdThumb(track, lerpBox(boxOf(current), to, progress))
    },
    release: () => {
      previewBoxes.current.clear()
      if (trackRef.current) holdThumb(trackRef.current, null)
    },
  }))

  const select = (next: T) => {
    if (next === value) return
    selectionHapticFeedback()
    onChange(next)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((tab) => tab.value === value)
    let to: number
    if (event.key === 'ArrowRight') to = at + 1
    else if (event.key === 'ArrowLeft') to = at - 1
    else if (event.key === 'Home') to = 0
    else if (event.key === 'End') to = tabs.length - 1
    else return
    event.preventDefault()
    const next = tabs[(to + tabs.length) % tabs.length]
    if (!next) return
    select(next.value)
    tabEl(next.value)?.focus()
  }

  return (
    <div
      ref={trackRef}
      role="tablist"
      aria-label={label}
      data-expanding-tabs=""
      onKeyDown={onKeyDown}
      className={cn('relative flex w-full rounded-panel bg-(--bg-key) p-1', className)}
    >
      {thumb}
      {tabs.map((tab) => {
        const selected = tab.value === value
        const ids = idFor(tab.value)
        return (
          <button
            key={tab.value}
            id={ids.tab}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={ids.panel}
            aria-label={`${tab.name}: ${tab.detail}`}
            tabIndex={selected ? 0 : -1}
            data-tab-value={tab.value}
            data-selected={selected ? '' : undefined}
            onClick={() => select(tab.value)}
            className={cn(
              'group/tab relative flex h-13.5 min-w-0 shrink grow basis-0 items-center justify-center rounded-lg px-2.5 text-(--color-text-muted) transition-colors duration-(--motion-fast)',
              'data-selected:grow-[2.3] data-selected:justify-start data-selected:text-(--color-text)',
              'focus-visible:-outline-offset-2',
              // Until the thumb has measured, the selected tab draws its own.
              selected && 'bg-(--color-thumb)',
              itemClass,
            )}
          >
            <span data-tab-content="" className="flex min-w-0 items-center gap-1.5 group-data-selected/tab:gap-2">
              <span data-tab-icon="" aria-hidden="true" className="flex shrink-0 [&_svg]:size-4">{tab.icon}</span>
              <span className="flex min-w-0 flex-col text-left leading-tight">
                <span data-tab-name="" aria-hidden="true" className="hidden truncate text-meta text-(--color-text-muted) group-data-selected/tab:block">{tab.name}</span>
                <span aria-hidden="true" className="truncate text-meta group-data-selected/tab:text-subhead">{tab.detail}</span>
              </span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
