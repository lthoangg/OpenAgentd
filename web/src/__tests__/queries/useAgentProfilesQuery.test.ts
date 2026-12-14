import { describe, expect, it } from 'bun:test'

import { defaultProfile, effectiveProfiles, headerProfileName } from '@/queries/useAgentProfilesQuery'
import { profile } from '@/__tests__/helpers/agent-profiles/profiles'

describe('effectiveProfiles', () => {
  it('keeps the nearest profile of a name: project, then global, then plugin', () => {
    const global = profile('reviewer')
    const project = profile('reviewer', { source: 'project' })
    const plugin = profile('reviewer', { source: 'plugin', plugin: 'tools' })
    expect(effectiveProfiles([plugin, global, project])).toEqual([project])
    expect(effectiveProfiles([plugin, global])).toEqual([global])
  })

  it('keeps the server\'s order for the rest', () => {
    const names = effectiveProfiles([profile('b'), profile('a', { source: 'project' }), profile('b', { source: 'project' })]).map((p) => `${p.source}:${p.name}`)
    expect(names).toEqual(['project:a', 'project:b'])
  })
})

describe('defaultProfile', () => {
  it('is the one marked default, else the first', () => {
    const a = profile('a')
    const b = profile('b', { is_default: true })
    expect(defaultProfile([a, b])).toBe(b)
    expect(defaultProfile([a])).toBe(a)
    expect(defaultProfile([])).toBeUndefined()
  })
})

describe('headerProfileName', () => {
  const profiles = [profile('openagentd', { is_default: true }), profile('reviewer')]

  it('is the name of a profile that is not the default one', () => {
    expect(headerProfileName('reviewer', 'Review the diff', profiles)).toBe('reviewer')
  })

  it('is nothing for the default profile, for a session with none, or for a draft', () => {
    expect(headerProfileName('openagentd', 'Review the diff', profiles)).toBeNull()
    expect(headerProfileName(null, 'Review the diff', profiles)).toBeNull()
    expect(headerProfileName(undefined, null, profiles)).toBeNull()
  })

  it('takes the default to be openagentd until the profiles are loaded', () => {
    expect(headerProfileName('openagentd', 't', undefined)).toBeNull()
    expect(headerProfileName('reviewer', 't', undefined)).toBe('reviewer')
  })

  it('follows the default profile when the user renamed it', () => {
    const renamed = [profile('main', { is_default: true }), profile('openagentd')]
    expect(headerProfileName('main', 't', renamed)).toBeNull()
    expect(headerProfileName('openagentd', 't', renamed)).toBe('openagentd')
  })

  it('is nothing for a delegated session, whose title `media#1` already names its profile', () => {
    expect(headerProfileName('media', 'media#1', profiles)).toBeNull()
    expect(headerProfileName('media', 'Make a thumbnail', profiles)).toBe('media')
  })
})
