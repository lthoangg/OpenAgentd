/**
 * Declarative, sandbox-safe host theme & 4-color gradient overlay runtime for
 * OpenAgentd plugins (`ui.setTheme`).
 *
 * Security model: plugins send ONLY structured JSON (allowlisted OpenAgentd
 * CSS custom property names with validated hex/rgb/rgba colors + numeric
 * gradient stops/angles/breathe parameters). No raw CSS or scripts are ever
 * injected into the host DOM.
 */

import type { PluginContribution, PluginThemeSpec } from '@/api/client'
import { applyTheme, readStoredPreference, resolveTheme } from '@/lib/theme'

type RgbTuple = [number, number, number]
type ComponentKey = 'chat' | 'sidebar' | 'review' | 'terminal' | 'bars' | 'selection' | 'syntax'

const COMPONENT_KEYS: readonly ComponentKey[] = [
  'chat',
  'sidebar',
  'review',
  'terminal',
  'bars',
  'selection',
  'syntax',
]

const ALLOWED_TOKENS = new Set<string>([
  '--bg-stage',
  '--bg-page',
  '--bg-sidebar',
  '--bg-card',
  '--bg-input',
  '--bg-key',
  '--bg-send',
  '--color-surface',
  '--color-surface-2',
  '--color-border-subtle',
  '--color-border',
  '--color-border-strong',
  '--color-text',
  '--color-text-2',
  '--color-text-muted',
  '--color-text-subtle',
  '--color-text-on-accent',
  '--color-accent',
  '--color-overlay',
  '--color-fill-selected',
  '--color-text-on-selected',
  '--color-thumb',
  '--color-thumb-edge',
  '--color-fill-highlight',
  '--color-text-on-highlight',
  '--color-fill-key-hover',
  '--color-fill-danger',
  '--color-text-on-danger',
  '--bg-tooltip',
  '--color-tooltip-text',
  '--color-tooltip-border',
  '--accent-blue',
  '--accent-green',
  '--accent-green-soft',
  '--accent-green-text',
  '--accent-orange',
  '--accent-orange-soft',
  '--accent-orange-text',
  '--accent-pink',
  '--accent-purple',
  '--accent-red',
  '--color-syn-comment',
  '--color-syn-keyword',
  '--color-syn-function',
  '--color-syn-string',
  '--color-syn-number',
  '--color-syn-type',
  '--color-syn-operator',
  '--focus-outline',
  '--logo-signal',
])

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const RGB_COLOR = /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/
const BACKDROP_ID = 'oa-plugin-aurora-backdrop'

export function isSafeColor(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return HEX_COLOR.test(trimmed) || RGB_COLOR.test(trimmed)
}

export function sanitizeTokens(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (ALLOWED_TOKENS.has(key) && isSafeColor(val)) {
      out[key] = val.trim()
    }
  }
  return out
}

function clampByte(n: unknown): number {
  const num = Number(n)
  if (!Number.isFinite(num)) return 0
  return Math.max(0, Math.min(255, Math.round(num)))
}

function sanitizeStops(raw: unknown): [RgbTuple, RgbTuple, RgbTuple, RgbTuple] | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null
  const out: RgbTuple[] = []
  for (const item of raw) {
    if (!Array.isArray(item) || item.length !== 3) return null
    out.push([clampByte(item[0]), clampByte(item[1]), clampByte(item[2])])
  }
  return out as [RgbTuple, RgbTuple, RgbTuple, RgbTuple]
}

function rgba([r, g, b]: RgbTuple, alpha: number): string {
  const clamped = Math.max(0.02, Math.min(0.78, alpha))
  return `rgba(${r}, ${g}, ${b}, ${clamped.toFixed(2)})`
}

function rgbToHex([r, g, b]: RgbTuple): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => clampByte(v).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  )
}

function rgbToHsl([r, g, b]: RgbTuple): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l * 100]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
  else if (max === gn) h = (bn - rn) / d + 2
  else h = (rn - gn) / d + 4
  return [h * 60, s * 100, l * 100]
}

