/**
 * A popover that is closing still plays its exit animation, so its content is
 * mounted for a moment. Content that focuses a field on the next frame (the
 * run menus focus their search or first row) then took focus back from the
 * control Escape had just returned it to, and the unmount left it on <body>.
 * A closing popover is inert: it cannot take focus.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { act, cleanup, render } from '@testing-library/react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

afterEach(cleanup)

function Harness({ open }: { open: boolean }) {
  return (
    <Popover open={open}>
      <PopoverTrigger>Open</PopoverTrigger>
      <PopoverContent aria-label="Picker">
        <input aria-label="Search" />
      </PopoverContent>
    </Popover>
  )
}

const content = () => document.querySelector<HTMLElement>('[data-slot="popover-content"]')

describe('PopoverContent while it closes', () => {
  it('is inert from the moment it closes, and not while it is open', async () => {
    const { rerender } = render(<Harness open />)
    expect(content()).not.toBeNull()
    expect(content()?.hasAttribute('inert')).toBe(false)

    await act(async () => rerender(<Harness open={false} />))

    // Still mounted for the exit animation, and no longer focusable.
    expect(content()).not.toBeNull()
    expect(content()?.hasAttribute('inert')).toBe(true)
  })
})
