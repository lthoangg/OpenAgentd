/** A need takes the keyboard from the message box, and gives it back when it is answered. */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { mockPlatform } from '@/__tests__/helpers/comp-am/platform'

let mobile = false
mockPlatform(() => ({ isTauri: false, os: 'macos', isMacOverlay: false }))
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => mobile, MOBILE_QUERY: '(max-width: 767px)' }))

const { Composer } = await import('@/components/composer/Composer')
const { NeedFrame } = await import('@/components/composer/NeedFrame')

beforeEach(() => { mobile = false })
afterEach(cleanup)

const need = (id: string) => (
  <NeedFrame key={id} tone="ask" label={`Approval ${id}`} actions={<button type="button">Allow {id}</button>} />
)
const ui = (shown: ReactElement | null) => (
  <>
    <button type="button">Elsewhere</button>
    <Composer onSubmit={() => {}} need={shown} />
  </>
)
const box = () => screen.getByLabelText('Message input')
const card = (id: string) => screen.getByRole('group', { name: `Approval ${id}` })
const focus = (el: HTMLElement) => act(() => { el.focus() })

describe('Composer focus around a need', () => {
  it('moves from the message box to the card, never to its buttons', () => {
    const { rerender } = render(ui(null))
    focus(box())
    rerender(ui(need('a1')))
    expect(document.activeElement).toBe(card('a1'))
  })

  it('leaves focus alone when the user was somewhere else', () => {
    const { rerender } = render(ui(null))
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' })
    focus(elsewhere)
    rerender(ui(need('a1')))
    expect(document.activeElement).toBe(elsewhere)
    rerender(ui(null))
    expect(document.activeElement).toBe(elsewhere)
  })

  it('returns to the message box once the card is answered', () => {
    const { rerender } = render(ui(need('a1')))
    focus(screen.getByRole('button', { name: 'Allow a1' }))
    rerender(ui(null))
    expect(document.activeElement).toBe(box())
  })

  it('moves on to the next card when one replaces another', () => {
    const { rerender } = render(ui(need('a1')))
    focus(screen.getByRole('button', { name: 'Allow a1' }))
    rerender(ui(need('a2')))
    expect(document.activeElement).toBe(card('a2'))
    rerender(ui(null))
    expect(document.activeElement).toBe(box())
  })

  it('stays where the user put it while the same card keeps showing', () => {
    const { rerender } = render(ui(need('a1')))
    focus(card('a1'))
    act(() => { card('a1').blur() })
    rerender(ui(need('a1')))
    expect(document.activeElement).toBe(document.body)
  })

  it('does not reopen a phone keyboard after an answer', () => {
    mobile = true
    const { rerender } = render(ui(null))
    focus(box())
    rerender(ui(need('a1')))
    expect(document.activeElement).toBe(card('a1'))
    rerender(ui(null))
    expect(document.activeElement).not.toBe(box())
  })
})
