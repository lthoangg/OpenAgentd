/**
 * A form dialog that asks for it (``sheet``) is a bottom sheet on a phone,
 * above the keyboard, with Cancel · title · Create in a bar at its top and
 * no ×. Elsewhere it is the usual card.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { fakeMatchMedia } from '@/__tests__/helpers/comp-nz/module-stubs'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

const realMatchMedia = window.matchMedia

function setDevice({ touch, narrow }: { touch: boolean; narrow: boolean }) {
  window.matchMedia = fakeMatchMedia((query) => (query.includes('pointer: coarse') && touch) || (query.includes('max-width') && narrow))
}

afterEach(() => {
  cleanup()
  window.matchMedia = realMatchMedia
})

const panel = () => document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!
const footer = () => document.querySelector<HTMLElement>('[data-slot="dialog-footer"]')!

function newAgent() {
  return render(
    <Dialog open onOpenChange={() => {}}>
      <DialogContent size="md" sheet>
        <DialogHeader>
          <DialogTitle>New agent</DialogTitle>
          <DialogDescription>Lowercase letters, digits and -.</DialogDescription>
        </DialogHeader>
        <input aria-label="Agent name" />
        <DialogFooter>
          <Button type="button">Cancel</Button>
          <Button type="submit" variant="primary">Create</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>,
  )
}

describe('DialogContent sheet', () => {
  it('is a bottom sheet on a phone, sitting on the keyboard, with no ×', () => {
    setDevice({ touch: true, narrow: true })
    newAgent()
    expect(panel()).toHaveAttribute('data-dialog-sheet')
    // Not the centred card's keyboard rule (index.css): the sheet places itself.
    expect(panel()).not.toHaveAttribute('data-dialog-content')
    expect(panel().className).toContain('top-[calc(var(--app-vt,0px)+var(--app-vh,100svh))]')
    expect(panel().className).toContain('-translate-y-full')
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
  })

  it('puts Cancel, the title and Create in one bar at the top', () => {
    setDevice({ touch: true, narrow: true })
    newAgent()
    expect(footer()).toHaveAttribute('data-button-style', 'sheet-bar')
    expect(footer().className).toContain('absolute inset-x-0 top-0')
    expect(screen.getByRole('heading', { name: 'New agent' }).className).toContain('absolute inset-x-0 top-0 h-11')
    expect(Array.from(footer().querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Cancel', 'Create'])
  })

  it('stays the centred card on a desktop', () => {
    setDevice({ touch: false, narrow: false })
    newAgent()
    expect(panel()).not.toHaveAttribute('data-dialog-sheet')
    expect(panel()).toHaveAttribute('data-dialog-content')
    expect(footer()).not.toHaveAttribute('data-button-style', 'sheet-bar')
  })
})
