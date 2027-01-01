/**
 * The pairs the app actually draws (DESIGN.md → Colors), measured on the
 * regular tokens of both themes. Text reaches WCAG AA (4.5:1); dots, strokes
 * and a chosen segment reach 3:1. No new colours: each pair is fixed by
 * choosing which existing token goes where (design-lint keeps the call sites
 * to these choices).
 */
import { describe, expect, it } from 'bun:test'
import { contrast, luminance, readSrc } from '@/__tests__/helpers/rest/css'

const tokens = readSrc('styles/tokens.css')
const base = tokens.slice(0, tokens.indexOf('@media (prefers-contrast: more)'))

function rawThemeProps(selector: RegExp): Record<string, string> {
  const match = selector.exec(base)
  if (!match) throw new Error(`no rule for ${selector}`)
  const body = base.slice(base.indexOf('{', match.index) + 1, base.indexOf('\n}', match.index))
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
}

function themeProps(selector: RegExp): Record<string, string> {
  const raw = rawThemeProps(selector)
  // Follow `var(--x)` aliases (the semantic tokens reuse the chip palette).
  const resolve = (value: string): string => {
    const alias = /^var\((--[\w-]+)\)$/.exec(value)
    return alias ? resolve(raw[alias[1]]) : value
  }
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, resolve(v)]))
}

/** Straight-line distance in sRGB: how far apart two series colours sit. */
function rgbDistance(a: string, b: string): number {
  const [x, y] = [a, b].map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)))
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2])
}

/** Hue in degrees, 0–360. */
function hue(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  if (d === 0) return 0
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return (h * 60 + 360) % 360
}

/** The chart series in order (`--pele-series-N` in index.css). */
const SERIES = [...readSrc('index.css').matchAll(/--pele-series-\d+:\s*var\((--[\w-]+)\)/g)].map((m) => m[1])

/**
 * APCA lightness contrast (|Lc|, 0.0.98G constants). WCAG 2 overstates
 * contrast near black, so dark secondary text that reads 5.6:1 can still look
 * dim; APCA rates it the way the eye does (DESIGN.md → Colors).
 */
function apca(text: string, bg: string): number {
  const y = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.4)
    const raw = 0.2126729 * r + 0.7151522 * g + 0.072175 * b
    return raw < 0.022 ? raw + (0.022 - raw) ** 1.414 : raw
  }
  const [yt, yb] = [y(text), y(bg)]
  const s = yb > yt ? (yb ** 0.56 - yt ** 0.57) * 1.14 : (yb ** 0.65 - yt ** 0.62) * 1.14
  if (Math.abs(s) < 0.1) return 0
  return Math.abs(s > 0 ? s - 0.027 : s + 0.027) * 100
}