function hslToRgb(h: number, s: number, l: number): RgbTuple {
  const hue = ((h % 360) + 360) % 360
  const sat = s / 100
  const lit = l / 100
  const k = (n: number) => (n + hue / 30) % 12
  const a = sat * Math.min(lit, 1 - lit)
  const f = (n: number) => lit - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return [Math.round(255 * f(0)), Math.round(255 * f(8)), Math.round(255 * f(4))]
}

function toReadableSyntaxRgb(rgb: RgbTuple, isDark: boolean): RgbTuple {
  const [h, s, l] = rgbToHsl(rgb)
  if (isDark) return hslToRgb(h, Math.max(86, Math.min(98, s + 14)), Math.max(74, Math.min(86, l + 8)))
  return hslToRgb(h, Math.max(82, Math.min(96, s + 14)), Math.max(22, Math.min(35, l - 8)))
}

function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ]
}

function shiftStops(stops: [RgbTuple, RgbTuple, RgbTuple, RgbTuple], phase: number): [RgbTuple, RgbTuple, RgbTuple, RgbTuple] {
  const shift = ((phase % 4) + 4) % 4
  const idx = Math.floor(shift)
  const frac = shift - idx
  return [0, 1, 2, 3].map((i) => lerpRgb(stops[(i + idx) % 4], stops[(i + idx + 1) % 4], frac)) as [
    RgbTuple,
    RgbTuple,
    RgbTuple,
    RgbTuple,
  ]
}

interface Coords {
  p1x: number
  p1y: number
  p2x: number
  p2y: number
  p3x: number
  p3y: number
  p4x: number
  p4y: number
}

function buildMeshCss(
  stops: [RgbTuple, RgbTuple, RgbTuple, RgbTuple],
  baseAngle: number,
  k: number,
  c: Coords,
): string {
  const [c1, c2, c3, c4] = stops
  const base = `linear-gradient(${Math.round(baseAngle)}deg, ${rgba(c1, 0.14 * k)} 0%, ${rgba(c2, 0.11 * k)} 33%, ${rgba(c3, 0.11 * k)} 66%, ${rgba(c4, 0.16 * k)} 100%)`
  return [
    `radial-gradient(ellipse 75% 55% at ${c.p1x}% ${c.p1y}%, ${rgba(c1, 0.18 * k)} 0%, transparent 70%)`,
    `radial-gradient(ellipse 65% 75% at ${c.p2x}% ${c.p2y}%, ${rgba(c2, 0.18 * k)} 0%, transparent 72%)`,
    `radial-gradient(ellipse 75% 60% at ${c.p3x}% ${c.p3y}%, ${rgba(c3, 0.18 * k)} 0%, transparent 72%)`,
    `radial-gradient(ellipse 70% 70% at ${c.p4x}% ${c.p4y}%, ${rgba(c4, 0.22 * k)} 0%, transparent 75%)`,
    base,
  ].join(', ')
}

function buildBarCss(stops: [RgbTuple, RgbTuple, RgbTuple, RgbTuple], angle: number, k: number): string {
  const [c1, c2, c3, c4] = stops
  return `linear-gradient(${Math.round(angle)}deg, ${rgba(c1, 0.2 * k)} 0%, ${rgba(c2, 0.15 * k)} 33%, ${rgba(c3, 0.15 * k)} 66%, ${rgba(c4, 0.22 * k)} 100%)`
}

function buildSideCss(stops: [RgbTuple, RgbTuple, RgbTuple, RgbTuple], angle: number, k: number): string {
  const [c1, c2, c3, c4] = stops
  return `linear-gradient(${Math.round(angle)}deg, ${rgba(c1, 0.16 * k)} 0%, ${rgba(c2, 0.13 * k)} 33%, ${rgba(c3, 0.13 * k)} 66%, ${rgba(c4, 0.16 * k)} 100%)`
}

