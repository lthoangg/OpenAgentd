/**
 * A picked theme reaches the page only as the set for the mode in use,
 * only as checked colour tokens, and its wash automatically when defined.
 */
import { afterEach, describe, expect, it } from 'bun:test'

import { CUSTOM_THEME_EVENT, CUSTOM_THEME_KEY, DRIFT_ANIMATION, alignDrift, applyCustomTheme, driftDurationCss, readCustomTheme, setCustomTheme, washCss, type CustomThemeChoice } from '@/lib/custom-theme'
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

  it('drifts the wash only while the set in use says drift: true', async () => {
    const drifting: CustomThemeChoice = { ...harbor, dark: { ...harbor.dark!, wash: { ...harbor.dark!.wash!, drift: true } } }
    applyTheme('dark')
    setCustomTheme(drifting)
    expect(root.dataset.themeDrift).toBe('')

    // The light set has no wash: nothing to drift.
    applyTheme('light')
    await settle()
    expect(root.dataset.themeDrift).toBeUndefined()

    // A theme without the field stays still.
    applyTheme('dark')
    setCustomTheme(harbor)
    expect(root.dataset.themeWash).toBe('')
    expect(root.dataset.themeDrift).toBeUndefined()

    // Only true turns it on, even from storage.
    localStorage.setItem(CUSTOM_THEME_KEY, JSON.stringify({ ...harbor, dark: { ...harbor.dark, wash: { ...harbor.dark!.wash, drift: 'yes' } } }))
    applyCustomTheme('dark')
    expect(root.dataset.themeDrift).toBeUndefined()
  })

  it('supports overriding drift on/off and scaling --motion-drift with driftSpeed', async () => {
    applyTheme('dark')
    setCustomTheme({ ...harbor, drift: true, driftSpeed: 2 })
    await settle()
    expect(root.dataset.themeDrift).toBe('')
    expect(root.style.getPropertyValue('--motion-drift')).toBe('10000ms')
    expect(driftDurationCss(0.25)).toBe('80000ms')
    expect(driftDurationCss(3)).toBe('6667ms')

    setCustomTheme({ ...harbor, drift: false, driftSpeed: 2 })
    await settle()
    expect(root.dataset.themeDrift).toBeUndefined()
    expect(root.style.getPropertyValue('--motion-drift')).toBe('')

    localStorage.setItem(CUSTOM_THEME_KEY, JSON.stringify({ ...harbor, drift: true, driftSpeed: 99 }))
    expect(readCustomTheme().driftSpeed).toBe(3)
    localStorage.setItem(CUSTOM_THEME_KEY, JSON.stringify({ ...harbor, drift: true, driftSpeed: 0.01 }))
    expect(readCustomTheme().driftSpeed).toBe(0.25)
  })

  it('drops legacy top-level wash flags from stored choices and still applies the theme wash', () => {
    for (const legacyWash of [false, true]) {
      localStorage.setItem(CUSTOM_THEME_KEY, JSON.stringify({ ...harbor, wash: legacyWash }))
      const choice = readCustomTheme()
      expect(Object.keys(choice).sort()).toEqual(['dark', 'light'])
      expect('wash' in choice).toBe(false)
      applyCustomTheme('dark', choice)
      expect(root.dataset.themeWash).toBe('')
      expect(root.style.getPropertyValue('--theme-wash')).toBe(washCss(harbor.dark!.wash!))
    }
  })

  it('starts every surface drift at one time origin and leaves other animations alone', () => {
    // A surface that opened later started its copy later; aligned, all share one phase.
    const late = { animationName: DRIFT_ANIMATION, startTime: 6400 } as unknown as Animation
    const first = { animationName: DRIFT_ANIMATION, startTime: 0 } as unknown as Animation
    const shimmer = { animationName: 'oa-shimmer', startTime: 6400 } as unknown as Animation
    alignDrift([late, first, shimmer])
    expect(late.startTime).toBe(0)
    expect(first.startTime).toBe(0)
    expect(shimmer.startTime).toBe(6400)
  })

  it('forgets the choice when both modes go back to Paper', () => {
    setCustomTheme(harbor)
    expect(readCustomTheme().dark?.name).toBe('Harbor night')
    setCustomTheme({ light: null, dark: null })
    expect(localStorage.getItem(CUSTOM_THEME_KEY)).toBeNull()
  })
})
