import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen, waitForElementToBeRemoved } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
const originalScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')

afterEach(() => {
  cleanup()
  if (originalOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth)
  if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight)
  if (originalScrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', originalScrollHeight)
})

describe('Dropdown — alignment', () => {
  it('lines the panel up with the end of the trigger when aligned to the end', async () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 200 })
    render(
      <Dropdown trigger="More" aria-label="More" align="end">
        <DropdownItem>One</DropdownItem>
      </Dropdown>,
    )
    const trigger = screen.getByRole('button', { name: 'More' })
    trigger.getBoundingClientRect = () => ({
      top: 100, bottom: 128, left: 500, right: 528, width: 28, height: 28, x: 500, y: 100, toJSON: () => ({}),
    })

    await userEvent.click(trigger)

    expect(screen.getByRole('menu').style.left).toBe('328px')
  })

  it('gives an icon button no side padding, which cut a dot off its ⋯', () => {
    render(
      <Dropdown bare trigger="⋯" aria-label="More" className="size-8">
        <DropdownItem>One</DropdownItem>
      </Dropdown>,
    )
    const trigger = screen.getByRole('button', { name: 'More' })
    expect(trigger.className).toBe('size-8')
    expect(screen.getByText('⋯').className).toContain('justify-center')
  })

  it('caps height to the larger side of the viewport and scrolls long option lists', async () => {
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 1200 })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 1200 })
    const options = Array.from({ length: 40 }, (_, i) => `Theme ${i + 1}`)
    render(
      <Dropdown trigger="Paper" aria-label="Light theme" value="Theme 1" onValueChange={() => {}}>
        {options.map((name) => (
          <DropdownItem key={name} value={name}>{name}</DropdownItem>
        ))}
      </Dropdown>,
    )
    const trigger = screen.getByRole('button', { name: 'Light theme' })
    // Trigger sits in the upper half: more room below than above, so keep it below and clamp maxHeight.
    trigger.getBoundingClientRect = () => ({
      top: 200, bottom: 228, left: 400, right: 560, width: 160, height: 28, x: 400, y: 200, toJSON: () => ({}),
    })

    await userEvent.click(trigger)
    const list = screen.getByRole('listbox')
    expect(list.className).toContain('overflow-y-auto')
    expect(list.style.top).toBe('232px')
    expect(parseFloat(list.style.maxHeight)).toBe(Math.floor(window.innerHeight - 228 - 4 - 8))
    // Rows keep shrink-0 so flex-col never squishes them inside the max-height scroll container.
    expect(screen.getByRole('option', { name: 'Theme 1' }).className).toContain('shrink-0')
  })

  it('flips upward without going off-screen when a long list opens near the bottom', async () => {
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 1200 })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 1200 })
    render(
      <Dropdown trigger="Paper" aria-label="Dark theme" value="a" onValueChange={() => {}}>
        <DropdownItem value="a">A</DropdownItem>
        <DropdownItem value="b">B</DropdownItem>
      </Dropdown>,
    )
    const trigger = screen.getByRole('button', { name: 'Dark theme' })
    const top = window.innerHeight - 80
    trigger.getBoundingClientRect = () => ({
      top, bottom: top + 28, left: 400, right: 560, width: 160, height: 28, x: 400, y: top, toJSON: () => ({}),
    })

    await userEvent.click(trigger)
    const list = screen.getByRole('listbox')
    expect(parseFloat(list.style.top)).toBeGreaterThanOrEqual(8)
    expect(parseFloat(list.style.maxHeight)).toBe(Math.floor(top - 4 - 8))
  })
})

/**
 * Floating panels are placed after they mount and measure themselves. A
 * transition duration on the panel (Tailwind's ``duration-*`` sets one, and
 * ``transition-property`` defaults to ``all``) slides it from its first spot
 * into place, so only the entrance animation may carry a duration.
 */