const THEMES = [
  { name: 'light', t: themeProps(/:root,\s*:root\.light\s*\{/), raw: rawThemeProps(/:root,\s*:root\.light\s*\{/) },
  { name: 'dark', t: themeProps(/:root\.dark\s*\{/), raw: rawThemeProps(/:root\.dark\s*\{/) },
]

describe.each(THEMES)('token pairs ($name)', ({ name, t, raw }) => {
  it('keeps secondary text AA on every surface it sits on', () => {
    for (const surface of ['--bg-page', '--bg-sidebar', '--bg-card', '--bg-key']) {
      expect({ surface, ratio: contrast(t['--color-text-muted'], t[surface]) >= 4.5 }).toEqual({ surface, ratio: true })
    }
  })

  it('fills a chosen segment clearly, never a dark block: its label reads at AA', () => {
    expect(contrast(t['--color-text-on-selected'], t['--color-fill-selected'])).toBeGreaterThanOrEqual(4.5)
    // A tone that reads as picked at a glance on the track and the card (a
    // 1.2:1 step left Light / Dark / System looking unchosen), yet never a
    // dark block on paper or a glowing one on dark (Increase contrast takes
    // it to 3:1).
    for (const surface of ['--bg-key', '--bg-card']) {
      const ratio = contrast(t['--color-fill-selected'], t[surface])
      expect({ surface, shows: ratio >= 1.4, quiet: ratio <= 1.8 }).toEqual({ surface, shows: true, quiet: true })
    }
    expect(contrast(t['--color-text-muted'], t['--bg-key'])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(t['--color-text-on-danger'], t['--color-fill-danger'])).toBeGreaterThanOrEqual(4.5)
  })

  it('raises the thumb a chosen segment sits on above its track, its label at AA', () => {
    // The thumb is lighter than the keycap track in both themes, so it reads
    // as raised; its hairline edge and shadow do the rest (Increase contrast
    // takes the edge to 3:1).
    expect(luminance(t['--color-thumb'])).toBeGreaterThan(luminance(t['--bg-key']))
    expect(contrast(t['--color-text'], t['--color-thumb'])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(t['--color-text-muted'], t['--bg-key'])).toBeGreaterThanOrEqual(4.5)
  })

  it('marks a chosen segment on the keycap track (Code / Plan) as clearly on dark as on paper', () => {
    const ratio = contrast(t['--color-fill-selected'], t['--bg-key'])
    expect({ shows: ratio >= 1.4, soft: ratio <= 1.6 }).toEqual({ shows: true, soft: true })
  })

  it('lights the menu row under the pointer or keyboard with a wash, quieter than a chosen segment', () => {
    const fill = t['--color-fill-highlight']
    expect(contrast(t['--color-text-on-highlight'], fill)).toBeGreaterThanOrEqual(4.5)
    // A row that only follows the pointer is a wash, as a native list's
    // hover: never a block that darkens the row on paper.
    const ratio = contrast(fill, t['--bg-card'])
    expect({ shows: ratio >= 1.12, wash: ratio <= 1.35, quieter: ratio < contrast(t['--color-fill-selected'], t['--bg-card']) })
      .toEqual({ shows: true, wash: true, quieter: true })
  })

  it('keeps light fills light: the label is dark on them, as on paper', () => {
    if (name !== 'light') return
    for (const fill of ['--color-fill-selected', '--color-fill-highlight', '--color-fill-key-hover', '--color-fill-danger', '--bg-card']) {
      expect({ fill, light: luminance(t[fill]) > 0.5 }).toEqual({ fill, light: true })
    }
  })

  it('hovers a control on the keycap wash half way to a chosen one, never as dark as it', () => {
    const hover = t['--color-fill-key-hover']
    const rest = t['--bg-key']
    const chosen = t['--color-fill-selected']
    // The step shows, the hovered control is still told apart from the chosen
    // one, and its labels stay AA (a hovered muted label turns ink).
    expect(contrast(hover, rest)).toBeGreaterThanOrEqual(1.05)
    expect(contrast(hover, rest)).toBeLessThan(contrast(chosen, rest))
    expect(contrast(chosen, hover)).toBeGreaterThanOrEqual(1.05)
    expect(contrast(t['--color-text'], hover)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(t['--color-text-muted'], hover)).toBeGreaterThanOrEqual(4.5)
  })

  it('never lets a chrome fill outshine the content: dark fills stay far below the text tone', () => {
    if (name !== 'dark') return
    // A near-white block on a dark window glows brighter than the words.
    for (const fill of ['--color-fill-selected', '--color-fill-highlight', '--color-fill-key-hover', '--color-fill-danger', '--bg-card']) {
      expect({ fill, dim: luminance(t[fill]) < luminance(t['--color-text']) / 4 }).toEqual({ fill, dim: true })
    }
  })

  it('sets a switch thumb apart from its on track at 2.5:1, and the track from the page at 2:1', () => {
    // On, the thumb takes the ink that sits on the accent.
    const thumb = t['--color-text-on-accent']
    expect(contrast(thumb, t['--switch-on'])).toBeGreaterThanOrEqual(2.5)
    expect(contrast(t['--switch-on'], t['--bg-page'])).toBeGreaterThanOrEqual(2)
  })

  it('sets a switch that is off apart from the card it sits on, and its thumb from the track', () => {
    // Off, the track is a solid border-strong (components/ui/switch.tsx); the
    // thumb is the surface on paper and the ink on dark.
    const track = t['--color-border-strong']
    const thumb = name === 'light' ? t['--bg-card'] : t['--color-text']
    for (const surface of ['--bg-page', '--bg-card']) {
      expect({ surface, ratio: contrast(track, t[surface]) >= 2.2 }).toEqual({ surface, ratio: true })
    }
    expect(contrast(thumb, track)).toBeGreaterThanOrEqual(2.2)
  })

  it('shows a selection in your own message, which sits on the wash', () => {
    expect(contrast(t['--color-border-strong'], t['--bg-key'])).toBeGreaterThanOrEqual(1.9)
    expect(contrast(t['--color-text'], t['--color-border-strong'])).toBeGreaterThanOrEqual(4.5)
  })

  it('draws keyboard focus at 3:1 on every surface a focused control sits on, chosen fills included', () => {
    for (const surface of ['--bg-page', '--bg-sidebar', '--bg-card', '--bg-key', '--color-fill-selected']) {
      expect({ surface, ratio: contrast(t['--focus-ring'], t[surface]) >= 3 }).toEqual({ surface, ratio: true })
    }
  })

  it('keeps secondary text readable by eye, not just by the WCAG 2 ratio (APCA)', () => {
    // Comparable dark themes set secondary text at Lc 45–50 (GitHub, Material,
    // macOS); at Lc 34–40 timestamps and hints looked dim beside the ink.
    for (const surface of ['--bg-page', '--bg-sidebar', '--bg-card']) {
      expect({ surface, muted: apca(t['--color-text-muted'], t[surface]) >= 48 }).toEqual({ surface, muted: true })
    }
  })

  it('has eight neutral backgrounds, each its own tone', () => {
    // A near twin of an existing tone reads as a mistake, not as a level. The
    // hover wash is the keycap at 60%, and the menu row is the keycap wash.
    const grounds = ['--bg-stage', '--bg-sidebar', '--bg-page', '--bg-card', '--bg-key', '--color-fill-key-hover', '--color-fill-selected', '--color-accent']
    expect(new Set(grounds.map((g) => t[g])).size).toBe(8)
    expect(Object.keys(t).filter((k) => /^--(bg-|color-(surface|fill-|accent$))/.test(k)).sort())
      .toEqual([...grounds, '--color-fill-hover', '--color-fill-highlight', '--color-fill-danger'].sort())
    expect(t['--color-fill-highlight']).toBe(t['--bg-key'])
    expect(grounds).toContain(Object.keys(t).find((k) => grounds.includes(k) && t[k] === t['--color-thumb']))
  })

  it('has two text colours, ink and muted, a clear step apart', () => {
    expect(Object.keys(t).filter((k) => /^--color-text(?:-(?:2|3|muted|subtle|faint))?$/.test(k)).sort()).toEqual(['--color-text', '--color-text-muted'])
    expect(apca(t['--color-text'], t['--bg-page']) - apca(t['--color-text-muted'], t['--bg-page'])).toBeGreaterThan(20)
  })

  it('draws status text and dots in the -text tones, readable on paper', () => {
    // Blue has no status tone: Signal Blue is the logo and keyboard focus only.
    for (const hue of ['green', 'orange']) {
      const tone = t[`--accent-${hue}-text`]
      expect({ hue, page: contrast(tone, t['--bg-page']) >= 4.5 }).toEqual({ hue, page: true })
      expect({ hue, soft: contrast(tone, t[`--accent-${hue}-soft`]) >= 4.5 }).toEqual({ hue, soft: true })
    }
  })

  it('strokes an unchecked checkbox or radio at 3:1', () => {
    expect(contrast(t['--color-text-muted'], t['--bg-page'])).toBeGreaterThanOrEqual(3)
  })

  it('keeps an error AA on the page', () => {
    expect(contrast(t['--color-error'], t['--bg-page'])).toBeGreaterThanOrEqual(4.5)
  })

  it('reads every syntax colour at AA on code blocks and the keycap strips around them', () => {
    const syntax = Object.keys(t).filter((k) => k.startsWith('--color-syn-'))
    expect(syntax.length).toBeGreaterThan(5)
    for (const token of syntax) {
      for (const surface of ['--bg-page', '--bg-card', '--bg-key']) {
        expect({ token, surface, aa: contrast(t[token], t[surface]) >= 4.5 }).toEqual({ token, surface, aa: true })
      }
    }
  })

  it('draws chart markers at 3:1 on the card, as data graphics', () => {
    for (const marker of ['--color-marker-blue', '--color-marker-mint', '--color-marker-orange', '--color-marker-pink', '--color-marker-yellow', '--color-violet']) {
      expect({ marker, ratio: contrast(t[marker], t['--bg-card']) >= 3 }).toEqual({ marker, ratio: true })
    }
  })

  it('draws the six agent hues at one weight on paper, so no dot outweighs another', () => {
    if (name !== 'light') return
    for (const hue of ['blue', 'green', 'orange', 'pink', 'purple', 'red']) {
      const ratio = contrast(t[`--accent-${hue}`], t['--bg-page'])
      expect({ hue, even: ratio >= 3.4 && ratio <= 4.3 }).toEqual({ hue, even: true })
    }
  })

  it('keeps every chart series apart from the others', () => {
    expect(SERIES.length).toBe(8)
    for (let i = 0; i < SERIES.length; i++) {
      for (let j = i + 1; j < SERIES.length; j++) {
        const pair = `${SERIES[i]} ${SERIES[j]}`
        expect({ pair, apart: rgbDistance(t[SERIES[i]], t[SERIES[j]]) >= 45 }).toEqual({ pair, apart: true })
      }
    }
  })

  it('reports an error in the accent red, so one red means something went wrong', () => {
    if (name === 'dark') {
      expect(t['--color-error']).toBe(t['--accent-red'])
      return
    }
    // Light: the same red a step deeper, so words in it reach AA on paper.
    const apart = Math.abs(hue(t['--color-error']) - hue(t['--accent-red']))
    expect(Math.min(apart, 360 - apart)).toBeLessThan(12)
    expect(contrast(t['--color-error'], t['--bg-page'])).toBeGreaterThan(contrast(t['--accent-red'], t['--bg-page']))
  })

  it('keeps the running line of the logo Signal Blue, 3:1 on the page', () => {
    expect(raw['--logo-signal']).toBe(name === 'light' ? '#3B82C2' : '#7CC2F0')
    expect(contrast(t['--logo-signal'], t['--bg-page'])).toBeGreaterThanOrEqual(3)
  })

  it('casts shadows and scrims in a warm tone, never pure black', () => {
    for (const token of ['--shadow-depth', '--shadow-panel', '--color-overlay']) {
      const black = /rgba?\(\s*0\s*,\s*0\s*,\s*0\b|#000000/i.test(raw[token])
      expect({ token, black }).toEqual({ token, black: false })
    }
  })
})
