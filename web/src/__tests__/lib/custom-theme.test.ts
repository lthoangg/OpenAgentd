/**
 * A picked theme reaches the page only as the set for the mode in use,
 * only as checked colour tokens, and its wash automatically when defined.
 */
import { afterEach, describe, expect, it } from 'bun:test'

import { CUSTOM_THEME_EVENT, CUSTOM_THEME_KEY, applyCustomTheme, breatheDurationCss, readCustomTheme, setCustomTheme, washCss, type CustomThemeChoice } from '@/lib/custom-theme'
import { applyTheme } from '@/lib/theme'

/** The class change reaches the theme through a MutationObserver. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const root = document.documentElement
const harbor: CustomThemeChoice = {
  light: { id: 'plugin.harbor.day', name: 'Harbor day', tokens: { '--bg-page': '#F6F8FB' }, wash: null },
  dark: { id: 'plugin.harbor.night', name: 'Harbor night', tokens: { '--bg-page': '#0D1522', '--color-text': 'rgba(240, 240, 240, 0.9)' }, wash: { stops: [[66, 133, 244], [52, 168, 83]], strength: 1 } },
}

afterEach(() => {
  setCustomTheme({ light: null, dark: null })
  applyTheme('light')
})

describe('custom theme', () => {
  // The root starts following a theme picked after startup on this event, so
  // turning its plugin off takes it away without a reload.
  it('announces a saved choice under the name the root listens for', () => {
    let heard = 0
    const onPick = () => { heard += 1 }
    window.addEventListener('oa:custom-theme', onPick)
    setCustomTheme(harbor)
    window.removeEventListener('oa:custom-theme', onPick)
    expect(CUSTOM_THEME_EVENT).toBe('oa:custom-theme')
    expect(heard).toBe(1)
  })

  it('follows the mode: the dark set in dark, the light set in light', async () => {
    setCustomTheme(harbor)
    applyTheme('dark')
    await settle()
    expect(root.style.getPropertyValue('--bg-page')).toBe('#0D1522')
    expect(root.style.getPropertyValue('--color-text')).toBe('rgba(240, 240, 240, 0.9)')
    applyTheme('light')
    await settle()
    expect(root.style.getPropertyValue('--bg-page')).toBe('#F6F8FB')
    expect(root.style.getPropertyValue('--color-text')).toBe('')
  })

  it('lets no value that is not a colour reach the page, even from storage', () => {
    localStorage.setItem(CUSTOM_THEME_KEY, JSON.stringify({ light: { id: 'x', name: 'x', tokens: { '--bg-page': 'url(https://evil.example/x.png)', '--bg-card': '#fff; color: red', 'color': '#000', '--color-accent': '#123456' }, wash: null } }))
    applyCustomTheme('light')
    expect(root.style.getPropertyValue('--bg-page')).toBe('')
    expect(root.style.getPropertyValue('--bg-card')).toBe('')
    expect(root.style.getPropertyValue('--color-accent')).toBe('#123456')
  })

  it('applies the wash automatically when the active theme defines one, and clears it otherwise', async () => {
    setCustomTheme(harbor)
    applyTheme('dark')
    await settle()
    expect(root.dataset.themeWash).toBe('')
    expect(root.style.getPropertyValue('--theme-wash')).toBe(washCss(harbor.dark!.wash!))
    expect(washCss(harbor.dark!.wash!)).toBe('linear-gradient(135deg, rgba(66, 133, 244, 0.180), rgba(52, 168, 83, 0.180))')

    applyTheme('light')
    await settle()
    expect(root.dataset.themeWash).toBeUndefined()
    expect(root.style.getPropertyValue('--theme-wash')).toBe('')
  })

  it('keeps breathing off by default and applies duration live when opted in', async () => {
    applyTheme('dark')
    setCustomTheme(harbor)
    await settle()
    expect(root.dataset.themeBreathe).toBeUndefined()
    expect(root.style.getPropertyValue('--theme-breathe-duration')).toBe('')

    setCustomTheme({ ...harbor, breathe: true, breatheSpeed: 2 })
    await settle()
    expect(root.dataset.themeBreathe).toBe('')
    expect(root.style.getPropertyValue('--theme-breathe-duration')).toBe('7.00s')
    expect(breatheDurationCss(0.25)).toBe('56.00s')
    expect(breatheDurationCss(3)).toBe('4.67s')

    localStorage.setItem(CUSTOM_THEME_KEY, JSON.stringify({ ...harbor, breathe: true, breatheSpeed: 99 }))
    expect(readCustomTheme().breatheSpeed).toBe(3)
    localStorage.setItem(CUSTOM_THEME_KEY, JSON.stringify({ ...harbor, breathe: true, breatheSpeed: 0.01 }))
    expect(readCustomTheme().breatheSpeed).toBe(0.25)

    applyTheme('light')
    await settle()
    expect(root.dataset.themeBreathe).toBeUndefined()
    expect(root.style.getPropertyValue('--theme-breathe-duration')).toBe('')
  })

  it('drops legacy top-level wash flags from stored choices and still applies the theme wash', () => {
    for (const legacyWash of [false, true]) {
      localStorage.setItem(CUSTOM_THEME_KEY, JSON.stringify({ ...harbor, wash: legacyWash }))
      const choice = readCustomTheme()
      expect(Object.keys(choice).sort()).toEqual(['breathe', 'breatheSpeed', 'dark', 'light'])
      expect('wash' in choice).toBe(false)
      expect(choice.breathe).toBe(false)
      expect(choice.breatheSpeed).toBe(1)
      applyCustomTheme('dark', choice)
      expect(root.dataset.themeWash).toBe('')
      expect(root.dataset.themeBreathe).toBeUndefined()
      expect(root.style.getPropertyValue('--theme-wash')).toBe(washCss(harbor.dark!.wash!))
    }
  })

  it('forgets the choice when both modes go back to Paper', () => {
    setCustomTheme(harbor)
    expect(readCustomTheme().dark?.name).toBe('Harbor night')
    setCustomTheme({ light: null, dark: null })
    expect(localStorage.getItem(CUSTOM_THEME_KEY)).toBeNull()
  })
})
