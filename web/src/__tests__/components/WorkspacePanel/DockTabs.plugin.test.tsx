/**
 * Plugin panel tabs: a request (the palette, a plugin command) opens the
 * panel's tab once, asking again focuses it, and a dock that mounts after
 * the request still opens it, but only once.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, renderHook } from '@testing-library/react'
import { _resetTerminalStoreForTests } from '@/stores/useTerminalStore'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import { useDockTabs } from '@/components/WorkspacePanel/useDockTabs'
import { dockTabLabel, dockTabTooltip, pluginTabId } from '@/components/WorkspacePanel/dock-tabs'
import { pluginPanelHandledKey, usePluginPanelStore } from '@/stores/usePluginPanelStore'
import { openPluginPanel as requestPluginPanel } from '@/components/plugins/open-plugin-panel'
import { APP_EVENTS } from '@/lib/app-events'

const NOTES = { plugin: 'release-notes', panel: 'notes', title: 'Release notes', icon: 'scroll-text' }

beforeEach(() => {
  _resetKeyboardForTests()
  _resetTerminalStoreForTests()
  usePluginPanelStore.setState({ request: null })
  pluginPanelHandledKey.current = 0
})
afterEach(cleanup)

const renderTabs = () => renderHook(() => useDockTabs({ workspace: '/w', noGit: false, terminalOpenKey: 0, viewRequest: null }))

describe('dock plugin panel tabs', () => {
  it('opens the panel as the active tab and asks for the Review panel', () => {
    let opened = 0
    const onOpen = () => { opened += 1 }
    window.addEventListener(APP_EVENTS.openReviewPanel, onOpen)
    const { result } = renderTabs()
    act(() => requestPluginPanel(NOTES))
    window.removeEventListener(APP_EVENTS.openReviewPanel, onOpen)

    expect(opened).toBe(1)
    const tab = result.current.activeTab!
    expect(tab).toEqual({ id: pluginTabId('release-notes', 'notes'), type: 'plugin', title: 'Release notes', plugin: 'release-notes', panel: 'notes', icon: 'scroll-text' })
    expect(dockTabLabel(tab)).toBe('Release notes (plugin release-notes)')
    expect(dockTabTooltip(tab)).toBe('Release notes, from the plugin release-notes')
  })

  it('focuses the open tab when the panel is asked for again', () => {
    const { result } = renderTabs()
    act(() => requestPluginPanel(NOTES))
    act(() => requestPluginPanel({ ...NOTES, panel: 'other', title: 'Other' }))
    act(() => requestPluginPanel(NOTES))
    expect(result.current.visibleTabs.map((t) => t.id)).toEqual([pluginTabId('release-notes', 'notes'), pluginTabId('release-notes', 'other')])
    expect(result.current.activeTabId).toBe(pluginTabId('release-notes', 'notes'))
  })

  it('opens a request made before the dock mounted, once', () => {
    requestPluginPanel(NOTES)
    const first = renderTabs()
    expect(first.result.current.activeTabId).toBe(pluginTabId('release-notes', 'notes'))
    first.unmount()
    const again = renderTabs()
    expect(again.result.current.visibleTabs.filter((t) => t.type === 'plugin').length).toBeLessThanOrEqual(1)
    expect(pluginPanelHandledKey.current).toBe(1)
  })
})
