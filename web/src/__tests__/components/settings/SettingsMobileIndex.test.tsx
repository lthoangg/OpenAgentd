/**
 * The phone landing view of Settings: every visible section, grouped.
 */
import '@testing-library/jest-dom'

import { afterEach, describe, expect, it } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { fakeMatchMedia } from '@/__tests__/helpers/comp-nz/module-stubs'
import { _resetHardwareKeyboard } from '@/hooks/use-hardware-keyboard'
import userEvent from '@testing-library/user-event'

import { queryKeys } from '@/queries'
import type { SettingsSection } from '@/stores/useSettingsStore'
import { SETTINGS_GROUPS, SETTINGS_SECTIONS } from '@/components/settings/sections'
import { SettingsMobileIndex } from '@/components/settings/SettingsMobileIndex'
import type { SettingsHit } from '@/components/settings/settings-index'

const originalFetch = globalThis.fetch

function renderIndex(
  capabilities: string[] = [],
  onSelect: (section: SettingsSection) => void = () => {},
  onOpenHit?: (hit: SettingsHit) => void,
  phone = false,
) {
  globalThis.fetch = (() => Promise.reject(new Error('network disabled in test'))) as unknown as typeof fetch
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  })
  queryClient.setQueryData(queryKeys.health(), { status: 'ok', version: '3.0.0', capabilities })
  return render(
    <QueryClientProvider client={queryClient}>
      <SettingsMobileIndex onSelect={onSelect} onOpenHit={onOpenHit} phone={phone} />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

describe('SettingsMobileIndex', () => {
  it('lists every group and every section that needs no capability or desktop shell', () => {
    renderIndex()
    for (const group of SETTINGS_GROUPS.filter((g) => g.label !== null)) {
      expect(screen.getByRole('heading', { name: group.label! })).toBeInTheDocument()
    }
    for (const section of SETTINGS_SECTIONS.filter((s) => !s.capability && !s.desktopOnly)) {
      expect(screen.getByRole('button', { name: new RegExp(`^${section.label}\\b`) })).toBeInTheDocument()
    }
  })

  it('lists every page under its heading, Extensions by kind, About last', () => {
    renderIndex(['api.plugins', 'api.cloud'])
    const nav = screen.getByRole('navigation', { name: 'Settings sections' })
    const rows = within(nav).getAllByRole('button').map((b) => b.querySelector('span span')?.textContent)
    expect(rows).toEqual(['Appearance', 'Session view', 'Voice', 'Model providers', 'Agents', 'Tools', 'Permissions', 'Web search', 'Memory', 'Sessions', 'Workspaces', 'Local servers', 'Account devices', 'Skills', 'Connectors', 'Plugins', 'About'])
    for (const heading of ['General', 'Agent', 'Remote control', 'Extensions']) {
      expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument()
    }
  })

  it('hides Plugins when the server has none', () => {
    renderIndex()
    expect(screen.queryByRole('button', { name: /^Plugins/ })).toBeNull()
  })

  it('hides desktop-only sections outside the desktop app', () => {
    renderIndex()
    expect(screen.queryByRole('button', { name: /^Network access/ })).toBeNull()
  })

  it('describes each kind of extension on its own row', () => {
    renderIndex()
    expect(screen.getByRole('button', { name: /^Skills/ })).toHaveTextContent('Reusable instruction packs')
    expect(screen.getByRole('button', { name: /^Connectors/ })).toHaveTextContent('Outside tools and services the agent can use')
  })

  it('opens the section that was tapped', async () => {
    const selected: SettingsSection[] = []
    renderIndex([], (section) => { selected.push(section) })
    await userEvent.click(screen.getByRole('button', { name: /^Model providers/ }))
    expect(selected).toEqual(['models'])
  })

  describe('search', () => {
    it('has a search field on the phone, above the sections', () => {
      renderIndex()
      expect(screen.getByRole('searchbox', { name: 'Search settings' })).toBeInTheDocument()
    })

    it('lists matching sections and single settings instead of the groups', async () => {
      renderIndex()
      await userEvent.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'text size')
      const results = within(screen.getByRole('list', { name: 'Search results' }))
      expect(results.getByRole('button', { name: 'Text size, in Appearance' })).toBeInTheDocument()
      // The section list gives way to the results.
      expect(screen.queryByRole('button', { name: /^Tools/ })).toBeNull()
    })

    it('opens the setting that was tapped, in its section', async () => {
      const hits: SettingsHit[] = []
      renderIndex([], () => {}, (hit) => { hits.push(hit) })
      await userEvent.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'fallback')
      await userEvent.click(screen.getByRole('button', { name: 'Account rotation and backups, in Model providers' }))
      expect(hits).toHaveLength(1)
      expect(hits[0]).toMatchObject({ kind: 'setting', section: 'models', label: 'Account rotation and backups' })
    })

    it('opens just the section when no handler for results is given', async () => {
      const selected: SettingsSection[] = []
      renderIndex([], (section) => { selected.push(section) })
      await userEvent.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'fallback')
      await userEvent.click(screen.getByRole('button', { name: 'Account rotation and backups, in Model providers' }))
      expect(selected).toEqual(['models'])
    })

    it('says when nothing matches, and brings the groups back when cleared', async () => {
      renderIndex()
      const search = screen.getByRole('searchbox', { name: 'Search settings' })
      await userEvent.type(search, 'zzz')
      expect(screen.getByText('No settings match "zzz".')).toBeInTheDocument()
      await userEvent.clear(search)
      expect(screen.getByRole('button', { name: /^Tools/ })).toBeInTheDocument()
    })
  })

  it('on a phone: a large title and the sections in words, with no icons or descriptions', () => {
    renderIndex([], () => {}, undefined, true)
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
    const skills = screen.getByRole('button', { name: /^Skills/ })
    // The › at the row's end is its only mark.
    expect(skills.querySelectorAll('svg')).toHaveLength(1)
    expect(skills).not.toHaveTextContent('Reusable instruction packs')
  })

  // A touch phone cannot press a shortcut, so the page that changes them
  // waits until a hardware keyboard shows itself (D10).
  describe('Keyboard shortcuts on a touch phone', () => {
    const realMatchMedia = window.matchMedia
    afterEach(() => {
      window.matchMedia = realMatchMedia
      _resetHardwareKeyboard()
    })

    it('is hidden until a hardware keyboard is used, then listed', () => {
      window.matchMedia = fakeMatchMedia((query) => query.includes('pointer: coarse') || query.includes('max-width'))
      renderIndex(['api.keybindings'], () => {}, undefined, true)
      expect(screen.queryByRole('button', { name: /^Keyboard shortcuts/ })).toBeNull()
      act(() => { fireEvent.keyDown(window, { key: 'k', metaKey: true }) })
      expect(screen.getByRole('button', { name: /^Keyboard shortcuts/ })).toBeInTheDocument()
    })

    // The key often comes before Settings opens (a shortcut in the chat).
    it('is listed when a hardware keyboard was used before Settings opened', () => {
      window.matchMedia = fakeMatchMedia((query) => query.includes('pointer: coarse') || query.includes('max-width'))
      fireEvent.keyDown(window, { key: 'Tab' })
      renderIndex(['api.keybindings'], () => {}, undefined, true)
      expect(screen.getByRole('button', { name: /^Keyboard shortcuts/ })).toBeInTheDocument()
    })

    it('is listed on a desktop without any key pressed', () => {
      renderIndex(['api.keybindings'])
      expect(screen.getByRole('button', { name: /^Keyboard shortcuts/ })).toBeInTheDocument()
    })
  })
})
