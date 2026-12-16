import { afterEach, describe, expect, it } from 'bun:test'
import {
  applyPluginTheme,
  clearPluginTheme,
  isSafeColor,
  matchPluginThemeShortcut,
  sanitizeTokens,
} from '@/lib/plugin-theme'
import type { PluginContribution } from '@/api/client'

describe('plugin-theme declarative runtime', () => {
  afterEach(() => {
    clearPluginTheme()
  })

  it('sanitizes CSS tokens strictly by allowlist and safe color syntax', () => {
    expect(isSafeColor('#FAFDFF')).toBe(true)
    expect(isSafeColor('rgba(234, 67, 53, 0.18)')).toBe(true)
    expect(isSafeColor('url(https://evil.example/x.png)')).toBe(false)
    expect(isSafeColor('#fff; background: red')).toBe(false)

    const clean = sanitizeTokens({
      '--bg-page': '#FAFDFF',
      '--color-syn-keyword': '#1D4E8F',
      '--bg-card': 'url(javascript:alert(1))',
      '--not-allowlisted': '#123456',
    })
    expect(clean).toEqual({
      '--bg-page': '#FAFDFF',
      '--color-syn-keyword': '#1D4E8F',
    })
  })

  it('applies gradient mesh, backdrop, per-panel classes, and cleans up completely', () => {
    applyPluginTheme({
      appearance: 'dark',
      themeId: 'glacier-dark',
      tokens: { '--bg-page': '#0D1522' },
      gradient: {
        enabled: true,
        paletteName: 'Sakura',
        stops: [
          [255, 117, 143],
          [255, 179, 198],
          [199, 125, 255],
          [76, 201, 240],
        ],
        intensity: 1.2,
        seamless: false,
        syntaxMode: 'palette',
        components: {
          terminal: { enabled: false },
          selection: { enabled: false },
        },
      },
    })

    const root = document.documentElement
    expect(root.classList.contains('dark')).toBe(true)
    expect(root.classList.contains('oa-plugin-gradient-active')).toBe(true)
    expect(root.classList.contains('oa-plugin-gradient-split')).toBe(true)
    expect(root.classList.contains('oa-plugin-custom-terminal')).toBe(true)
    expect(root.classList.contains('oa-plugin-no-selection')).toBe(true)
    expect(root.style.getPropertyValue('--bg-page')).toBe('#0D1522')
    expect(root.style.getPropertyValue('--oa-g-workbench-mesh')).toContain('radial-gradient')
    expect(document.getElementById('oa-plugin-aurora-backdrop')).not.toBeNull()

    clearPluginTheme()
    expect(root.classList.contains('oa-plugin-gradient-active')).toBe(false)
    expect(root.style.getPropertyValue('--bg-page')).toBe('')
    expect(root.style.getPropertyValue('--oa-g-workbench-mesh')).toBe('')
    expect(document.getElementById('oa-plugin-aurora-backdrop')).toBeNull()
  })

  it('matches declared Alt+Shift shortcuts to contributed plugin commands', () => {
    const contrib: PluginContribution = {
      plugin: 'gradient-themes',
      description: 'Gradient Themes',
      commands: [{ id: 'roll-palette', title: 'Roll', keywords: [] }],
      panels: [],
      settings: false,
      theme: { shortcuts: { 'Alt+Shift+G': 'roll-palette' } },
    }
    const ev = new KeyboardEvent('keydown', { altKey: true, shiftKey: true, code: 'KeyG', key: 'G' })
    expect(matchPluginThemeShortcut(ev, contrib)).toBe('roll-palette')

    const plain = new KeyboardEvent('keydown', { code: 'KeyG', key: 'g' })
    expect(matchPluginThemeShortcut(plain, contrib)).toBeNull()
  })
})
