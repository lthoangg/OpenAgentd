/**
 * Palette Switch tab… (no key; ⌘T is New tab): the canvas's open tabs, as the dock publishes them.
 */
import { describe, expect, it, mock } from 'bun:test'
import { buildDockTabCommands, SWITCH_TAB_COMMAND_ID } from '@/components/AgentChatView/paletteDockTabCommands'
import { REVIEW_TAB, type DockTab } from '@/components/WorkspacePanel/dock-tabs'

const file: DockTab = {
  id: 'file:src/app.ts',
  type: 'file',
  title: 'app.ts',
  file: { path: 'src/app.ts', name: 'app.ts', size: 1, mtime: 0, mime: 'text/plain' },
}
const terminal: DockTab = { id: 'terminal:t1', type: 'terminal', title: 'zsh', termId: 't1' }

describe('buildDockTabCommands', () => {
  it('lists the open tabs in strip order on one page, marking the current one', () => {
    const [root] = buildDockTabCommands(
      { tabs: [REVIEW_TAB, file, terminal], activeId: file.id, activate: () => {} },
      { pick: () => {} },
    )
    expect(root.id).toBe(SWITCH_TAB_COMMAND_ID)
    expect(root.shortcut).toBeUndefined()
    expect(root.page?.commands.map((c) => [c.label, c.description])).toEqual([
      ['Changes', undefined],
      ['app.ts', 'Current tab · src/app.ts'],
      ['zsh', 'Terminal'],
    ])
  })

  it('picks the tab by its dock id', () => {
    const pick = mock(() => {})
    const [root] = buildDockTabCommands({ tabs: [file, terminal], activeId: file.id, activate: () => {} }, { pick })
    root.page?.commands[1].action()
    expect(pick).toHaveBeenCalledWith('terminal:t1')
  })

  it('says so when the canvas has no tabs', () => {
    const [root] = buildDockTabCommands(null, { pick: () => {} })
    expect(root.page?.commands).toEqual([])
    expect(root.page?.empty).toBe('No tabs open in the canvas')
  })
})
