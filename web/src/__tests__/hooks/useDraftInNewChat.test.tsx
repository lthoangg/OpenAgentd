/**
 * Settings hands the user to a new chat: it closes first, opens a draft in the
 * last workspace (else Chat), and then does what the caller asked there.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { renderHook } from '@testing-library/react'

const navigate = mock((_args: unknown) => Promise.resolve())
mock.module('@tanstack/react-router', () => ({ useNavigate: () => navigate }))
let chat: { path: string } | null = { path: '/chat' }
mock.module('@/queries/useChatWorkspace', () => ({ useChatWorkspace: () => chat }))

import { useDraftInNewChat, useOnboardInNewChat } from '@/hooks/useDraftInNewChat'
import { useOnboardStore } from '@/stores/useOnboardStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { saveLastWorkspace } from '@/utils/workspace'

beforeEach(() => {
  useSettingsStore.setState({ open: true, section: 'memory', dirtyDrafts: {}, pendingNavigation: null })
  useOnboardStore.setState({ open: false })
})

afterEach(() => {
  navigate.mockClear()
  chat = { path: '/chat' }
  useSettingsStore.setState({ open: false })
  useOnboardStore.setState({ open: false })
})

describe('useOnboardInNewChat', () => {
  it('closes Settings, opens a draft in Chat and opens the form', () => {
    const { result } = renderHook(() => useOnboardInNewChat())
    result.current()
    expect(useSettingsStore.getState().open).toBe(false)
    expect(navigate).toHaveBeenCalledWith({ to: '/', search: { workspace: '/chat' }, replace: false })
    expect(useOnboardStore.getState().open).toBe(true)
  })

  it('opens the draft in the workspace last used', () => {
    saveLastWorkspace('/work/app')
    const { result } = renderHook(() => useOnboardInNewChat())
    result.current()
    expect(navigate).toHaveBeenCalledWith({ to: '/', search: { workspace: '/work/app' }, replace: false })
    localStorage.clear()
  })

  it('leaves everything as it is while Settings asks about unsaved edits', () => {
    useSettingsStore.setState({ dirtyDrafts: { memory: true } })
    const { result } = renderHook(() => useOnboardInNewChat())
    result.current()
    expect(useSettingsStore.getState().open).toBe(true)
    expect(navigate).not.toHaveBeenCalled()
    expect(useOnboardStore.getState().open).toBe(false)
  })
})

describe('useDraftInNewChat', () => {
  it('closes Settings and opens a draft in Chat', () => {
    const { result } = renderHook(() => useDraftInNewChat())
    result.current('hello')
    expect(useSettingsStore.getState().open).toBe(false)
    expect(navigate).toHaveBeenCalledWith({ to: '/', search: { workspace: '/chat' }, replace: false })
  })
})
