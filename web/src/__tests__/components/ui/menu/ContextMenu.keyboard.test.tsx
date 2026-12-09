import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'

import { ContextMenu } from '@/components/ui/menu/context-menu'
import { useFakeTimers } from '../../../fake-timers'

afterEach(cleanup)

function Harness({ onRename = () => {} }: { onRename?: () => void }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  return (
    <>
      <button type="button" onContextMenu={(e) => { e.preventDefault(); setAt({ x: 40, y: 60 }) }}>
        Terminal 1
      </button>
      {at && (
        <ContextMenu at={at} label="Actions for Terminal 1" onDismiss={() => setAt(null)}>
          <button type="button" role="menuitem" onClick={() => { setAt(null); onRename() }}>Rename</button>
          <button type="button" role="menuitem" disabled>Duplicate</button>
          <button type="button" role="menuitem">Close</button>
        </ContextMenu>
      )}
    </>
  )
}

function openMenu() {
  const trigger = screen.getByRole('button', { name: 'Terminal 1' })
  trigger.focus()
  fireEvent.contextMenu(trigger)
  return trigger
}

describe('ContextMenu', () => {
  it('focuses the first item and moves with arrows, Home and End, skipping disabled items', () => {
    render(<Harness />)
    openMenu()
    const menu = screen.getByRole('menu', { name: 'Actions for Terminal 1' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Rename' }))

    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Close' }))
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Rename' }))
    fireEvent.keyDown(menu, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Close' }))
    fireEvent.keyDown(menu, { key: 'Home' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Rename' }))
    fireEvent.keyDown(menu, { key: 'End' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Close' }))
  })

  it('closes on Escape and returns focus to the trigger', () => {
    render(<Harness />)
    const trigger = openMenu()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('closes on Tab and on a backdrop click', () => {
    render(<Harness />)
    openMenu()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Tab' })
    expect(screen.queryByRole('menu')).toBeNull()

    openMenu()
    fireEvent.click(screen.getByRole('menu').parentElement!)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('lets an item act and close the menu', () => {
    const onRename = mock(() => {})
    render(<Harness onRename={onRename} />)
    openMenu()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Enter' })
    fireEvent.click(document.activeElement!)
    expect(onRename).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('moves through radio items along with plain items', () => {
    render(
      <ContextMenu at={{ x: 0, y: 0 }} label="Show" onDismiss={() => {}}>
        <button type="button" role="menuitemradio" aria-checked="true">All</button>
        <button type="button" role="menuitemradio" aria-checked="false">Main</button>
        <button type="button" role="menuitem">New worktree</button>
      </ContextMenu>,
    )
    const menu = screen.getByRole('menu', { name: 'Show' })
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'All' }))
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'Main' }))
    fireEvent.keyDown(menu, { key: 'End' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'New worktree' }))
  })

  // DESIGN.md → Motion: menus grow in at ``base`` and fade out at ``fast``,
  // through the same presence motion (Web Animations) as Dropdown and Popover.
  it('grows in, and on an outside click fades out of reach before the caller unmounts it', () => {
    const calls: { el: Element; frames: Keyframe[]; options: KeyframeAnimationOptions }[] = []
    const original = HTMLElement.prototype.animate
    HTMLElement.prototype.animate = function (this: HTMLElement, frames, options) {
      calls.push({ el: this, frames: frames as Keyframe[], options: options as KeyframeAnimationOptions })
      return original.call(this, frames, options)
    }
    const onDismiss = mock(() => {})
    const timers = useFakeTimers()
    try {
      render(
        <ContextMenu at={{ x: 10, y: 10 }} label="Fade" onDismiss={onDismiss}>
          <button type="button" role="menuitem">One</button>
        </ContextMenu>,
      )
      const menu = screen.getByRole('menu', { name: 'Fade' })
      const enter = calls.filter((c) => c.el === menu).at(-1)!
      expect(enter.options.duration).toBe(240)
      expect(enter.options.easing).toBe('cubic-bezier(0.16, 1, 0.3, 1)')
      expect(enter.frames[0]).toEqual({ opacity: 0, transform: 'scale(0.95)' })

      fireEvent.click(menu.parentElement!)
      const exit = calls.filter((c) => c.el === menu).at(-1)!
      expect(exit.options.duration).toBe(150)
      expect(exit.options.fill).toBe('forwards')
      expect(menu.inert).toBe(true)
      expect(onDismiss).not.toHaveBeenCalled()
      act(() => timers.tick(200))
      expect(onDismiss).toHaveBeenCalledTimes(1)
    } finally {
      timers.restore()
      HTMLElement.prototype.animate = original
    }
  })

  it('closes at once from the keyboard, so the next key lands where it should', () => {
    const onDismiss = mock(() => {})
    render(
      <ContextMenu at={{ x: 10, y: 10 }} label="Keys" onDismiss={onDismiss}>
        <button type="button" role="menuitem">One</button>
      </ContextMenu>,
    )
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Keys' }), { key: 'Escape' })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
