import { describe, expect, test } from 'bun:test'
import { agentPageSize, agentPageSrc } from '@/agent-page/frame-src'

const q = (src: string) => `?src=${encodeURIComponent(src)}`

describe('agentPageSize', () => {
  test('lays the page out at the size the agent asked for, else fills the window', () => {
    expect(agentPageSize(`${q('http://127.0.0.1:5/')}&device=phone`)).toEqual({ width: 390, height: 844 })
    expect(agentPageSize(`${q('http://127.0.0.1:5/')}&device=desktop`)).toEqual({ width: 1440, height: 900 })
    expect(agentPageSize(q('http://127.0.0.1:5/'))).toBeNull()
    expect(agentPageSize('?device=watch')).toBeNull()
  })

  test('makes the device tall or wide by the orientation asked for', () => {
    expect(agentPageSize('?device=phone&orientation=landscape')).toEqual({ width: 844, height: 390 })
    expect(agentPageSize('?device=desktop&orientation=portrait')).toEqual({ width: 900, height: 1440 })
    expect(agentPageSize('?device=desktop&orientation=landscape')).toEqual({ width: 1440, height: 900 })
    expect(agentPageSize('?device=tablet&orientation=sideways')).toEqual({ width: 768, height: 1024 })
  })
})

describe('agentPageSrc', () => {
  test('frames a preview listener on this computer, path and query kept', () => {
    expect(agentPageSrc(q('http://127.0.0.1:52011/pricing?tab=2#top'))).toBe('http://127.0.0.1:52011/pricing?tab=2#top')
    expect(agentPageSrc(q('http://127.0.0.1:52011'))).toBe('http://127.0.0.1:52011/')
  })

  test('refuses anything that is not a listener on 127.0.0.1', () => {
    for (const bad of [
      'https://127.0.0.1:52011/',
      'http://localhost:52011/',
      'http://example.com/',
      'http://127.0.0.1/',
      'http://127.0.0.1:80/',
      'http://user:pw@127.0.0.1:52011/',
      'javascript:alert(1)',
      'file:///etc/passwd',
      '/relative',
      '',
    ]) {
      expect(agentPageSrc(q(bad))).toBeNull()
    }
    expect(agentPageSrc('')).toBeNull()
  })
})
