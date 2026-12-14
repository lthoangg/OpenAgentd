import { describe, expect, it } from 'bun:test'

import { defaultProfile, effectiveProfiles } from '@/lib/agent-profiles'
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