function buildTerminalCss(stops: [RgbTuple, RgbTuple, RgbTuple, RgbTuple], angle: number, k: number): string {
  const [c1, c2, c3, c4] = stops
  return [
    `radial-gradient(ellipse 65% 85% at 12% 20%, ${rgba(c1, 0.18 * k)} 0%, transparent 70%)`,
    `radial-gradient(ellipse 60% 80% at 88% 80%, ${rgba(c2, 0.18 * k)} 0%, transparent 70%)`,
    `radial-gradient(ellipse 55% 65% at 50% 50%, ${rgba(c3, 0.18 * k)} 0%, transparent 75%)`,
    `linear-gradient(${Math.round(angle)}deg, ${rgba(c2, 0.07 * k)} 0%, ${rgba(c3, 0.13 * k)} 50%, ${rgba(c4, 0.18 * k)} 100%)`,
  ].join(', ')
}

const APPLIED_VARS = new Set<string>()
const GRADIENT_VARS = [
  '--oa-g-workbench-mesh',
  '--oa-g-chat-mesh',
  '--oa-g-sidebar-mesh',
  '--oa-g-sidebar-side',
  '--oa-g-review-mesh',
  '--oa-g-terminal-panel',
  '--oa-g-bars-bar',
  '--oa-g-sel-tint',
]

let breatheTimer: ReturnType<typeof setInterval> | null = null
let breathePhase = 0
let morphSource: [RgbTuple, RgbTuple, RgbTuple, RgbTuple] | null = null
let morphTarget: [RgbTuple, RgbTuple, RgbTuple, RgbTuple] | null = null
let morphProgress = 0
let appearanceForced = false

function setRootVar(root: HTMLElement, key: string, value: string): void {
  root.style.setProperty(key, value)
  APPLIED_VARS.add(key)
}

function ensureBackdrop(): HTMLElement {
  let el = document.getElementById(BACKDROP_ID)
  if (!el) {
    el = document.createElement('div')
    el.id = BACKDROP_ID
    el.setAttribute('aria-hidden', 'true')
    document.body.prepend(el)
  }
  return el
}

function removeBackdrop(): void {
  document.getElementById(BACKDROP_ID)?.remove()
}

export function clearPluginTheme(): void {
  if (breatheTimer !== null) {
    clearInterval(breatheTimer)
    breatheTimer = null
  }
  morphSource = null
  morphTarget = null
  morphProgress = 0

  if (typeof document === 'undefined') return
  const root = document.documentElement
  for (const key of APPLIED_VARS) {
    root.style.removeProperty(key)
  }
  APPLIED_VARS.clear()
  for (const key of GRADIENT_VARS) {
    root.style.removeProperty(key)
  }
  root.classList.remove('oa-plugin-gradient-active', 'oa-plugin-gradient-split', 'oa-plugin-no-selection', 'oa-plugin-no-bars')
  for (const key of COMPONENT_KEYS) {
    root.classList.remove(`oa-plugin-custom-${key}`)
  }
  removeBackdrop()

  if (appearanceForced) {
    appearanceForced = false
    applyTheme(resolveTheme(readStoredPreference()))
  }
}

