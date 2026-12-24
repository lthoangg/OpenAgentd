/**
 * The theme picked in Settings → Appearance for light and for dark, kept
 * on this device as the token sets themselves, so the first paint already
 * has them (`public/theme-init.js` reads the same key; keep them in step).
 * The user's Light / Dark / System setting picks the set: once this module
 * is loaded (Settings, or `CustomThemeRefresh` when a theme is picked), it
 * re-applies whenever the html element's light/dark class changes. It stays
 * out of the startup bundle; the first frame is `theme-init.js`'s.
 *
 * Values were checked by the server (`appv3_core::theme`); they are checked
 * again here because local storage is not the server: only `--name` tokens
 * with hex or rgb()/rgba() colours reach the page.
 */
export const CUSTOM_THEME_KEY = 'oa.customTheme.v1'
/** Sent on `window` when a choice is saved, so the app starts following it (`routes/__root.tsx`). */
export const CUSTOM_THEME_EVENT = 'oa:custom-theme'

export interface CustomThemeSet {
  id: string
  name: string
  tokens: Record<string, string>
  /** Two to four [r, g, b] stops and a strength, when the theme has a wash; `drift` moves it slowly. */
  wash: { stops: [number, number, number][]; strength: number; drift?: boolean } | null
}

export interface CustomThemeChoice {
  light: CustomThemeSet | null
  dark: CustomThemeSet | null
  /** Optional override for wash drift; when omitted, follows the theme's own `wash.drift`. */
  drift?: boolean
  /** Speed multiplier for wash drift (0.25 to 3.0, default 1 = 100% of --motion-drift). */
  driftSpeed?: number
}

const NONE: CustomThemeChoice = { light: null, dark: null }
const TOKEN = /^--[a-z0-9-]{1,60}$/
const COLOR = /^(#[0-9a-f]{3}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$/i

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback
}

export function readCustomTheme(): CustomThemeChoice {
  try {
    const raw = JSON.parse(localStorage.getItem(CUSTOM_THEME_KEY) ?? 'null') as CustomThemeChoice | null
    if (!raw || typeof raw !== 'object') return NONE
    const out: CustomThemeChoice = { light: raw.light ?? null, dark: raw.dark ?? null }
    if (typeof raw.drift === 'boolean') out.drift = raw.drift
    if (raw.driftSpeed !== undefined) out.driftSpeed = clampNumber(raw.driftSpeed, 0.25, 3.0, 1)
    return out
  } catch {
    return NONE
  }
}

// The tokens on the page now: the first frame's come from theme-init.js.
let applied: string[] = typeof document === 'undefined' ? [] : (document.documentElement.dataset.themeTokens ?? '').split(' ').filter(Boolean)

/** The wash as a CSS gradient, from numbers only. */
export function washCss(wash: NonNullable<CustomThemeSet['wash']>): string {
  const alpha = Math.max(0.02, Math.min(0.3, 0.18 * wash.strength))
  const stops = wash.stops.map(([r, g, b]) => `rgba(${r | 0}, ${g | 0}, ${b | 0}, ${alpha.toFixed(3)})`)
  return `linear-gradient(135deg, ${stops.join(', ')})`
}

/** Cycle duration for wash drift scaled from the 20s --motion-drift baseline (0.25 to 3.0). */
export function driftDurationCss(speed = 1): string {
  const clamped = clampNumber(speed, 0.25, 3.0, 1)
  return `${Math.round(20000 / clamped)}ms`
}

/** Puts the chosen set for `resolved` on the page, and takes the other one off. */
export function applyCustomTheme(resolved: 'light' | 'dark', choice: CustomThemeChoice = readCustomTheme()): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  for (const key of applied) root.style.removeProperty(key)
  applied = []
  delete root.dataset.themeTokens
  const set = choice[resolved]
  for (const [key, value] of Object.entries(set?.tokens ?? {})) {
    if (!TOKEN.test(key) || typeof value !== 'string' || !COLOR.test(value.trim())) continue
    root.style.setProperty(key, value.trim())
    applied.push(key)
  }
  if (set?.wash) {
    root.style.setProperty('--theme-wash', washCss(set.wash))
    applied.push('--theme-wash')
    root.dataset.themeWash = ''
    const drifting = typeof choice.drift === 'boolean' ? choice.drift : set.wash.drift === true
    if (drifting) {
      root.dataset.themeDrift = ''
      const speed = clampNumber(choice.driftSpeed, 0.25, 3.0, 1)
      if (speed !== 1) {
        root.style.setProperty('--motion-drift', driftDurationCss(speed))
        applied.push('--motion-drift')
      }
      if (typeof document.getAnimations === 'function') alignDrift(document.getAnimations())
    } else {
      delete root.dataset.themeDrift
    }
  } else {
    delete root.dataset.themeWash
    delete root.dataset.themeDrift
  }
}

/** Saves the choice on this device and applies it to the mode in use. */
export function setCustomTheme(choice: CustomThemeChoice): void {
  try {
    if (!choice.light && !choice.dark) localStorage.removeItem(CUSTOM_THEME_KEY)
    else localStorage.setItem(CUSTOM_THEME_KEY, JSON.stringify(choice))
  } catch {
    // Storage unavailable: still apply for this page.
  }
  applyCustomTheme(document.documentElement.classList.contains('dark') ? 'dark' : 'light', choice)
  window.dispatchEvent(new Event(CUSTOM_THEME_EVENT))
}

// Follow the mode: `applyTheme` (lib/theme.ts) flips the html class; the
// tokens follow here. Setting style properties does not touch the class,
// so this never feeds itself.
if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
  new MutationObserver(() => applyCustomTheme(document.documentElement.classList.contains('dark') ? 'dark' : 'light')).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
}

/** The animation a drifting wash runs on every washed surface (styles/theme-wash.css). */
export const DRIFT_ANIMATION = 'oa-wash-drift'

/**
 * Starts every surface's drift at the same time origin, so a surface that
 * opens mid-cycle (Settings, a phone page) is in step with the ones behind it.
 */
export function alignDrift(animations: readonly Animation[]): void {
  for (const animation of animations) {
    if ((animation as CSSAnimation).animationName === DRIFT_ANIMATION && animation.startTime !== 0) animation.startTime = 0
  }
}

if (typeof document !== 'undefined' && typeof document.getAnimations === 'function') {
  alignDrift(document.getAnimations())
  document.addEventListener('animationstart', (event) => {
    if (event.animationName === DRIFT_ANIMATION && event.target instanceof Element) alignDrift(event.target.getAnimations())
  })
}
