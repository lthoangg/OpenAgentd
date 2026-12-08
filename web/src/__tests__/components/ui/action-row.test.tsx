/**
 * Commit and cancel buttons outside a dialog (an inline form, the settings
 * save bar) follow the same OS order as DialogFooter (rulebook → Overlays &
 * Dialogs): written Cancel first, shown Cancel first on macOS and Linux and
 * the action first on Windows.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

import { ActionRow } from '@/components/ui/action-row'

afterEach(() => {
  cleanup()
  delete (navigator as unknown as Record<string, unknown>).platform
})

function setPlatform(value: string) {
  Object.defineProperty(navigator, 'platform', { value, configurable: true })
}

function renderRow(align?: 'start' | 'end') {
  render(
    <ActionRow align={align} data-testid="row">
      <button type="button">Cancel</button>
      <button type="button">Continue</button>
    </ActionRow>,
  )
  return screen.getByTestId('row')
}

describe('ActionRow', () => {
  it('shows Cancel before the action on macOS, at the start of the line', () => {
    setPlatform('MacIntel')
    const row = renderRow()
    expect(row.dataset.buttonOrder).toBe('cancel-first')
    expect(row.className).not.toContain('flex-row-reverse')
    expect(row.className).toContain('justify-start')
  })

  it('shows the action first on Windows, still at the start of the line', () => {
    setPlatform('Win32')
    const row = renderRow()
    expect(row.dataset.buttonOrder).toBe('primary-first')
    expect(row.className).toContain('flex-row-reverse')
    // Reversed, the main axis starts at the right: justify-end keeps it left.
    expect(row.className).toContain('justify-end')
  })

  it('sits at the end of the line when asked, on either order', () => {
    setPlatform('MacIntel')
    expect(renderRow('end').className).toContain('justify-end')
    cleanup()
    setPlatform('Win32')
    expect(renderRow('end').className).toContain('justify-start')
  })
})
