/**
 * RunSheet — the run chip's phone sheet: the desktop's three menus (model,
 * thinking, account) as tabs, one list at a time, with the tab bar at the
 * foot of the sheet where the thumb is (``ui/expanding-tabs``). A tab shows
 * only when the run has that menu, and with the model alone there is no bar.
 * The sheet keeps one height on every tab. The tab that opens is the run
 * picker's focus: Model from the chip, Thinking from ``/think``, Account
 * from ``/account``. A tap on a row picks it and the sheet stays open, so
 * the model, thinking and account can be set in one visit; a swipe down or
 * a tap outside closes it. While the model search has the keyboard up, the
 * bar steps aside.
 *
 * Changing tab (design/motion.md → expanding tabs):
 * - a tap slides the lists along the tab axis: the old one 28px out and
 *   faded, the new one 28px in from the side moved toward (``base``,
 *   ``ease-out``);
 * - a swipe on the list drags it with the finger, the neighbouring tab's
 *   list beside it and the bar's pill part of the way toward that tab, all
 *   written to the DOM with no render per move (as ``lib/drawer-motion``).
 *   Let go past 30% of the width, or flick faster than 0.4px/ms, and it
 *   carries on (``ease-sheet``, 160–320ms from the hand's speed); otherwise it
 *   settles back. With no tab on that side the list does not move. A swipe
 *   starts only once the finger is 10px sideways and more sideways than down
 *   (the list keeps its scrolling, ``touch-action: pan-y``), never within
 *   16px of the screen edge (the system's own swipes), and is never a tap on
 *   the row under it.
 * Reduced motion: the lists cross-fade at ``instant``; a swipe still follows
 * the finger and its release jumps.
 */
import { useId, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Cpu, KeyRound, Lightbulb } from 'lucide-react'

import { BottomSheet } from '@/components/ui/bottom-sheet'
import { ExpandingTabs, type ExpandingTab, type ExpandingTabsHandle } from '@/components/ui/expanding-tabs'
import { splitModelTail } from '@/components/ui/model-name'
import { selectionHapticFeedback } from '@/lib/haptics'
import { DURATIONS_S, EASINGS, cssEasing, prefersReducedMotion } from '@/lib/motion'
import { splitModelId, thinkingLevelLabel } from '@/lib/run-settings'
import { cn } from '@/lib/utils'
import { runPickerFocusOf, type RunPickerFocus } from '@/stores/overlay-state'
import { useUIStore } from '@/stores/useUIStore'
import { RunAccountMenu } from './RunAccountMenu'
import { RunPicker } from './RunPicker'
import { RunThinkingMenu } from './RunThinkingMenu'
import { runMenuFor, runMenus } from './run-menus'
import type { RunSettings } from './useRunSettings'

/** How far (px) a tapped tab's lists travel as they cross. */
const SHARED_AXIS_PX = 28
/** Sideways travel (px) before a touch counts as a swipe. */
export const SWIPE_SLOP_PX = 10
/** Touches this close (px) to the screen's side are the system's. */
export const SWIPE_EDGE_PX = 16
/** Share of the width past which a release changes tab. */
export const SWIPE_COMMIT_SHARE = 0.3
/** Release speed (px/ms) that changes tab however short the swipe. */
export const SWIPE_FLICK_PX_PER_MS = 0.4
/** A finished swipe's travel takes this long at most and at least (ms). */
const SWIPE_MIN_MS = 160
const SWIPE_MAX_MS = 320

export function RunSheet({ settings, open, onClose }: { settings: RunSettings; open: boolean; onClose: () => void }) {
  return (
    <BottomSheet open={open} onClose={onClose} label="Model and thinking" title="Model and thinking">
      <RunSheetBody settings={settings} onClose={onClose} />
    </BottomSheet>
  )
}

interface Swipe {
  pointerId: number
  x0: number
  y0: number
  state: 'pending' | 'drag'
  width: number
  dx: number
  samples: [number, number][]
  prev: RunPickerFocus | null
  next: RunPickerFocus | null
}

