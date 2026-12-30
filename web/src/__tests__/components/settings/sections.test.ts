/**
 * The settings registry: every page is a sidebar row, under a heading for
 * what it is about (General, Agent, Remote control, Extensions), About
 * apart; each still found by search under its old name.
 */
import { describe, expect, it } from 'bun:test'

import { mobileBackTarget, pageLabel, pagePath, parentSection, sectionDef, SETTINGS_GROUPS, SETTINGS_SECTIONS } from '@/components/settings/sections'
import { SETTINGS_INDEX, searchSettings } from '@/components/settings/settings-index'

describe('settings sections', () => {
  it("lists Agent's pages in the sidebar, Model providers first, under the Agent heading", () => {
    const under = (group: string) => SETTINGS_SECTIONS.filter((s) => s.group === group).map((s) => s.label)
    expect(SETTINGS_GROUPS.map((g) => g.label)).toEqual(['General', 'Agent', 'Remote control', 'Extensions', null])
    expect(under('general')).toEqual(['Appearance', 'Keyboard shortcuts', 'Session view', 'Voice', 'Desktop app'])
    expect(SETTINGS_SECTIONS.find((s) => s.id === 'desktop')?.desktopOnly).toBe(true)
    expect(under('agent')).toEqual(['Model providers', 'Agents', 'Tools', 'Permissions', 'Web search', 'Memory', 'Sessions', 'Workspaces'])
    expect(under('remote')).toEqual(['Local servers', 'Account devices'])
    expect(SETTINGS_SECTIONS.find((s) => s.id === 'account_devices')).toMatchObject({ capability: 'api.cloud', inApps: true })
    expect(under('extensions')).toEqual(['Skills', 'Connectors', 'Plugins'])
    expect(under('footer')).toEqual(['About'])
    expect(SETTINGS_SECTIONS.some((s) => s.label === 'Agent')).toBe(false)
    expect(SETTINGS_SECTIONS.find((s) => s.id === 'plugins')?.capability).toBe('api.plugins')
  })

  it('files each page as its own row, and an editor under its kind', () => {
    expect(parentSection('tools')).toBe('tools')
    expect(parentSection('sessions')).toBe('sessions')
    expect(parentSection('skills')).toBe('skills')
    expect(parentSection('connectors-edit')).toBe('connectors')
    expect(parentSection('plugins')).toBe('plugins')
    expect(sectionDef('skills-new')?.label).toBe('Skills')
    expect(pageLabel('sessions')).toBe('Sessions')
    expect(pageLabel('tools')).toBe('Tools')
    expect(pageLabel('models')).toBe('Model providers')
  })

  it('names a page by its heading and its row', () => {
    expect(pagePath('web_search')).toBe('Agent → Web search')
    expect(pagePath('skills-edit')).toBe('Extensions → Skills')
    expect(pagePath('about')).toBe('About')
  })

  it('goes back one level: an editor to its list, a page to the list of pages', () => {
    expect(mobileBackTarget('tools')).toBe('index')
    expect(mobileBackTarget('plugins')).toBe('index')
    expect(mobileBackTarget('skills-edit')).toBe('skills')
    expect(mobileBackTarget('connectors-new')).toBe('connectors')
    // The phone's account is a page under Account devices, not a second sheet over Settings.
    expect(mobileBackTarget('account_devices-account')).toBe('account_devices')
    expect(pageLabel('account_devices-account')).toBe('Account devices')
    expect(mobileBackTarget('skills')).toBe('index')
    expect(mobileBackTarget('models')).toBe('index')
  })

  it('finds every indexed setting, and every old page by its name', () => {
    const missing = SETTINGS_INDEX.filter((entry) => !searchSettings(entry.label, SETTINGS_SECTIONS, { desktop: true }).some((hit) => hit.label === entry.label))
    expect(missing.map((entry) => entry.label)).toEqual([])
    for (const old of ['Tools', 'Skills', 'Connectors', 'Plugins', 'Memory', 'Web search', 'Sessions', 'Workspaces', 'Agent', 'General', 'Devices']) {
      expect([old, searchSettings(old, SETTINGS_SECTIONS).length > 0]).toEqual([old, true])
    }
  })
})
