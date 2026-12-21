/**
 * AppOverlay on a phone: a full-screen modal is a sheet that rises from the
 * bottom and carries a grabber to pull it back down. So does the command
 * palette, a compact card on a wide screen; the desktop card has none.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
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

/** A one-finger pull through the given heights, starting on ``target``. */
async function pull(target: Element, ys: number[], { restMs = 0 } = {}) {
  const at = (y: number) => [{ clientX: 100, clientY: y, target } as unknown as Touch]
  target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: at(ys[0]) }))
  for (const y of ys.slice(1)) target.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: at(y) }))
  // A finger that rests before it lifts carries no flick.
  if (restMs > 0) await new Promise((resolve) => setTimeout(resolve, restMs))
  target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [] }))
}

function renderSettingsLike() {
  const onClose = mock(() => {})
  render(
    <AppOverlay open onClose={onClose} label="Settings">
      <OverlayHeader title="Settings" onClose={onClose} />
      <div data-testid="list" style={{ overflowY: 'auto', maxHeight: 40 }}>
        <button type="button">Appearance</button>
        <button type="button">Memory</button>
      </div>
    </AppOverlay>,
  )
  return onClose
}

// A full sheet closes the way a bottom sheet does, not only from its 16px grabber.
describe('AppOverlay — pulling the phone sheet closed', () => {
  it('closes on a pull down from its bar', async () => {
    stubMobile(true)
    const onClose = renderSettingsLike()
    await pull(screen.getByRole('heading', { name: 'Settings' }), [100, 110, 180, 260], { restMs: 100 })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes on a pull down from content at its top', async () => {
    stubMobile(true)
    const onClose = renderSettingsLike()
    await pull(screen.getByText('Memory'), [300, 310, 380, 460], { restMs: 100 })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('lets the content scroll back up first when it is scrolled down', async () => {
    stubMobile(true)
    const onClose = renderSettingsLike()
    screen.getByTestId('list').scrollTop = 20
    await pull(screen.getByText('Memory'), [300, 310, 380, 460])
    expect(onClose).not.toHaveBeenCalled()
  })

  it('springs back from a short, slow pull', async () => {
    stubMobile(true)
    const onClose = renderSettingsLike()
    await pull(screen.getByText('Memory'), [300, 310, 330], { restMs: 100 })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('leaves a pull on the desktop card alone', async () => {
    stubMobile(false)
    const onClose = renderSettingsLike()
    await pull(screen.getByText('Memory'), [300, 310, 380, 460])
    expect(onClose).not.toHaveBeenCalled()
  })
})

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
