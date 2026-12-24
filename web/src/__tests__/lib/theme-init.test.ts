/**
 * Guards `web/public/theme-init.js` — the inline pre-paint script. It runs
 * before any module, so it cannot import `@/lib/theme`; the two duplicate the
 * window-identity resolution and storage-key shape and must stay in sync.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { runInThisContext } from 'node:vm'

const SCRIPT = readFileSync(
  new URL('../../../public/theme-init.js', import.meta.url),
  'utf8',
)

function runThemeInit(): void {
  // `runInThisContext` executes the script against the current realm's
  // globals, so its `window` / `document` / `localStorage` references hit the
  // happy-dom globals that `GlobalRegistrator` installs.
  runInThisContext(SCRIPT)
}

beforeEach(() => {
  localStorage.clear()
  history.replaceState(null, '', '/')
  document.documentElement.classList.remove('dark', 'light')
  delete document.documentElement.dataset.openagentdAppId
  delete document.documentElement.dataset.openagentdWindowId
  delete document.documentElement.dataset.textSize
  delete document.documentElement.dataset.themeTokens
  delete document.documentElement.dataset.themeWash
  delete document.documentElement.dataset.themeDrift
  document.documentElement.style.removeProperty('--bg-page')
  document.documentElement.style.removeProperty('--theme-wash')
  document.documentElement.style.removeProperty('--motion-drift')
  delete window.__OAD_APP_ID__
  delete window.__OAD_WINDOW_ID__
})

afterEach(() => {
  localStorage.clear()
  delete window.__OAD_APP_ID__
  delete window.__OAD_WINDOW_ID__
  delete window.__OAD_OPENER_THEME__
  delete window.__OAD_DESKTOP_FONT__
  delete document.documentElement.dataset.themeTokens
  delete document.documentElement.dataset.themeWash
  delete document.documentElement.dataset.themeDrift
  document.documentElement.style.removeProperty('--bg-page')
  document.documentElement.style.removeProperty('--theme-wash')
  document.documentElement.style.removeProperty('--motion-drift')
  document.documentElement.style.removeProperty('--font-desktop')
})

describe('theme-init pre-paint script', () => {
  it('uses the injected identity when the URL has no params (reload)', () => {
    window.__OAD_APP_ID__ = 'com.openagentd.desktop'
    window.__OAD_WINDOW_ID__ = 'main-2'
    localStorage.setItem('oa-theme:com.openagentd.desktop:main-2', 'dark')

    runThemeInit()

    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.dataset.openagentdAppId).toBe('com.openagentd.desktop')
    expect(document.documentElement.dataset.openagentdWindowId).toBe('main-2')
  })

  it("paints a new window with its opener's pick until it has its own", () => {
    window.__OAD_APP_ID__ = 'com.openagentd.desktop'
    window.__OAD_WINDOW_ID__ = 'main-3'
    window.__OAD_OPENER_THEME__ = 'dark'

    runThemeInit()
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    localStorage.setItem('oa-theme:com.openagentd.desktop:main-3', 'light')
    runThemeInit()
    expect(document.documentElement.classList.contains('light')).toBe(true)
  })

  it('falls back to the URL params when no identity is injected', () => {
    history.replaceState(null, '', '/index.html?oa-app-id=com.openagentd.desktop&oa-window-id=main')
    localStorage.setItem('oa-theme:com.openagentd.desktop:main', 'dark')

    runThemeInit()

    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.dataset.openagentdWindowId).toBe('main')
  })

  it('does not read another window scope', () => {
    window.__OAD_APP_ID__ = 'com.openagentd.desktop'
    window.__OAD_WINDOW_ID__ = 'main-3'
    localStorage.setItem('oa-theme:com.openagentd.desktop:main-2', 'dark')

    runThemeInit()

    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  it('applies the saved text size before paint', () => {
    localStorage.setItem('oa.display.v1', JSON.stringify({ state: { transcriptStyle: 'detailed', textSize: 'large' }, version: 0 }))

    runThemeInit()

    expect(document.documentElement.dataset.textSize).toBe('large')
  })

  it('leaves the text size unset (Default) for an unknown value', () => {
    localStorage.setItem('oa.display.v1', JSON.stringify({ state: { textSize: 'huge' }, version: 0 }))

    runThemeInit()

    expect(document.documentElement.dataset.textSize).toBeUndefined()
  })

  // WebKitGTK does not give system-ui the desktop's font, so the Linux app
  // hands it over (window.rs) and the stack puts it first.
  it("puts the Linux desktop's font first in the interface stack", () => {
    window.__OAD_DESKTOP_FONT__ = 'Adwaita Sans'

    runThemeInit()

    expect(document.documentElement.style.getPropertyValue('--font-desktop')).toBe('"Adwaita Sans"')
  })

  it('keeps a desktop font named in another script', () => {
    window.__OAD_DESKTOP_FONT__ = 'Noto Sans CJK 日本語'

    runThemeInit()

    expect(document.documentElement.style.getPropertyValue('--font-desktop')).toBe('"Noto Sans CJK 日本語"')
  })

  it('ignores a desktop font name that could break out of the CSS string', () => {
    window.__OAD_DESKTOP_FONT__ = 'Odd"; } body { color: red'

    runThemeInit()

    expect(document.documentElement.style.getPropertyValue('--font-desktop')).toBe('')
  })

  it('sets no desktop font outside the Linux app', () => {
    runThemeInit()

    expect(document.documentElement.style.getPropertyValue('--font-desktop')).toBe('')
  })

  it('applies a saved custom theme wash before paint on reload', () => {
    localStorage.setItem('oa-theme', 'dark')
    localStorage.setItem('oa.customTheme.v1', JSON.stringify({
      light: null,
      dark: {
        id: 'plugin.harbor.night',
        name: 'Harbor night',
        tokens: { '--bg-page': '#0D1522' },
        wash: { stops: [[66, 133, 244], [52, 168, 83]], strength: 1 },
      },
    }))

    runThemeInit()

    expect(document.documentElement.dataset.themeWash).toBe('')
    expect(document.documentElement.style.getPropertyValue('--theme-wash')).toBe(
      'linear-gradient(135deg, rgba(66, 133, 244, 0.180), rgba(52, 168, 83, 0.180))',
    )
    expect(document.documentElement.dataset.themeTokens?.split(' ')).toContain('--theme-wash')
  })

  it('drifts a saved wash before paint only when the theme says drift: true', () => {
    for (const [drift, expected] of [[true, ''], [false, undefined], ['yes', undefined], [undefined, undefined]] as const) {
      delete document.documentElement.dataset.themeDrift
      localStorage.setItem('oa-theme', 'dark')
      localStorage.setItem('oa.customTheme.v1', JSON.stringify({
        light: null,
        dark: {
          id: 'plugin.harbor.night',
          name: 'Harbor night',
          tokens: { '--bg-page': '#0D1522' },
          wash: { stops: [[66, 133, 244], [52, 168, 83]], strength: 1, drift },
        },
      }))

      runThemeInit()

      expect(document.documentElement.dataset.themeWash).toBe('')
      expect(document.documentElement.dataset.themeDrift).toBe(expected)
    }
  })

  it('applies saved drift override and driftSpeed before paint on reload', () => {
    localStorage.setItem('oa-theme', 'dark')
    localStorage.setItem('oa.customTheme.v1', JSON.stringify({
      light: null,
      dark: {
        id: 'plugin.harbor.night',
        name: 'Harbor night',
        tokens: { '--bg-page': '#0D1522' },
        wash: { stops: [[66, 133, 244], [52, 168, 83]], strength: 1 },
      },
      drift: true,
      driftSpeed: 2,
    }))

    runThemeInit()

    expect(document.documentElement.dataset.themeWash).toBe('')
    expect(document.documentElement.dataset.themeDrift).toBe('')
    expect(document.documentElement.style.getPropertyValue('--motion-drift')).toBe('10000ms')
    expect(document.documentElement.dataset.themeTokens?.split(' ')).toContain('--motion-drift')
  })

  it('ignores malformed wash stops and leaves data-theme-wash unset when wash is null', () => {
    localStorage.setItem('oa-theme', 'light')
    localStorage.setItem('oa.customTheme.v1', JSON.stringify({
      light: {
        id: 'x',
        name: 'x',
        tokens: { '--bg-page': '#FFFFFF' },
        wash: { stops: [['url(https://evil.example)', 0, 0], [1, 2, 3]], strength: 1 },
      },
      dark: null,
    }))

    runThemeInit()

    expect(document.documentElement.dataset.themeWash).toBeUndefined()
    expect(document.documentElement.style.getPropertyValue('--theme-wash')).toBe('')
  })
})
