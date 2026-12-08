/**
 * The settings registry: pages named for what you came to change, the
 * Extensions group split into one page per kind, Agent's rows under Agent,
 * each still found by search under its old name.
 */
import { describe, expect, it } from 'bun:test'

import { mobileBackTarget, pageLabel, parentSection, sectionDef, SETTINGS_PAGES, SETTINGS_SECTIONS } from '@/components/settings/sections'
import { SETTINGS_INDEX, searchSettings } from '@/components/settings/settings-index'

describe('settings sections', () => {
  it('has four pages, the Extensions group by kind, then About', () => {
    expect(SETTINGS_SECTIONS.map((s) => s.label)).toEqual(['General', 'Models & keys', 'Agent', 'Devices', 'Skills', 'Connectors', 'Plugins', 'About'])
    expect(SETTINGS_SECTIONS.map((s) => s.group)).toEqual(['main', 'main', 'main', 'main', 'extensions', 'extensions', 'extensions', 'footer'])
    expect(SETTINGS_SECTIONS.find((s) => s.id === 'plugins')?.capability).toBe('api.plugins')
  })

  it("files Agent's rows under Agent, and an editor under its kind", () => {
    expect(parentSection('tools')).toBe('agent')
    expect(parentSection('web_search')).toBe('agent')
    expect(parentSection('blocked_files')).toBe('agent')
    expect(parentSection('memory')).toBe('agent')
    expect(parentSection('sessions')).toBe('agent')
    expect(parentSection('workspaces')).toBe('agent')
    expect(parentSection('skills')).toBe('skills')
    expect(parentSection('connectors-edit')).toBe('connectors')
    expect(parentSection('plugins')).toBe('plugins')
    expect(sectionDef('skills-new')?.label).toBe('Skills')
    expect(pageLabel('sessions')).toBe('Chats')
    expect(pageLabel('tools')).toBe('Tools')
    expect(pageLabel('models')).toBe('Models & keys')
  })

  it('goes back one level: a row of Agent to Agent, an editor to its list, a sidebar page to the list of pages', () => {
    expect(mobileBackTarget('tools')).toBe('agent')
    expect(mobileBackTarget('plugins')).toBe('index')
    expect(mobileBackTarget('skills-edit')).toBe('skills')
    expect(mobileBackTarget('connectors-new')).toBe('connectors')
    expect(mobileBackTarget('skills')).toBe('index')
    expect(mobileBackTarget('general')).toBe('index')
  })

  it('finds every indexed setting, and every old page by its name', () => {
    const missing = SETTINGS_INDEX.filter((entry) => !searchSettings(entry.label, SETTINGS_SECTIONS, { desktop: true, capabilities: ['api.plugins'] }).some((hit) => hit.label === entry.label))
    expect(missing.map((entry) => entry.label)).toEqual([])
    for (const old of ['Tools', 'Skills', 'Connectors', 'Plugins', 'Memory', 'Web search', 'Sessions', 'Workspaces', 'Blocked files', 'Secrets']) {
      expect([old, searchSettings(old, SETTINGS_SECTIONS, { capabilities: ['api.plugins'] }).length > 0]).toEqual([old, true])
    }
    expect(SETTINGS_PAGES.map((p) => p.id)).toEqual(['tools', 'web_search', 'blocked_files', 'memory', 'sessions', 'workspaces'])
  })
})
