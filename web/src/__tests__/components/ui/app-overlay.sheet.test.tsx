/**
 * AppOverlay on a phone: a full-screen modal is a sheet that rises from the
 * bottom and carries a grabber to pull it back down. So does the command
 * palette, a compact card on a wide screen; the desktop card has none.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { fakeMatchMedia } from '@/__tests__/helpers/comp-nz/module-stubs'
import { cleanup, render, screen } from '@testing-library/react'
import { AppOverlay, OverlayHeader } from '@/components/ui/app-overlay'

const originalMatchMedia = window.matchMedia

function stubMobile(matches: boolean) {
  window.matchMedia = fakeMatchMedia((query) => query.includes('max-width') || query.includes('pointer: coarse') || query.includes('hover: none') ? matches : false)
}

afterEach(() => {
  cleanup()
  window.matchMedia = originalMatchMedia
})

const grabber = () => document.querySelector('[data-slot="sheet-grabber"]')

describe('AppOverlay — phone sheet', () => {
  it('gives a phone modal a grabber to pull it down', () => {
    stubMobile(true)
    render(<AppOverlay open onClose={() => {}} label="Scheduled tasks"><p>Body</p></AppOverlay>)
    expect(grabber()).not.toBeNull()
    expect(grabber()?.getAttribute('aria-hidden')).toBe('true')
  })

  it('keeps the desktop card without a grabber', () => {
    stubMobile(false)
    render(<AppOverlay open onClose={() => {}} label="Scheduled tasks"><p>Body</p></AppOverlay>)
    expect(grabber()).toBeNull()
  })

  it('makes the palette a sheet on a phone, never a card floating under the header', () => {
    stubMobile(true)
    render(<AppOverlay open onClose={() => {}} label="Command palette" variant="palette"><p>Body</p></AppOverlay>)
    expect(grabber()).not.toBeNull()
    expect(screen.getByRole('dialog').className).toContain('app-overlay-modal')
  })

  it('keeps the palette a card on a wide screen', () => {
    stubMobile(false)
    render(<AppOverlay open onClose={() => {}} label="Command palette" variant="palette"><p>Body</p></AppOverlay>)
    expect(grabber()).toBeNull()
    expect(screen.getByRole('dialog').className).toContain('app-overlay-palette')
  })

  it("draws Done's focus ring inside it, so the ring stays on the sheet at the screen's edge", () => {
    stubMobile(true)
    render(<AppOverlay open onClose={() => {}} label="Keyboard shortcuts"><OverlayHeader title="Keyboard shortcuts" onClose={() => {}} /></AppOverlay>)
    const done = document.querySelector('[data-sheet-done]') as HTMLElement
    expect(done).not.toBeNull()
    expect(done.className).toContain('focus-visible:-outline-offset-2')
  })
})
