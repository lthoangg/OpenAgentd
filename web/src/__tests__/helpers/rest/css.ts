/**
 * Reading the app's CSS (and other sources) for the style-rule tests: one
 * reader, one brace-balanced block finder, the off-token line scan and the
 * WCAG contrast maths. Each test keeps the rule it asserts.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** The text of `path`, relative to `web/src/`. */
export const readSrc = (path: string): string => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), 'utf8')

/** `css` without its comments. */
export const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

/**
 * The block that starts at `at` (its `@media …` or selector text included),
 * braces balanced, or '' when `at` is negative or the block never closes.
 */
export function blockFrom(css: string, at: number): string {
  if (at < 0) return ''
  let depth = 0
  for (let i = css.indexOf('{', at); i < css.length; i++) {
    if (css[i] === '{') depth++
    if (css[i] === '}' && --depth === 0) return css.slice(at, i + 1)
  }
  return ''
}

/** The declarations of every rule written at a line start for exactly `selector`. */
export function ruleDeclarations(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return [...css.matchAll(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join('\n')
}

/** `property`'s px value in the rules for exactly `selector`, or null. */
export function pxOf(css: string, selector: string, property: string): number | null {
  const match = new RegExp(`(?:^|[\\s;])${property}:\\s*([\\d.]+)px`).exec(ruleDeclarations(css, selector))
  return match ? Number(match[1]) : null
}

/**
 * Lines outside the `/* ── <name>-only values` … `/* ── End <name>-only values`
 * block that write a colour or a motion value instead of using a token. A
 * literal 0.01ms (the reduced-motion snap, as in index.css) passes unless
 * `allowSnap` is false.
 */
export function offTokenLines(css: string, name: string, { allowSnap = true } = {}): string[] {
  const start = css.indexOf(`/* ── ${name}-only values`)
  const end = css.indexOf(`/* ── End ${name.toLowerCase()}-only values`)
  const outside = start >= 0 && end > start ? css.slice(0, start) + css.slice(end) : css
  const duration = allowSnap ? /(?<![\w.-])(?!0\.01ms)\d*\.?\d+m?s\b/ : /(?<![\w.-])\d*\.?\d+m?s\b/
  return stripComments(outside)
    .split('\n')
    .filter((line) =>
      /#[0-9a-f]{3,8}\b/i.test(line)
      || /\b(?:rgba?|hsla?)\(/i.test(line)
      || /cubic-bezier\(/i.test(line)
      || /transition:\s*all\b/i.test(line)
      || duration.test(line),
    )
    .map((line) => line.trim())
}

/** WCAG relative luminance of a `#rrggbb` colour. */
export function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio of two `#rrggbb` colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