function RunSheetBody({ settings, onClose }: { settings: RunSettings; onClose: () => void }) {
  const focus = useUIStore((s) => runPickerFocusOf(s.uiOverlay))
  const menus = runMenus(settings)
  const tab = runMenuFor(settings, focus)
  const at = menus.indexOf(tab)
  const setTab = (next: RunPickerFocus) => useUIStore.getState().openRunPicker(next)
  const step = (dir: 1 | -1) => setTab(menus[(at + dir + menus.length) % menus.length])
  const id = useId()
  const idFor = (menu: RunPickerFocus) => ({ tab: `${id}-${menu}-tab`, panel: `${id}-${menu}-panel` })
  const [searching, setSearching] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)
  const tabsRef = useRef<ExpandingTabsHandle<RunPickerFocus>>(null)
  const swipe = useRef<Swipe | null>(null)
  // A swipe already moved the lists to the tab it chose; the tap slide must not run again.
  const swiped = useRef(false)
  const suppressClick = useRef(false)
  const shownTab = useRef(tab)

  const pane = (menu: RunPickerFocus | null) => (menu ? stageRef.current?.querySelector<HTMLElement>(`[data-run-pane="${menu}"]`) ?? null : null)
  const stopPanes = () => {
    for (const el of stageRef.current?.querySelectorAll<HTMLElement>('[data-run-pane]') ?? []) {
      for (const animation of el.getAnimations?.() ?? []) animation.cancel()
      el.style.transform = ''
      el.style.visibility = ''
    }
  }

  // A tap on a tab: the lists cross along the tab axis.
  useLayoutEffect(() => {
    const from = shownTab.current
    shownTab.current = tab
    if (from === tab) return
    if (swiped.current) {
      swiped.current = false
      return
    }
    const old = pane(from)
    const now = pane(tab)
    if (!old || !now || typeof now.animate !== 'function') return
    stopPanes()
    const dir = menus.indexOf(tab) > menus.indexOf(from) ? 1 : -1
    const reduced = prefersReducedMotion()
    const x = reduced ? 0 : SHARED_AXIS_PX * dir
    const timing = { duration: (reduced ? DURATIONS_S.instant : DURATIONS_S.base) * 1000, easing: cssEasing(EASINGS.out) }
    old.animate([
      { visibility: 'visible', opacity: 1, transform: 'none' },
      { visibility: 'visible', opacity: 0, transform: `translateX(${-x}px)` },
    ], timing)
    now.animate([{ opacity: 0, transform: `translateX(${x}px)` }, { opacity: 1, transform: 'none' }], timing)
  })

  /** Draws the swipe: the list under the finger, its neighbour beside it, the pill part of the way. */
  const follow = (s: Swipe, rawDx: number) => {
    let dx = Math.max(-s.width, Math.min(s.width, rawDx))
    // Nothing on that side: the list stays put (no rubber band).
    if ((dx < 0 && !s.next) || (dx > 0 && !s.prev)) dx = 0
    s.dx = dx
    const current = pane(tab)
    if (current) current.style.transform = `translateX(${dx}px)`
    for (const [menu, base] of [[s.prev, -s.width], [s.next, s.width]] as const) {
      const el = pane(menu)
      if (!el) continue
      el.style.visibility = 'visible'
      el.style.transform = `translateX(${base + dx}px)`
    }
    const toward = dx < 0 ? s.next : dx > 0 ? s.prev : null
    if (toward) tabsRef.current?.preview(toward, Math.abs(dx) / s.width)
    else tabsRef.current?.release()
  }

  const release = (s: Swipe, cancelled: boolean) => {
    stageRef.current?.removeAttribute('data-swiping')
    const dx = s.dx
    const [t0, x0] = s.samples[0]
    const [t1, x1] = s.samples[s.samples.length - 1]
    const speed = (x1 - x0) / Math.max(1, t1 - t0)
    const target = dx < 0 ? s.next : dx > 0 ? s.prev : null
    const flick = Math.abs(speed) > SWIPE_FLICK_PX_PER_MS && Math.sign(speed) === Math.sign(dx)
    const commit = !cancelled && target !== null && (Math.abs(dx) > s.width * SWIPE_COMMIT_SHARE || flick)
    const reduced = prefersReducedMotion()
    const current = pane(tab)
    const others = [s.prev, s.next].map(pane).filter((el): el is HTMLElement => el !== null)
    const placed = others.map((el) => el.style.transform)
    stopPanes()
    if (reduced || !current || typeof current.animate !== 'function') {
      if (commit && target) {
        selectionHapticFeedback()
        swiped.current = true
        setTab(target)
      } else tabsRef.current?.release()
      return
    }
    const ease = cssEasing(EASINGS.sheet)
    if (commit && target) {
      const dir = dx < 0 ? -1 : 1
      const left = s.width - Math.abs(dx)
      // Keeps the hand's speed: what is left of the width at the release speed.
      const duration = Math.max(SWIPE_MIN_MS, Math.min(SWIPE_MAX_MS, left / Math.max(Math.abs(speed), 1.4)))
      current.animate([
        { visibility: 'visible', transform: `translateX(${dx}px)` },
        { visibility: 'visible', transform: `translateX(${dir * s.width}px)` },
      ], { duration, easing: ease })
      const incoming = pane(target)
      const from = incoming ? placed[others.indexOf(incoming)] : ''
      incoming?.animate([{ visibility: 'visible', transform: from || 'none' }, { visibility: 'visible', transform: 'none' }], { duration, easing: ease })
      selectionHapticFeedback()
      swiped.current = true
      setTab(target)
      return
    }
    const timing = { duration: DURATIONS_S.base * 1000, easing: ease }
    current.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], timing)
    others.forEach((el, index) => {
      const home = pane(s.next) === el ? s.width : -s.width
      el.animate([
        { visibility: 'visible', transform: placed[index] || `translateX(${home}px)` },
        { visibility: 'visible', transform: `translateX(${home}px)` },
      ], timing)
    })
    tabsRef.current?.release()
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (menus.length < 2 || event.button !== 0 || swipe.current) return
    if (event.clientX < SWIPE_EDGE_PX || event.clientX > window.innerWidth - SWIPE_EDGE_PX) return
    swipe.current = {
      pointerId: event.pointerId,
      x0: event.clientX,
      y0: event.clientY,
      state: 'pending',
      width: stageRef.current?.clientWidth ?? 0,
      dx: 0,
      samples: [[event.timeStamp, event.clientX]],
      prev: menus[at - 1] ?? null,
      next: menus[at + 1] ?? null,
    }
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const s = swipe.current
    if (!s || event.pointerId !== s.pointerId) return
    const dx = event.clientX - s.x0
    const dy = event.clientY - s.y0
    if (s.state === 'pending') {
      // Down first: the list scrolls (or the sheet is pulled), not a swipe.
      if (Math.abs(dy) > SWIPE_SLOP_PX && Math.abs(dy) >= Math.abs(dx)) {
        swipe.current = null
        return
      }
      if (Math.abs(dx) < SWIPE_SLOP_PX || Math.abs(dx) <= Math.abs(dy)) return
      s.state = 'drag'
      stopPanes()
      stageRef.current?.setAttribute('data-swiping', '')
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // A synthetic or already-gone pointer: the swipe still follows it without capture.
      }
    }
    s.samples.push([event.timeStamp, event.clientX])
    if (s.samples.length > 6) s.samples.shift()
    follow(s, dx)
  }
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const s = swipe.current
    if (!s || event.pointerId !== s.pointerId) return
    swipe.current = null
    if (s.state !== 'drag') return
    // The click that follows the lift lands on a row: it is not a pick.
    suppressClick.current = true
    window.setTimeout(() => { suppressClick.current = false }, 0)
    release(s, event.type === 'pointercancel')
  }

  const level = settings.thinkingLevel ? thinkingLevelLabel(settings.thinkingLevel) : 'Auto'
  const { model } = settings.model ? splitModelId(settings.model) : { model: 'No model' }
  const tabs: ExpandingTab<RunPickerFocus>[] = menus.map((menu) => (
    menu === 'model' ? { value: menu, name: 'Model', icon: <Cpu />, detail: splitModelTail(model).tail || model }
      : menu === 'thinking' ? { value: menu, name: 'Thinking', icon: <Lightbulb />, detail: level }
        : { value: menu, name: 'Account', icon: <KeyRound />, detail: settings.inUseAccount?.label ?? settings.pinnedAccount?.label ?? 'Choose' }
  ))

  return (
    // One height on every tab, so the sheet never jumps as the lists change.
    <div className="flex h-[min(34rem,72dvh)] flex-col px-2" data-run-sheet="">
      <div
        ref={stageRef}
        className="group/stage relative min-h-0 flex-1 touch-pan-y overflow-hidden select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onClickCapture={(event) => {
          if (!suppressClick.current) return
          suppressClick.current = false
          event.preventDefault()
          event.stopPropagation()
        }}
        onFocusCapture={(event) => { if ((event.target as HTMLElement).matches?.('input[type="search"]')) setSearching(true) }}
        onBlurCapture={(event) => { if ((event.target as HTMLElement).matches?.('input[type="search"]')) setSearching(false) }}
      >
        {menus.map((menu) => {
          const current = menu === tab
          return (
            <div
              key={menu}
              id={idFor(menu).panel}
              role="tabpanel"
              aria-labelledby={menus.length > 1 ? idFor(menu).tab : undefined}
              aria-label={menus.length > 1 ? undefined : 'Model'}
              data-run-pane={menu}
              inert={!current}
              className={cn(
                'absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain touch-pan-y',
                // A row's pressed wash would follow the finger across the lists.
                'group-data-swiping/stage:[&_button]:bg-transparent',
                !current && 'invisible',
              )}
            >
              {menu === 'model' && <RunPicker settings={settings} onDone={onClose} onStep={step} touch />}
              {menu === 'thinking' && <RunThinkingMenu settings={settings} onDone={onClose} onStep={step} touch />}
              {menu === 'account' && <RunAccountMenu settings={settings} onDone={onClose} onStep={step} touch />}
            </div>
          )
        })}
      </div>
      {menus.length > 1 && !searching && (
        <div data-run-sheet-tabs="" className="shrink-0 border-t border-(--color-border-subtle) pt-2 pb-1">
          <ExpandingTabs label="Run settings" value={tab} onChange={setTab} tabs={tabs} idFor={idFor} handleRef={tabsRef} />
        </div>
      )}
    </div>
  )
}
