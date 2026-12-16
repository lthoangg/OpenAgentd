import { describe, expect, it } from 'bun:test'

import type { ThemeEntry } from '@/api/client'
import { refreshedChoice, themeSet, themesFor } from '@/components/theme/theme-sets'

const night: ThemeEntry = { id: 'plugin.harbor.night', source: 'harbor', name: 'Harbor night', dark: { '--bg-page': '#0D1522' } }
const both: ThemeEntry = { id: 'user.moss', source: 'You', name: 'Moss', light: { '--bg-page': '#F4F6F0' }, dark: { '--bg-page': '#10140F' } }
const broken: ThemeEntry = { id: 'user.broken', source: 'You', error: 'not JSON' }

describe('theme sets', () => {
  it('offers a theme only for the modes it has a set for', () => {
    expect(themesFor([night, both, broken], 'light').map((t) => t.id)).toEqual(['user.moss'])
    expect(themesFor([night, both, broken], 'dark').map((t) => t.id)).toEqual(['plugin.harbor.night', 'user.moss'])
  })

  it('takes a changed theme and drops a removed one', () => {
    const choice = { light: themeSet(both, 'light'), dark: themeSet(night, 'dark'), wash: false }
    expect(refreshedChoice(choice, [night, both])).toBeNull()
    const updated = { ...night, dark: { '--bg-page': '#111827' } }
    expect(refreshedChoice(choice, [updated, both])?.dark?.tokens).toEqual({ '--bg-page': '#111827' })
    expect(refreshedChoice(choice, [both])?.dark).toBeNull()
  })

  it('keeps the colours of a theme whose file has an error right now', () => {
    const choice = { light: themeSet(both, 'light'), dark: null, wash: false }
    expect(refreshedChoice(choice, [{ id: 'user.moss', source: 'You', error: 'not JSON' }])).toBeNull()
  })
})
