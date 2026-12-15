import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'

let platform = { isTauri: true, os: 'ios', isMacOverlay: false }
mock.module('@/hooks/use-platform', () => ({
  getPlatform: () => platform,
  usePlatform: () => platform,
}))

const { lockViewportZoomInApp } = await import('@/lib/mobile-app')

const PAGE_VIEWPORT = 'width=device-width, initial-scale=1.0, viewport-fit=cover'
let meta: HTMLMetaElement

beforeEach(() => {
  meta = document.createElement('meta')
  meta.name = 'viewport'
  meta.content = PAGE_VIEWPORT
  document.head.append(meta)
})

afterEach(() => {
  meta.remove()
  document.documentElement.removeAttribute('data-mobile-app')
})

describe('lockViewportZoomInApp', () => {
  it('blocks pinch zoom in the iOS and Android apps, which follow the system text size instead', () => {
    for (const os of ['ios', 'android']) {
      platform = { isTauri: true, os, isMacOverlay: false }
      meta.content = PAGE_VIEWPORT
      lockViewportZoomInApp()
      expect(meta.content).toContain('maximum-scale=1.0')
      expect(meta.content).toContain('user-scalable=no')
      expect(meta.content).toContain('viewport-fit=cover')
    }
  })

  it('marks the app on <html> at startup, so index.css has it from the first frame', () => {
    platform = { isTauri: true, os: 'ios', isMacOverlay: false }
    lockViewportZoomInApp()
    expect(document.documentElement.hasAttribute('data-mobile-app')).toBe(true)
  })

  it('leaves a phone browser zoomable (WCAG 1.4.4)', () => {
    platform = { isTauri: false, os: 'ios', isMacOverlay: false }
    lockViewportZoomInApp()
    expect(meta.content).toBe(PAGE_VIEWPORT)
    expect(document.documentElement.hasAttribute('data-mobile-app')).toBe(false)
  })

  it('leaves the desktop app alone', () => {
    platform = { isTauri: true, os: 'macos', isMacOverlay: true }
    lockViewportZoomInApp()
    expect(meta.content).toBe(PAGE_VIEWPORT)
  })
})
