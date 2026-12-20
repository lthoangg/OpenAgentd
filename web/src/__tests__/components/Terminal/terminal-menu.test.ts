import { describe, expect, it } from 'bun:test'

import { terminalMenuItems, touchBarItems, touchMoreItems } from '@/components/Terminal/terminal-menu'

describe('touch menus', () => {
  it('the bar over a selection is Copy, Paste and Add to chat; over a blank cell, Paste and Select all', () => {
    expect(touchBarItems(true).map((item) => item.label)).toEqual(['Copy', 'Paste', 'Add to chat'])
    expect(touchBarItems(false).map((item) => item.label)).toEqual(['Paste', 'Select all'])
  })

  it("the bar's ⋯ has the rest, with the line field switch worded for its state", () => {
    expect(touchMoreItems(false).map((item) => item.label)).toEqual(['Paste', 'Find', 'Select all', 'Larger text', 'Smaller text', 'Clear'])
    expect(touchMoreItems(true).map((item) => item.label)).toContain('Text size from Settings')
    expect(touchMoreItems(false).filter((item) => item.keepOpen).map((item) => item.action)).toEqual(['text-larger', 'text-smaller'])
  })
})

describe('terminalMenuItems (pointer)', () => {
  it('has the full menu without Select text', () => {
    const items = terminalMenuItems({ hasSelection: true, os: 'macos' })
    expect(items.map((item) => item.action)).toEqual(['copy', 'paste', 'select-all', 'find', 'add-to-chat', 'clear'])
  })

  it('spells the terminal keys for the platform', () => {
    const keysOf = (os: 'macos' | 'windows') =>
      Object.fromEntries(terminalMenuItems({ hasSelection: true, os }).map((item) => [item.action, item.keys]))
    expect(keysOf('macos')).toMatchObject({ copy: '⌘C', paste: '⌘V', find: '⌘F', 'add-to-chat': '⌘L' })
    // Plain Ctrl+C/V/F stay with the shell elsewhere.
    expect(keysOf('windows')).toMatchObject({ copy: 'Ctrl+Shift+C', paste: 'Ctrl+Shift+V', find: 'Ctrl+Shift+F', 'add-to-chat': 'Ctrl+L' })
  })

  it('disables Copy and Add to chat without a selection', () => {
    const disabled = terminalMenuItems({ hasSelection: false, os: 'linux' })
      .filter((item) => item.disabled)
      .map((item) => item.action)
    expect(disabled).toEqual(['copy', 'add-to-chat'])
  })
})
