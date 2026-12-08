import { describe, expect, it } from 'bun:test'
import { GROUP_COLOR_NAMES, groupColor, groupColorHex, parseGroupColor, parseHexColor, suggestedGroupColor } from '@/components/Sidebar/groupColor'

const ids = Array.from({ length: 50 }, (_, i) => `01a157c2-6a6a-74e7-88c4-${String(i).padStart(12, '0')}`)

describe('groupColor', () => {
  it('uses the picked colour', () => {
    expect(groupColor({ id: 'g-1', color: '#a78bfa' })).toBe('#a78bfa')
    expect(groupColorHex({ id: 'g-1', color: '#A78BFA' })).toBe('#a78bfa')
  })

  it('draws a colour saved by name in its theme token, so it follows light and dark', () => {
    for (const name of GROUP_COLOR_NAMES) expect(groupColor({ id: 'g-1', color: name })).toBe(`var(--accent-${name})`)
    // The colour input still gets a hex for a named colour.
    expect(groupColorHex({ id: 'g-1', color: 'green' })).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('derives a stable accent from the id when none is picked or the colour is unusable: never red, never Signal Blue', () => {
    for (const id of ids) {
      const derived = groupColor({ id, color: null })
      expect(derived).toMatch(/^var\(--accent-(green|orange|purple|pink)\)$/)
      expect(groupColor({ id })).toBe(derived)
      expect(groupColor({ id, color: 'url(x)' })).toBe(derived)
    }
    expect(new Set(ids.map((id) => groupColor({ id }))).size).toBeGreaterThan(1)
  })

  it('gives the colour input a hex value even for a derived colour', () => {
    expect(groupColorHex({ id: 'g-1', color: null })).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('reads typed or pasted hex colours, with or without #, short or long', () => {
    expect(parseHexColor('#3B82F6')).toBe('#3b82f6')
    expect(parseHexColor('  3b82f6 ')).toBe('#3b82f6')
    expect(parseHexColor('#F0a')).toBe('#ff00aa')
    expect(parseHexColor('abc')).toBe('#aabbcc')
    for (const bad of ['', '#', '#12345', '#1234567', 'red', '#ggg000', 'rgb(1,2,3)']) {
      expect(parseHexColor(bad)).toBeNull()
    }
  })

  it('suggests the next palette colour by name, never red, wrapping after blue', () => {
    const suggested = Array.from({ length: 7 }, (_, i) => suggestedGroupColor(i))
    expect(suggested).toEqual(['green', 'orange', 'purple', 'pink', 'blue', 'green', 'orange'])
  })

  it('reads a typed palette name or a hex colour', () => {
    expect(parseGroupColor(' Purple ')).toBe('purple')
    expect(parseGroupColor('#F0a')).toBe('#ff00aa')
    for (const bad of ['red', 'teal', '#12', '']) expect(parseGroupColor(bad)).toBeNull()
  })
})