function paintGradientFrame(
  spec: NonNullable<PluginThemeSpec['gradient']>,
  stops: [RgbTuple, RgbTuple, RgbTuple, RgbTuple],
  angles: { base: number; bar: number; side: number; panel: number },
  k: number,
  coords: Coords,
  baseTokens: Record<string, string>,
): void {
  const root = document.documentElement
  const comps = spec.components ?? {}

  const resolveCompStops = (key: ComponentKey): [RgbTuple, RgbTuple, RgbTuple, RgbTuple] | null => {
    const c = comps[key]
    if (c && c.enabled === false) return null
    const custom = sanitizeStops(c?.customStops)
    return custom ?? stops
  }

  const workbenchMesh = buildMeshCss(stops, angles.base, k, coords)
  setRootVar(root, '--oa-g-workbench-mesh', workbenchMesh)

  const chatStops = resolveCompStops('chat')
  setRootVar(root, '--oa-g-chat-mesh', chatStops ? buildMeshCss(chatStops, angles.base, k, coords) : 'none')

  const sidebarStops = resolveCompStops('sidebar')
  setRootVar(root, '--oa-g-sidebar-mesh', sidebarStops ? buildMeshCss(sidebarStops, angles.base, k, coords) : 'none')
  setRootVar(root, '--oa-g-sidebar-side', sidebarStops ? buildSideCss(sidebarStops, angles.side, k) : 'none')

  const reviewStops = resolveCompStops('review')
  setRootVar(root, '--oa-g-review-mesh', reviewStops ? buildMeshCss(reviewStops, angles.base, k, coords) : 'none')

  const termStops = resolveCompStops('terminal')
  setRootVar(root, '--oa-g-terminal-panel', termStops ? buildTerminalCss(termStops, angles.panel, k) : 'none')

  const barStops = resolveCompStops('bars')
  setRootVar(root, '--oa-g-bars-bar', barStops ? buildBarCss(barStops, angles.bar, k) : 'none')

  const selStops = resolveCompStops('selection')
  setRootVar(root, '--oa-g-sel-tint', selStops ? rgba(selStops[3], 0.28 * k) : 'transparent')

  const synStops = resolveCompStops('syntax')
  if (synStops && spec.syntaxMode === 'palette') {
    const isDark = root.classList.contains('dark')
    const synHex = synStops.map((s) => rgbToHex(toReadableSyntaxRgb(s, isDark)))
    setRootVar(root, '--color-syn-keyword', synHex[0])
    setRootVar(root, '--color-syn-type', synHex[1])
    setRootVar(root, '--color-syn-string', synHex[2])
    setRootVar(root, '--color-syn-function', synHex[3])
    setRootVar(root, '--color-syn-number', synHex[0])
    setRootVar(root, '--color-syn-operator', synHex[1])
  } else {
    for (const synKey of [
      '--color-syn-keyword',
      '--color-syn-type',
      '--color-syn-string',
      '--color-syn-function',
      '--color-syn-number',
      '--color-syn-operator',
    ]) {
      if (baseTokens[synKey]) setRootVar(root, synKey, baseTokens[synKey])
      else root.style.removeProperty(synKey)
    }
  }
}

