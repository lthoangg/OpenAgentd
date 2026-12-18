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
  /** Two to four [r, g, b] stops and a strength, when the theme has a wash. */
  wash: { stops: [number, number, number][]; strength: number } | null
}

export interface CustomThemeChoice {
  light: CustomThemeSet | null
  dark: CustomThemeSet | null
  /** The theme's gradient wash is on (off until the user turns it on). */
  wash: boolean
  /** Multiplier for wash & gradient frame opacity (0.25..2.0, default 1 = 100%). */
  washIntensity?: number
  /** Gently drift the gradient wash and frames over time (opt-in; off under reduced motion). */
  breathe?: boolean
  /** Speed multiplier for Breathing aurora (0.25..3.0, default 1 = 100%). */
  breatheSpeed?: number
}

const NONE: CustomThemeChoice = { light: null, dark: null, wash: false, washIntensity: 1, breathe: false, breatheSpeed: 1 }
const TOKEN = /^--[a-z0-9-]{1,60}$/
const COLOR = /^(#[0-9a-f]{3}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$/i

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback
}

export function readCustomTheme(): CustomThemeChoice {
  try {
    const raw = JSON.parse(localStorage.getItem(CUSTOM_THEME_KEY) ?? 'null') as CustomThemeChoice | null
    return raw && typeof raw === 'object'
      ? {
          light: raw.light ?? null,
          dark: raw.dark ?? null,
          wash: raw.wash === true,
          washIntensity: clampNumber(raw.washIntensity, 0.25, 2.0, 1),
          breathe: raw.breathe === true,
          breatheSpeed: clampNumber(raw.breatheSpeed, 0.25, 3.0, 1),
        }
      : NONE
  } catch {
    return NONE
  }
}

// The tokens on the page now: the first frame's come from theme-init.js.
let applied: string[] = typeof document === 'undefined' ? [] : (document.documentElement.dataset.themeTokens ?? '').split(' ').filter(Boolean)

/** The wash as a CSS gradient, from numbers only. */
export function washCss(wash: NonNullable<CustomThemeSet['wash']>, intensity = 1): string {
  const scale = clampNumber(intensity, 0.25, 2.0, 1)
  const cap = scale > 1 ? 0.35 : 0.3
  const alpha = Math.max(0.02, Math.min(cap, 0.18 * wash.strength * scale))
  const stops = wash.stops.map(([r, g, b]) => `rgba(${r | 0}, ${g | 0}, ${b | 0}, ${alpha.toFixed(3)})`)
  return `linear-gradient(135deg, ${stops.join(', ')})`
}

/** Crisp 4-stop gradient border frame derived from the theme's wash stops. */
export function washBorderCss(wash: NonNullable<CustomThemeSet['wash']>, intensity = 1): string {
  const scale = clampNumber(intensity, 0.25, 2.0, 1)
  const alpha = Math.max(0.2, Math.min(0.85, 0.52 * Math.max(0.6, wash.strength) * scale))
  const stops = wash.stops.map(([r, g, b]) => `rgba(${r | 0}, ${g | 0}, ${b | 0}, ${alpha.toFixed(3)})`)
  return `linear-gradient(135deg, ${stops.join(', ')})`
}

/** Cycle duration for Breathing aurora derived from speed multiplier (0.25..3.0). */
export function breatheDurationCss(speed = 1): string {
  const clamped = clampNumber(speed, 0.25, 3.0, 1)
  return `${(14 / clamped).toFixed(2)}s`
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
  if (choice.wash && set?.wash) {
    const intensity = clampNumber(choice.washIntensity, 0.25, 2.0, 1)
    root.style.setProperty('--theme-wash', washCss(set.wash, intensity))
    root.style.setProperty('--theme-wash-border', washBorderCss(set.wash, intensity))
    applied.push('--theme-wash', '--theme-wash-border')
    root.dataset.themeWash = ''
    if (choice.breathe) {
      root.style.setProperty('--theme-breathe-duration', breatheDurationCss(choice.breatheSpeed))
      applied.push('--theme-breathe-duration')
      root.dataset.themeBreathe = ''
    } else {
      delete root.dataset.themeBreathe
    }
  } else {
    delete root.dataset.themeWash
    delete root.dataset.themeBreathe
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
