import { afterEach, describe, expect, it } from 'bun:test'
import { act, cleanup, render, screen } from '@testing-library/react'

import { restoreNavigatorOS, setNavigatorOS } from '@/__tests__/helpers/navigator-os'
import { useShortcutLabel } from '@/lib/keyboard/hooks'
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