export function applyPluginTheme(spec: PluginThemeSpec | null): void {
  clearPluginTheme()
  if (!spec || typeof document === 'undefined') return

  const root = document.documentElement

  // 1. Optional appearance polarity override (e.g. selecting Glacier Dark built-in theme)
  if (spec.appearance === 'light' || spec.appearance === 'dark') {
    appearanceForced = true
    applyTheme(spec.appearance)
  }

  // 2. Sanitized CSS custom property overrides
  const safeTokens = sanitizeTokens(spec.tokens)
  for (const [key, val] of Object.entries(safeTokens)) {
    setRootVar(root, key, val)
  }

  // 3. Optional 4-color gradient mesh + Breathing Aurora
  const grad = spec.gradient
  const stops = grad && grad.enabled ? sanitizeStops(grad.stops) : null
  if (!grad || !grad.enabled || !stops) return

  ensureBackdrop()
  root.classList.add('oa-plugin-gradient-active')
  root.classList.toggle('oa-plugin-gradient-split', grad.seamless === false)

  const comps = grad.components ?? {}
  for (const key of COMPONENT_KEYS) {
    const c = comps[key]
    const isCustomized = Boolean(c && (c.enabled === false || sanitizeStops(c.customStops)))
    root.classList.toggle(`oa-plugin-custom-${key}`, isCustomized)
  }
  root.classList.toggle('oa-plugin-no-selection', comps.selection?.enabled === false)
  root.classList.toggle('oa-plugin-no-bars', comps.bars?.enabled === false)

  const baseAngles = {
    base: Number.isFinite(grad.angles?.base) ? grad.angles!.base : 135,
    bar: Number.isFinite(grad.angles?.bar) ? grad.angles!.bar : 90,
    side: Number.isFinite(grad.angles?.side) ? grad.angles!.side : 165,
    panel: Number.isFinite(grad.angles?.panel) ? grad.angles!.panel : 105,
  }
  const baseK = Math.max(0.2, Math.min(3.0, Number(grad.intensity) || 1.0))
  const defaultCoords: Coords = { p1x: 15, p1y: 15, p2x: 85, p2y: 25, p3x: 25, p3y: 85, p4x: 85, p4y: 85 }

  paintGradientFrame(grad, stops, baseAngles, baseK, defaultCoords, safeTokens)

  const breathe = grad.breathe
  if (breathe?.enabled) {
    const speedMult = Math.max(20, Math.min(300, Number(breathe.speedPct) || 100)) / 100
    const morphPool = (breathe.morphPool ?? [])
      .map((entry) => sanitizeStops(entry?.stops))
      .filter((s): s is [RgbTuple, RgbTuple, RgbTuple, RgbTuple] => s !== null)

    breatheTimer = setInterval(() => {
      if (document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus())) return
      breathePhase += 0.036 * speedMult

      let currentStops = stops
      if (breathe.morph && morphPool.length > 1) {
        if (!morphSource || !morphTarget) {
          morphSource = stops
          morphTarget = morphPool[Math.floor(Math.random() * morphPool.length)]
          morphProgress = 0
        }
        morphProgress += 0.0056 * speedMult
        if (morphProgress >= 1) {
          morphSource = morphTarget
          morphTarget = morphPool[Math.floor(Math.random() * morphPool.length)]
          morphProgress = 0
          currentStops = morphSource
        } else {
          const smoothT = morphProgress * morphProgress * (3 - 2 * morphProgress)
          currentStops = [0, 1, 2, 3].map((i) => lerpRgb(morphSource![i], morphTarget![i], smoothT)) as [
            RgbTuple,
            RgbTuple,
            RgbTuple,
            RgbTuple,
          ]
        }
      }

      const liveStops = breathe.shimmer ? shiftStops(currentStops, breathePhase * 0.16) : currentStops
      const liveK = breathe.pulse
        ? Math.max(0.15, Math.min(3.4, baseK * (1 + Math.sin(breathePhase * 0.78) * 0.24)))
        : baseK
      const coords: Coords = breathe.wave
        ? {
            p1x: Math.round(15 + Math.sin(breathePhase * 0.9) * 14),
            p1y: Math.round(15 + Math.sin(breathePhase * 0.75) * 13),
            p2x: Math.round(85 - Math.sin(breathePhase * 0.85) * 14),
            p2y: Math.round(25 + Math.sin(breathePhase * 1.05) * 14),
            p3x: Math.round(25 + Math.sin(breathePhase * 0.7) * 14),
            p3y: Math.round(85 - Math.sin(breathePhase * 0.8) * 13),
            p4x: Math.round(85 - Math.sin(breathePhase * 0.65) * 14),
            p4y: Math.round(85 - Math.sin(breathePhase * 0.95) * 13),
          }
        : defaultCoords
      const liveAngles = breathe.wave
        ? {
            base: baseAngles.base + Math.sin(breathePhase * 0.65) * 32,
            bar: baseAngles.bar + Math.sin(breathePhase * 0.8) * 24,
            side: baseAngles.side + Math.sin(breathePhase * 0.55) * 28,
            panel: baseAngles.panel + Math.sin(breathePhase * 0.7) * 28,
          }
        : baseAngles

      paintGradientFrame(grad, liveStops, liveAngles, liveK, coords, safeTokens)
    }, 100)
  }
}

/** Match an Alt+Shift+<Key> keyboard event against a plugin theme's declared shortcut map. */
export function matchPluginThemeShortcut(
  event: KeyboardEvent,
  contribution: PluginContribution,
): string | null {
  const shortcuts = contribution.theme?.shortcuts
  if (!shortcuts || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return null
  const target = event.target as HTMLElement | null
  if (target?.closest?.('.xterm')) return null

  const candidates: string[] = []
  if (event.code.startsWith('Key') && event.code.length === 4) {
    candidates.push(`Alt+Shift+${event.code.slice(3)}`)
  } else if (event.code.startsWith('Digit') && event.code.length === 6) {
    candidates.push(`Alt+Shift+${event.code.slice(5)}`)
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    candidates.push(`Alt+Shift+${event.key}`)
  }
  for (const combo of candidates) {
    const cmdId = shortcuts[combo]
    if (typeof cmdId === 'string' && contribution.commands.some((c) => c.id === cmdId)) {
      return cmdId
    }
  }
  return null
}
