/**
 * The notch, the pet, the tray popup and the widgets each keep a size or a
 * timing in more than one language (Rust for the window, TypeScript for
 * the page, CSS for the drawing, Swift and Kotlin for the widgets). Nothing
 * shares code across them, so these read the sources and hold the copies
 * to each other.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { CANVAS_HEIGHT, CANVAS_WIDTH, EAR_WIDTH, WING_WIDTH } from '@/island/status'
import { DURATIONS_S } from '@/lib/motion'
import { DUST_MS, FOLD_MS, JUMP_CROUCH_MS, JUMP_LOOK_MS, LAND_MS, PET_HEIGHT } from '@/pet/state'
import { meterTone } from '@/tray/usage'

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../../../${path}`, import.meta.url)), 'utf8')

/** The number `pattern` captures in `source`; a pattern that finds nothing fails the test. */
function num(source: string, pattern: RegExp): number {
  const found = pattern.exec(source)?.[1]
  if (found === undefined) throw new Error(`not found: ${pattern}`)
  return Number(found)
}

describe('the notch', () => {
  const css = read('web/src/island/island.css')
  const rust = read('desktop/src-tauri/src/island/geometry.rs')

  it('draws its ears and wings at the widths the page measures with', () => {
    expect(num(css, /--island-ear:\s*(\d+)px/)).toBe(EAR_WIDTH)
    expect(num(css, /--island-wing:\s*(\d+)px/)).toBe(WING_WIDTH)
  })

  it('lives in a window the size the page lays out for', () => {
    expect(num(rust, /pub const CANVAS_WIDTH: f64 = ([\d.]+);/)).toBe(CANVAS_WIDTH)
    expect(num(rust, /pub const CANVAS_HEIGHT: f64 = ([\d.]+);/)).toBe(CANVAS_HEIGHT)
  })

  it('keeps its window up for as long as the pill takes to shrink in', () => {
    const closing = /\.island\[data-open="false"\] \.island-body \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect([...closing.matchAll(/var\(--motion-([a-z]+)\)/g)].map((m) => m[1])).toEqual(['base', 'base', 'base', 'base'])
    expect(read('web/src/island/Island.tsx')).toContain('const EXIT_MS = DURATIONS_S.base * 1000')
    expect(num(read('web/src/styles/tokens.css'), /--motion-base:\s*(\d+)ms/)).toBe(DURATIONS_S.base * 1000)
  })
})

describe('the pet', () => {
  const css = read('web/src/pet/pet.css')
  const rust = read('desktop/src-tauri/src/pet/geometry.rs')

  it('animates for as long as the page waits', () => {
    expect(num(css, /--pet-fold:\s*(\d+)ms/)).toBe(FOLD_MS)
    expect(num(css, /--pet-jump-look:\s*(\d+)ms/)).toBe(JUMP_LOOK_MS)
    expect(num(css, /--pet-jump-crouch:\s*(\d+)ms/)).toBe(JUMP_CROUCH_MS)
    expect(num(css, /--pet-land:\s*(\d+)ms/)).toBe(LAND_MS)
    expect(num(css, /--pet-dust:\s*(\d+)ms/)).toBe(DUST_MS)
  })

  it('is as tall to the shell that places it as to the page that draws it', () => {
    expect(num(rust, /const PET_HEIGHT: f64 = ([\d.]+);/)).toBe(PET_HEIGHT)
  })
})

