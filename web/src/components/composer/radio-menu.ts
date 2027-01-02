/**
 * Shared keys for the run chip's radio menus.
 *
 * ↑/↓/Home/End move, Enter or Space picks the focused row, ←/→ and Tab ask
 * the chip to open the neighbouring menu. A phone sheet focuses nothing.
 */
import { useEffect, useRef, type KeyboardEvent } from 'react'

export function useRadioMenu(touch: boolean) {
  const listRef = useRef<HTMLDivElement>(null)
  const radios = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])
  useEffect(() => {
    if (touch) return
    const id = requestAnimationFrame(() => {
      const all = radios()
      ;(all.find((r) => r.getAttribute('aria-checked') === 'true') ?? all[0])?.focus()
    })
    return () => cancelAnimationFrame(id)
  }, [touch])
  return { listRef, radios }
}

/** `tabThrough` lets Tab leave the list (the account menu's Reconnect button). */
export function radioMenuKeyDown(
  event: KeyboardEvent<HTMLElement>,
  radios: HTMLElement[],
  onActivate: (index: number) => void,
  onStep: (dir: -1 | 1) => void,
  tabThrough: boolean,
) {
  if (event.altKey || event.metaKey || event.ctrlKey) return
  const at = radios.indexOf(document.activeElement as HTMLElement)
  const move = (to: number) => {
    event.preventDefault()
    radios[(to + radios.length) % radios.length]?.focus()
  }
  if (event.key === 'ArrowDown') return move(at + 1)
  if (event.key === 'ArrowUp') return move(at < 0 ? radios.length - 1 : at - 1)
  if (event.key === 'Home') return move(0)
  if (event.key === 'End') return move(radios.length - 1)
  if ((event.key === 'Enter' || event.key === ' ') && at >= 0) {
    event.preventDefault()
    onActivate(at)
    return
  }
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft' || event.key === 'Tab') {
    if (tabThrough && event.key === 'Tab' && !event.shiftKey && at >= 0) return
    event.preventDefault()
    onStep(event.key === 'ArrowLeft' || (event.key === 'Tab' && event.shiftKey) ? -1 : 1)
  }
}
