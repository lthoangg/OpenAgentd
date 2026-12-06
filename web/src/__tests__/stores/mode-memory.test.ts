/**
 * The last Build / Plan pick is kept per computer (the server this window
 * talks to) and project, on this device only.
 */
import { beforeEach, describe, expect, it } from 'bun:test'
import { lastMode, rememberMode } from '@/stores/mode-memory'

beforeEach(() => localStorage.clear())

describe('mode memory', () => {
  it('knows nothing before a pick', () => {
    expect(lastMode('/repo', 'http://a/api')).toBeUndefined()
  })

  it('keeps the last pick per computer and project', () => {
    rememberMode('/repo', 'plan', 'http://a/api')
    rememberMode('/other', 'code', 'http://a/api')
    expect(lastMode('/repo', 'http://a/api')).toBe('plan')
    expect(lastMode('/other', 'http://a/api')).toBe('code')
    expect(lastMode('/repo', 'http://b/api')).toBeUndefined()
    rememberMode('/repo', 'code', 'http://a/api')
    expect(lastMode('/repo', 'http://a/api')).toBe('code')
  })

  it('ignores a damaged entry', () => {
    localStorage.setItem('oa-last-mode', '{not json')
    expect(lastMode('/repo', 'http://a/api')).toBeUndefined()
    localStorage.setItem('oa-last-mode', JSON.stringify({ 'http://a/api\n/repo': 'loud' }))
    expect(lastMode('/repo', 'http://a/api')).toBeUndefined()
  })
})