describe('the tray popup', () => {
  const css = read('web/src/tray/tray.css')
  const popup = read('desktop/src-tauri/src/tray_popup.rs')
  const menu = read('desktop/src-tauri/src/menu.rs')
  const usage = read('desktop/src-tauri/src/usage.rs')

  it('stops growing where its window does', () => {
    expect(num(css, /max-height:\s*(\d+)px/)).toBe(num(popup, /const TRAY_MAX_HEIGHT: f64 = ([\d.]+);/))
  })

  it('refreshes on opening no more often than the native menu does', () => {
    expect(num(popup, /const USAGE_OPEN_REFRESH_GAP: Duration = Duration::from_secs\((\d+)\);/))
      .toBe(num(menu, /const USAGE_TRAY_OPEN_MIN_GAP: Duration = Duration::from_secs\((\d+)\);/))
  })

  it('turns orange and red at the percentages the native menu marks', () => {
    const glyph = /fn status_glyph\(percent: f64\)[\s\S]*?\n}/.exec(usage)?.[0] ?? ''
    const [crit, warn] = [...glyph.matchAll(/percent >= ([\d.]+)/g)].map((m) => Number(m[1]))
    expect([warn, crit]).toEqual([70, 90])
    expect([meterTone(warn - 0.1), meterTone(warn), meterTone(crit - 0.1), meterTone(crit)]).toEqual(['ok', 'warn', 'warn', 'crit'])
    expect(num(usage, /pub const CRITICAL_USAGE_PERCENT: f64 = ([\d.]+);/)).toBe(crit)
  })
})

