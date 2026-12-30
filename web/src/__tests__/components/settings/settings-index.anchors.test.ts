/**
 * Every search result lands on text its page shows. A result scrolls to
 * `anchor ?? label` (`revealSetting`); a name the page does not show is a
 * dead end that opens the section and scrolls nowhere. Each section's page
 * (and the components it shows) must hold that text as a heading, label or
 * button, written out in its source.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { SETTINGS_INDEX } from '@/components/settings/settings-index'
import { pageLabel, SETTINGS_SECTIONS, type TopLevelSection } from '@/components/settings/sections'

const SRC = fileURLToPath(new URL('../../../', import.meta.url))
const P = 'components/settings/pages'

/** The source files that render each page of the sidebar. */
const PAGE_SOURCES: Record<TopLevelSection, readonly string[]> = {
  appearance: [`${P}/settings.general.tsx`],
  keyboard: [`${P}/settings.keyboard.tsx`],
  chat: [`${P}/settings.general.tsx`],
  voice: [`${P}/settings.voice.tsx`],
  desktop: [`${P}/settings.desktop.tsx`, 'components/settings/StartupSection.tsx'],
  models: [`${P}/settings.models.tsx`],
  agents: [`${P}/settings.agents.tsx`],
  local_servers: [`${P}/settings.local_servers.tsx`, 'components/AppBackendPanel.tsx', 'components/network-access/NetworkAccessCard.tsx', 'components/network-access/DirectSessionsCard.tsx'],
  account_devices: [`${P}/settings.account_devices.tsx`, `${P}/settings.remote.tsx`, 'components/account/DeviceRows.tsx', 'components/account/AccountSetup.tsx'],
  about: [`${P}/settings.about.tsx`],
  tools: [`${P}/settings.tools.tsx`, `${P}/code-checks.tsx`],
  web_search: [`${P}/settings.web_search.tsx`, `${P}/web-search/SourceList.tsx`],
  permissions: [`${P}/settings.permissions.tsx`],
  memory: [`${P}/settings.memory.tsx`],
  sessions: [`${P}/sessions/titles.tsx`, `${P}/sessions/summaries.tsx`, `${P}/sessions/goals.tsx`, `${P}/sessions/questions.tsx`, `${P}/sessions/history.tsx`],
  workspaces: [`${P}/settings.workspaces.tsx`],
  skills: [`${P}/settings.extensions.tsx`],
  connectors: [`${P}/settings.extensions.tsx`],
  plugins: [`${P}/settings.plugins.tsx`, 'components/settings/PluginMarketplace.tsx'],
}

const pageText = (section: keyof typeof PAGE_SOURCES) => PAGE_SOURCES[section].map((file) => readFileSync(join(SRC, file), 'utf8')).join('\n')

/** The page writes `text` out: as a string literal, or as JSX text between tags. */
function shows(source: string, text: string): boolean {
  const quoted = [`'${text}'`, `"${text}"`, `\`${text}\``].some((q) => source.includes(q))
  const jsxText = new RegExp(`>\\s*${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "(?:'|&apos;)")}\\s*<`).test(source)
  return quoted || jsxText
}

describe('settings search anchors', () => {
  it('lists every page in the source map', () => {
    expect(Object.keys(PAGE_SOURCES).sort()).toEqual(SETTINGS_SECTIONS.map((s) => s.id).sort())
  })

  it('lands every result on text its page shows', () => {
    const dead: string[] = []
    for (const entry of SETTINGS_INDEX) {
      const anchor = entry.anchor ?? entry.label
      // The page title (its h1) is the section's label.
      if (anchor === pageLabel(entry.section)) continue
      if (!shows(pageText(entry.section as keyof typeof PAGE_SOURCES), anchor)) dead.push(`${entry.section}: "${anchor}" (for "${entry.label}")`)
    }
    expect(dead).toEqual([])
  })
})