describe('floating panels — entrance', () => {
  const TRANSITION_DURATION = /(^|\s)duration-/

  function placeTrigger(trigger: HTMLElement, top: number) {
    trigger.getBoundingClientRect = () => ({
      top, bottom: top + 28, left: 500, right: 528, width: 28, height: 28, x: 500, y: top, toJSON: () => ({}),
    })
  }

  it('grows a dropdown out of the corner at its trigger instead of sliding it into place', async () => {
    render(
      <>
        <Dropdown trigger="Up" aria-label="Up" align="end">
          <DropdownItem>One</DropdownItem>
        </Dropdown>
        <Dropdown trigger="Down" aria-label="Down">
          <DropdownItem>Two</DropdownItem>
        </Dropdown>
      </>,
    )
    // At the window's bottom edge, so this one opens upward.
    placeTrigger(screen.getByRole('button', { name: 'Up' }), window.innerHeight - 28)
    placeTrigger(screen.getByRole('button', { name: 'Down' }), 100)

    await userEvent.click(screen.getByRole('button', { name: 'Up' }))
    const up = screen.getByRole('menu')
    expect(up.className).not.toMatch(TRANSITION_DURATION)
    expect(up.className).toMatch(/(^|\s)origin-bottom-right(\s|$)/)

    await userEvent.click(screen.getByRole('button', { name: 'Down' }))
    const down = screen.getAllByRole('menu').find((menu) => menu.textContent === 'Two')!
    expect(down.className).toMatch(/(^|\s)origin-top-left(\s|$)/)
  })

  it('fades a popover in without sliding it into place', async () => {
    render(
      <Popover>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent>Details</PopoverContent>
      </Popover>,
    )

    await userEvent.click(screen.getByRole('button', { name: 'Open' }))

    const content = document.querySelector<HTMLElement>('[data-slot="popover-content"]')!
    expect(content.className).not.toMatch(TRANSITION_DURATION)
  })
})

/**
 * DESIGN.md → Motion: dropdowns and popovers grow in at ``base`` (240ms) on
 * the ``ease-out`` curve and leave at ``fast`` (150ms), staying mounted until
 * the exit ends. The motion runs through the Web Animations API
 * (usePresenceMotion), so the calls are what we can observe.
 */
describe('floating panels — motion tokens', () => {
  /** The 150ms exit, less room for timer rounding. Measured from its start, so a slow machine cannot fail it. */
  const EXIT_MS = 140
  type Call = { el: Element; frames: Keyframe[]; options: KeyframeAnimationOptions; at: number }
  function recordAnimations() {
    const calls: Call[] = []
    const original = HTMLElement.prototype.animate
    HTMLElement.prototype.animate = function (this: HTMLElement, frames, options) {
      calls.push({ el: this, frames: frames as Keyframe[], options: options as KeyframeAnimationOptions, at: performance.now() })
      return original.call(this, frames, options)
    }
    return { calls, restore: () => { HTMLElement.prototype.animate = original } }
  }

  it('opens a dropdown at the base duration and closes it at the fast one', async () => {
    const rec = recordAnimations()
    try {
      render(
        <Dropdown trigger="More" aria-label="More">
          <DropdownItem>One</DropdownItem>
        </Dropdown>,
      )
      await userEvent.click(screen.getByRole('button', { name: 'More' }))
      const panel = screen.getByRole('menu')
      const enter = rec.calls.filter((c) => c.el === panel).at(-1)!
      expect(enter.options.duration).toBe(240)
      expect(enter.options.easing).toBe('cubic-bezier(0.16, 1, 0.3, 1)')
      expect(enter.frames[0]).toEqual({ opacity: 0, transform: 'scale(0.95)' })

      await userEvent.keyboard('{Escape}')
      const exit = rec.calls.filter((c) => c.el === panel).at(-1)!
      expect(exit.options.duration).toBe(150)
      expect(exit.options.fill).toBe('forwards')

      await waitForElementToBeRemoved(() => screen.queryByRole('menu'))
      expect(performance.now() - exit.at).toBeGreaterThan(EXIT_MS)
    } finally {
      rec.restore()
    }
  })

  it('opens a popover at the base duration and closes it at the fast one', async () => {
    const rec = recordAnimations()
    try {
      render(
        <Popover>
          <PopoverTrigger>Open</PopoverTrigger>
          <PopoverContent>Details</PopoverContent>
        </Popover>,
      )
      const content = () => document.querySelector<HTMLElement>('[data-slot="popover-content"]')

      await userEvent.click(screen.getByRole('button', { name: 'Open' }))
      const enter = rec.calls.filter((c) => c.el === content()).at(-1)!
      expect(enter.options.duration).toBe(240)
      expect(content()!.className).toMatch(/(^|\s)origin-top(\s|$)/)

      await userEvent.keyboard('{Escape}')
      const exit = rec.calls.filter((c) => c.el === content()).at(-1)!
      expect(exit.options.duration).toBe(150)
      await waitForElementToBeRemoved(content)
      expect(performance.now() - exit.at).toBeGreaterThan(EXIT_MS)
    } finally {
      rec.restore()
    }
  })
})