describe('the widgets', () => {
  it('trust "Running" for the same time on both phones', () => {
    const swift = read('mobile/ios-widget/Shared/WidgetRules.swift')
    const kotlin = read('mobile/android-plugin/android/src/main/java/Widgets.kt')
    const iosMinutes = num(swift, /let widgetStatusFreshFor: TimeInterval = (\d+) \* 60\b/)
    const androidMinutes = num(kotlin, /private const val STATUS_FRESH_MS = (\d+) \* 60_000L/)
    expect(iosMinutes).toBe(30)
    expect(androidMinutes).toBe(iosMinutes)
  })

  // Android draws the home-screen widgets from colour resources, not the CSS,
  // so each is held to the app token it stands for, in both themes.
  it('paint the Android widgets in the app tokens', () => {
    const tokens = read('web/src/styles/tokens.css')
    const block = (theme: string) => {
      const at = tokens.indexOf(`:root.${theme} {`)
      return new Map([...tokens.slice(at, tokens.indexOf('\n}', at)).matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]))
    }
    const token = (vars: Map<string, string>, name: string): string => {
      const value = vars.get(name) ?? ''
      const ref = /^var\((--[\w-]+)\)$/.exec(value)
      return ref ? token(vars, ref[1]!) : value
    }
    /** An rgba() over an opaque hex, as the one colour Android can draw. */
    const flatten = (rgba: string, under: string) => {
      const [r, g, b, a] = /rgba\(([^)]*)\)/i.exec(rgba)![1]!.split(',').map(Number)
      const base = [1, 3, 5].map((i) => parseInt(under.slice(i, i + 2), 16))
      return `#${[r, g, b].map((c, i) => Math.round(c! * a! + base[i]! * (1 - a!)).toString(16).padStart(2, '0')).join('')}`.toUpperCase()
    }
    for (const [theme, dir] of [['light', 'values'], ['dark', 'values-night']] as const) {
      const vars = block(theme)
      const t = (name: string) => token(vars, name).toUpperCase()
      const xml = read(`mobile/android-plugin/android/src/main/res/${dir}/openagentd_widget_colors.xml`)
      const res = Object.fromEntries([...xml.matchAll(/<color name="openagentd_widget_(\w+)">(#[0-9A-Fa-f]{6,8})<\/color>/g)].map((m) => [m[1], m[2]!.toUpperCase()]))
      expect({ theme, res }).toEqual({
        theme,
        res: {
          bg: t('--bg-card'),
          border: t('--color-border-subtle'),
          text: t('--color-text'),
          muted: t('--color-text-muted'),
          button_bg: t('--color-accent'),
          button_text: t('--color-text-on-accent'),
          needs_bg: t('--accent-orange-soft'),
          needs_text: t('--accent-orange-text'),
          running_bg: t('--bg-key'),
          running_text: t('--color-text-2'),
          idle_bg: t('--bg-card'),
          idle_text: t('--color-text-muted'),
          failed_bg: flatten(t('--color-error-subtle'), t('--bg-card')),
          failed_text: t('--color-error'),
        },
      })
    }
  })
})

/**
 * Before the page paints, the OS shows a window, a launch screen or a splash.
 * Each is painted the app's page colour (--bg-page) in both themes, so a launch
 * never flashes a second paper (design/desktop.md → Boot surface).
 */
describe('first paint', () => {
  const tokens = read('web/src/styles/tokens.css')
  const page = (theme: 'light' | 'dark') =>
    (new RegExp(`:root\\.${theme}\\s*\\{[^}]*?--bg-page:\\s*(#[0-9A-Fa-f]{6})`).exec(tokens)?.[1] ?? '').toUpperCase()
  const light = page('light')
  const dark = page('dark')
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  /** Every Color(0x.., 0x.., 0x.., 0xff) in a Rust source, as #RRGGBB. */
  const rustColours = (src: string) =>
    [...src.matchAll(/Color\(0x([0-9a-f]{2}), 0x([0-9a-f]{2}), 0x([0-9a-f]{2}), 0xff\)/gi)].map((m) => `#${m[1]}${m[2]}${m[3]}`.toUpperCase())

  it('reads the page colours it holds the shells to', () => {
    expect([light, dark]).toEqual(['#FBF9F5', '#15110D'])
  })

  it('opens the desktop and mobile windows on paper', () => {
    for (const conf of ['desktop/src-tauri/tauri.conf.json', 'mobile/src-tauri/tauri.conf.json']) {
      const colour = (/"backgroundColor":\s*"(#[0-9A-Fa-f]{6})"/.exec(read(conf))?.[1] ?? '').toUpperCase()
      expect({ conf, colour }).toEqual({ conf, colour: light })
    }
    expect(rustColours(read('desktop/src-tauri/src/window.rs'))).toEqual([dark, light])
    expect(rustColours(read('mobile/src-tauri/src/theme.rs'))).toEqual([dark, light])
    const kotlin = /if \(dark\) 0xFF([0-9A-F]{6})\.toInt\(\) else 0xFF([0-9A-F]{6})\.toInt\(\)/.exec(read('mobile/android-plugin/android/src/main/java/ShellPlugin.kt'))
    expect([`#${kotlin?.[1]}`, `#${kotlin?.[2]}`]).toEqual([dark, light])
  })

  it('paints the launch screen and the splash the same paper', () => {
    const ios = read('mobile/scripts/patch-launch-screen.sh')
    const components = (name: string) =>
      (new RegExp(`^${name} = \\(([^)]*)\\)`, 'm').exec(ios)?.[1] ?? '').split(',').map((v) => Math.round(Number(v.trim().replace(/"/g, '')) * 255))
    expect([components('LIGHT'), components('DARK')]).toEqual([rgb(light), rgb(dark)])
    expect(read('mobile/scripts/patch-android-theme.sh')).toContain(`TONES = {"values": "#FF${light.slice(1)}", "values-night": "#FF${dark.slice(1)}"}`)
  })

  it('shows a preview that is still loading on paper', () => {
    for (const file of ['appv3/crates/preview/src/proxy.rs', 'native/shell-core/src/preview_relay.rs']) {
      const backgrounds = [...read(file).matchAll(/background:(#[0-9a-fA-F]{6})/g)].map((m) => m[1].toUpperCase())
      expect({ file, backgrounds }).toEqual({ file, backgrounds: [light, dark] })
    }
  })

  it('draws the boot loader Seal in the app ink', () => {
    const ink = (theme: 'light' | 'dark') =>
      (new RegExp(`:root\\.${theme}\\s*\\{[^}]*?--color-text:\\s*(#[0-9A-Fa-f]{6})`).exec(tokens)?.[1] ?? '').toUpperCase()
    const html = read('web/index.html')
    const logo = (selector: string) =>
      (new RegExp(`${selector}\\s*\\{[^}]*?color:\\s*(#[0-9A-Fa-f]{6})`).exec(html)?.[1] ?? '').toUpperCase()
    expect([logo('\\n      \\.app-boot-loader__logo'), logo('html\\.dark \\.app-boot-loader__logo')]).toEqual([ink('light'), ink('dark')])
  })
})
