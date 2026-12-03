/**
 * The pet takes its palette and motion from styles/tokens.css, like the
 * island and the tray popup. Only the marked pet-only block may hold raw
 * colours and timings.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { BUBBLE_ROOM } from '@/pet/bubbles'

const CSS = readFileSync(fileURLToPath(new URL('../../pet/pet.css', import.meta.url)), 'utf8')
const PET = readFileSync(fileURLToPath(new URL('../../pet/Pet.tsx', import.meta.url)), 'utf8')

const START = '/* ── Pet-only values'
const END = '/* ── End pet-only values'

function offTokenLines(css: string): string[] {
  const start = css.indexOf(START)
  const end = css.indexOf(END)
  const outside = start >= 0 && end > start ? css.slice(0, start) + css.slice(end) : css
  return outside
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) =>
      /#[0-9a-f]{3,8}\b/i.test(line)
      || /\b(?:rgba?|hsla?)\(/i.test(line)
      || /cubic-bezier\(/i.test(line)
      || /transition:\s*all\b/i.test(line)
      || /(?<![\w.-])\d*\.?\d+m?s\b/.test(line),
    )
    .map((line) => line.trim())
}

describe('pet.css', () => {
  it('takes its palette and motion from styles/tokens.css', () => {
    expect(CSS).toContain('@import "../styles/tokens.css";')
    expect(offTokenLines(CSS)).toEqual([])
  })

  it('has a reduced-motion fallback', () => {
    expect(CSS).toContain('@media (prefers-reduced-motion: reduce)')
  })

  it('has a rule for every fixed class the pet can carry, and a use for every variable it sets a default for', () => {
    const root = PET.split('\n').find((line) => line.includes('className={`pet pet--${pose}')) ?? ''
    const classes = [...root.matchAll(/' (pet--[a-z-]+)'/g)].map((m) => m[1])
    expect(classes).toContain('pet--moving')
    expect(classes.filter((name) => !CSS.includes(`.${name}`))).toEqual([])
    // A variable the page always sets where it is read needs no default here.
    const inline = [...PET.matchAll(/\['(--pet-[a-z-]+)' as string\]/g)].map((m) => m[1])
    expect(inline).toContain('--pet-move-ms')
    expect(inline.filter((name) => new RegExp(`^\\s*${name}:`, 'm').test(CSS))).toEqual([])
  })

  it('has no balloon left, and no glide for a jump (the page moves it along an arc)', () => {
    expect(CSS).not.toMatch(/balloon|pet-float/i)
    expect(CSS).not.toMatch(/\.pet--jump\s*[{,]/)
    expect(CSS).not.toContain('--pet-jump:')
  })

  it('shapes the body for each phase of a jump, and mirrors it when it faces left', () => {
    const look = block('.pet--jump-look .pet-body')
    expect(look).toContain('rotate(-14deg)')
    expect(look).toContain('scaleY(1.08)')
    expect(block('.pet--left.pet--jump-look .pet-body')).toContain('scaleX(-1) rotate(-14deg)')
    expect(block('.pet--jump-look.pet--jump-down .pet-body')).toMatch(/rotate\(\d+deg\)/)
    expect(block('.pet--jump-crouch .pet-body')).toContain('scaleX(1.15) scaleY(0.78)')
    expect(block('.pet--left.pet--jump-crouch .pet-body')).toContain('scaleX(-1.15) scaleY(0.78)')
    expect(block('.pet--jump-leap .pet-body')).toContain('scaleX(0.92) scaleY(1.1)')
    expect(block('.pet--left.pet--jump-leap .pet-body')).toContain('scaleX(-0.92) scaleY(1.1)')
  })

  it('times the look and the crouch from values in the pet-only block', () => {
    expect(CSS).toMatch(/--pet-jump-look:\s*350ms/)
    expect(CSS).toMatch(/--pet-jump-crouch:\s*120ms/)
    expect(block('.pet--jump-look .pet-body')).toContain('var(--pet-jump-look)')
    expect(block('.pet--jump-crouch .pet-body')).toContain('var(--pet-jump-crouch)')
  })
})

/** The declarations of every rule written for exactly `selector`. */
function block(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return [...CSS.matchAll(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join('\n')
}

function px(selector: string, property: string): number | null {
  const match = new RegExp(`(?:^|[\\s;])${property}:\\s*([\\d.]+)px`).exec(block(selector))
  return match ? Number(match[1]) : null
}

describe('pet.css sizes', () => {
  // Six waiting questions and a few unread ran the list off the top of the
  // screen, its × out of reach: the rows scroll inside the room a bubble has.
  it('keeps a long list within the room a bubble has above the pet', () => {
    const padding = 2 * 10
    expect((px('.pet-list-rows', 'max-height') ?? Infinity) + padding).toBeLessThan(BUBBLE_ROOM - 16)
    expect(CSS).toMatch(/\.pet-list-rows \{[^}]*overflow-y: auto;/)
  })

  // Controls were 18–20px; the primary ones were as small as their text.
  it('gives every button at least 24px, and the main ones 28px', () => {
    expect(px('.pet-bubble-close', 'width')).toBeGreaterThanOrEqual(28)
    expect(px('.pet-bubble-close', 'height')).toBeGreaterThanOrEqual(28)
    expect(px('.pet-badge', 'min-width')).toBeGreaterThanOrEqual(24)
    expect(px('.pet-badge', 'height')).toBeGreaterThanOrEqual(24)
    expect(px('.pet-list-dismiss', 'width')).toBeGreaterThanOrEqual(24)
    expect(px('.pet-list-dismiss', 'height')).toBeGreaterThanOrEqual(24)
    expect(px('.pet-list-open', 'min-height')).toBeGreaterThanOrEqual(28)
  })

  it('sets its text at 12px, with nothing smaller than 11px', () => {
    expect(px('body', 'font-size')).toBe(12)
    expect(px('.pet-say', 'font-size')).toBe(12)
    const sizes = [...CSS.matchAll(/font-size:\s*([\d.]+)px/g)].map((m) => Number(m[1]))
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(11)
    expect(CSS).not.toContain('11.5px')
  })

  it('backs the white "z z" with a chip so it reads on a light wallpaper', () => {
    expect(block('.pet-zzz')).toContain('background: var(--pet-snooze-chip)')
  })

  // The marks sit on solid bright hues in both themes. Dark mode's text tone
  // is cream, which was 1.5:1 on the orange and 1.6:1 on the blue.
  it('sets the alert and pant marks in dark ink on their bright fills in both themes', () => {
    for (const mark of ['.pet-mark--alert', '.pet-mark--pant']) {
      expect({ mark, light: block(mark) }).toMatchObject({ light: expect.stringContaining('color: var(--color-text)') })
      expect({ mark, dark: block(`:root.dark ${mark}`) }).toMatchObject({ dark: expect.stringContaining('color: var(--bg-page)') })
    }
  })
})
