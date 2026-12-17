import { afterEach, describe, expect, it } from 'bun:test'
import { act, cleanup, render, screen } from '@testing-library/react'

import { restoreNavigatorOS, setNavigatorOS } from '@/__tests__/helpers/navigator-os'
import { useShortcutHint, useShortcutLabel } from '@/lib/keyboard/hooks'
import { applyUserShortcuts } from '@/lib/keyboard/keymap'

afterEach(() => {
  cleanup()
  restoreNavigatorOS()
  act(() => applyUserShortcuts([]))
})

function CloseTabLabel() {
  const shortcut = useShortcutLabel()
  return <span data-testid="label">{shortcut('closeTab')}</span>
}

function CloseTabHint() {
  const shortcut = useShortcutHint()
  const hint = shortcut('closeTab')
  return <span data-testid="hint" data-aria={hint.aria}>{hint.label}</span>
}

describe('useShortcutLabel', () => {
  it('follows a rebind: the label changes without the component being re-keyed', () => {
    setNavigatorOS('macos')
    render(<CloseTabLabel />)
    expect(screen.getByTestId('label').textContent).toBe('⌘W')

    act(() => applyUserShortcuts([{ command: 'app.closeTab', key: 'Mod+Shift+K' }]))
    expect(screen.getByTestId('label').textContent).toBe('⌘⇧K')

    act(() => applyUserShortcuts([]))
    expect(screen.getByTestId('label').textContent).toBe('⌘W')
  })

  it('spells the label for the platform', () => {
    setNavigatorOS('linux')
    render(<CloseTabLabel />)
    expect(screen.getByTestId('label').textContent).toBe('Ctrl+W')
  })
})

describe('useShortcutHint', () => {
  it('follows a rebind in label and aria value, and drops the aria value when unbound', () => {
    setNavigatorOS('macos')
    render(<CloseTabHint />)
    const hint = screen.getByTestId('hint')
    expect([hint.textContent, hint.getAttribute('data-aria')]).toEqual(['⌘W', 'Meta+W'])

    act(() => applyUserShortcuts([{ command: 'app.closeTab', key: 'Mod+Shift+K' }]))
    expect([hint.textContent, hint.getAttribute('data-aria')]).toEqual(['⌘⇧K', 'Meta+Shift+K'])

    act(() => applyUserShortcuts([{ command: 'app.closeTab', key: null }]))
    expect([hint.textContent, hint.getAttribute('data-aria')]).toEqual(['', null])
  })

  it('spells the aria value for the platform', () => {
    setNavigatorOS('linux')
    render(<CloseTabHint />)
    expect(screen.getByTestId('hint').getAttribute('data-aria')).toBe('Control+W')
  })
})
