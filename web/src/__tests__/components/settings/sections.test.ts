/**
 * The settings registry (redesign 5.1, gallery page 6): six pages named for
 * what you came to change, with today's pages under them, each still found
 * by search under its old name.
 */
import { describe, expect, it } from 'bun:test'

import { mobileBackTarget, pageLabel, parentSection, sectionDef, SETTINGS_PAGES, SETTINGS_SECTIONS } from '@/components/settings/sections'
import { SETTINGS_INDEX, searchSettings } from '@/components/settings/settings-index'

describe('settings sections', () => {
  it('has six pages, About last', () => {
    expect(SETTINGS_SECTIONS.map((s) => s.label)).toEqual(['General', 'Models & keys', 'Extensions', 'Agent', 'Devices', 'About'])
    expect(SETTINGS_SECTIONS.map((s) => s.group)).toEqual(['main', 'main', 'main', 'main', 'main', 'footer'])
  })

  it("files today's pages under the six", () => {
    expect(parentSection('tools')).toBe('agent')
    expect(parentSection('web_search')).toBe('agent')
    expect(parentSection('blocked_files')).toBe('agent')
    expect(parentSection('memory')).toBe('agent')
    expect(parentSection('sessions')).toBe('agent')
    expect(parentSection('workspaces')).toBe('agent')
    expect(parentSection('skills')).toBe('extensions')
    expect(parentSection('connectors-edit')).toBe('extensions')
    expect(parentSection('plugins')).toBe('extensions')
    expect(sectionDef('skills-new')?.label).toBe('Extensions')
    expect(pageLabel('sessions')).toBe('Chats')
    expect(pageLabel('tools')).toBe('Tools')
    expect(pageLabel('models')).toBe('Models & keys')
  })

  it('goes back one level: a page under one of the six to it, an editor to its list, a page to the list of six', () => {
    expect(mobileBackTarget('tools')).toBe('agent')
    // Plugins opens from Extensions; Back once went to the list of six.
    expect(mobileBackTarget('plugins')).toBe('extensions')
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
    expect(SETTINGS_PAGES.map((p) => p.id)).toEqual(['tools', 'web_search', 'blocked_files', 'memory', 'sessions', 'workspaces', 'skills', 'connectors', 'plugins'])
  })
})
