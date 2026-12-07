/**
 * Rendering `useOverlayState` the way its tests do: inside a fresh query
 * client, with desktop args for a workspace. The hook is passed in, so a test
 * that imports it after its own `mock.module` calls keeps that order.
 */
import { mock } from 'bun:test'
import type React from 'react'
import { renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { UseOverlayStateArgs, useOverlayState } from '@/components/AgentChatView/useOverlayState'
import { useUIStore } from '@/stores/useUIStore'

export function queryWrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
}

/** Desktop, a workspace, and a scheduler toggle that toggles the UI store. */
export function renderOverlayWith(hook: typeof useOverlayState, overrides: Partial<UseOverlayStateArgs> = {}) {
  const args: UseOverlayStateArgs = {
    isMobile: false,
    workspace: '/repo/project',
    toggleScheduler: mock(() => useUIStore.getState().toggleScheduler()),
    toggleRunPicker: mock(() => {}),
    togglePalette: mock(() => {}),
    toggleQuickOpen: mock(() => {}),
    ...overrides,
  }
  return { args, ...renderHook(() => hook(args), { wrapper: queryWrapper }) }
}
