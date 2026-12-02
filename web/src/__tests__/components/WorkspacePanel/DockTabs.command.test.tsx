/**
 * Command tabs: a request from the transcript opens the command's output as
 * a tab and the dock, asking again focuses the same tab, and each command
 * gets its own.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, renderHook } from '@testing-library/react'
import { _resetTerminalStoreForTests } from '@/stores/useTerminalStore'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import { useDockTabs } from '@/components/WorkspacePanel/useDockTabs'
import { commandTabId, dockTabLabel, dockTabTooltip } from '@/components/WorkspacePanel/dock-tabs'
import { commandTabHandledKey, useCommandTabStore } from '@/stores/useCommandTabStore'
import { openCommandOutput } from '@/components/WorkspacePanel/open-command-output'
import { APP_EVENTS } from '@/lib/app-events'

beforeEach(() => {
  _resetKeyboardForTests()
  _resetTerminalStoreForTests()
  useCommandTabStore.setState({ request: null })
  commandTabHandledKey.current = 0
})
afterEach(cleanup)

const renderTabs = () => renderHook(() => useDockTabs({ workspace: '/w', noGit: false, terminalOpenKey: 0, viewRequest: null }))

describe('dock command tabs', () => {
  it('opens the command as the active tab and asks for the Review panel', () => {
    let opened = 0
    const onOpen = () => { opened += 1 }
    window.addEventListener(APP_EVENTS.openReviewPanel, onOpen)
    const { result } = renderTabs()
    act(() => openCommandOutput({ sessionId: 's1', number: 2, title: 'Dev server' }))
    window.removeEventListener(APP_EVENTS.openReviewPanel, onOpen)

    expect(opened).toBe(1)
    const tab = result.current.activeTab!
    expect(tab).toEqual({ id: commandTabId('s1', 2), type: 'command', title: 'Dev server', sessionId: 's1', number: 2 })
    expect(dockTabLabel(tab)).toBe('Command 2: Dev server')
    expect(dockTabTooltip(tab)).toBe('Dev server (background command 2)')
  })

  it('focuses the open tab when the same command is asked for again', () => {
    const { result } = renderTabs()
    act(() => openCommandOutput({ sessionId: 's1', number: 2, title: 'Dev server' }))
    act(() => openCommandOutput({ sessionId: 's1', number: 3, title: '' }))
    act(() => openCommandOutput({ sessionId: 's1', number: 2, title: 'Dev server' }))
    expect(result.current.visibleTabs.map((t) => [t.id, t.title])).toEqual([[commandTabId('s1', 2), 'Dev server'], [commandTabId('s1', 3), 'Command 3']])
    expect(result.current.activeTabId).toBe(commandTabId('s1', 2))
  })
})
