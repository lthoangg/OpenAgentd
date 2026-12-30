/**
 * General lists Desktop app in every desktop app, Linux included (it has
 * Startup), and nowhere else.
 */
import { describe, expect, it, mock } from 'bun:test'
import { renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

let shell = true

mock.module('@/lib/desktop-shell', () => ({ isDesktopShell: () => shell }))

const { useVisibleSettingsSections } = await import('@/components/settings/useVisibleSections')

function generalRows(): string[] {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  const { result } = renderHook(() => useVisibleSettingsSections(), { wrapper })
  return result.current.filter((s) => s.group === 'general').map((s) => s.label)
}

describe('the Desktop app page', () => {
  it('is listed under General in the desktop app', () => {
    shell = true
    expect(generalRows()).toEqual(['Appearance', 'Session view', 'Voice', 'Desktop app'])
  })

  it('is not listed in a browser', () => {
    shell = false
    expect(generalRows()).toEqual(['Appearance', 'Session view', 'Voice'])
  })
})
