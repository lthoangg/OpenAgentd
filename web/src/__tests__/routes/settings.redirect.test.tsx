/**
 * /settings and /settings/<section> are deep-link shims: they open the
 * Settings modal (on that section when it is one) and hand the URL back to
 * the workspace, instead of reading "settings" as a session id.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render } from '@testing-library/react'

const navigate = mock(() => Promise.resolve())
let params: Record<string, unknown> = {}
let search: Record<string, unknown> = {}
mock.module('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useParams: () => params,
  useSearch: () => search,
}))

import { SettingsPage } from '@/routes/settings'
import { useSettingsStore } from '@/stores/useSettingsStore'

afterEach(() => {
  cleanup()
  navigate.mockClear()
  params = {}
  search = {}
  useSettingsStore.setState({ open: false, section: 'appearance', pluginToInstall: null })
})

describe('/settings', () => {
  it('opens Settings where it was left, then goes to /', () => {
    useSettingsStore.setState({ section: 'memory' })
    render(<SettingsPage />)
    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: 'memory' })
    expect(navigate).toHaveBeenCalledWith({ to: '/', replace: true })
  })

  it('opens the linked section', () => {
    params = { section: 'models' }
    render(<SettingsPage />)
    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: 'models' })
  })

  it('ignores a section Settings does not have', () => {
    useSettingsStore.setState({ section: 'memory' })
    params = { section: 'nope' }
    render(<SettingsPage />)
    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: 'memory' })
  })

  it('opens a page under one in the sidebar, not the last section viewed', () => {
    useSettingsStore.setState({ section: 'about' })
    for (const section of ['tools', 'web_search', 'memory', 'sessions', 'workspaces', 'skills', 'connectors', 'plugins']) {
      params = { section }
      render(<SettingsPage />)
      expect(useSettingsStore.getState()).toMatchObject({ open: true, section })
      cleanup()
    }
  })

  it('opens Skills from an old link to Extensions, which split by kind', () => {
    params = { section: 'extensions' }
    render(<SettingsPage />)
    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: 'skills' })
  })

  it('does not open an editor without the item it edits', () => {
    useSettingsStore.setState({ section: 'memory' })
    params = { section: 'skills-edit' }
    render(<SettingsPage />)
    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: 'memory' })
  })

  it('hands a plugin to install to the marketplace, only on Plugins and only a plugin name', () => {
    params = { section: 'plugins' }
    search = { install: 'release-notes' }
    render(<SettingsPage />)
    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: 'plugins', pluginToInstall: 'release-notes' })
    cleanup()
    useSettingsStore.setState({ pluginToInstall: null })
    for (const [section, install] of [['models', 'release-notes'], ['plugins', '../x'], ['plugins', 42]] as const) {
      params = { section }
      search = { install }
      render(<SettingsPage />)
      expect(useSettingsStore.getState().pluginToInstall).toBeNull()
      cleanup()
    }
  })
})
