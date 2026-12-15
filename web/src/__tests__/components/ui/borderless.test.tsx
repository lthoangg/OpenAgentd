/**
 * Fewer borders (DESIGN.md → Components): controls carry no border of their
 * own. A chosen segment sits on the thumb (a raised pill inset in its track,
 * ringed by a hairline shadow, not a border), buttons are fills, chips are
 * soft, and menu rows highlight with a solid fill like the OS menus.
 * Borders stay on region separators, text fields and the one hairline around
 * a container.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { render } from '@testing-library/react'

import { buttonVariants } from '@/components/ui/button'
import { chipClass } from '@/components/ui/chip'
import { MENU_ITEM_CLASS, MENU_PANEL_CLASS } from '@/components/ui/menu/menu-styles'
import { segmentedItemClass, segmentedTrackClass } from '@/components/ui/segmented-control'
import { Switch } from '@/components/ui/switch'
import { tabsListVariants } from '@/components/ui/tabs'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

const css = readFileSync(fileURLToPath(new URL('../../../index.css', import.meta.url)), 'utf8')

/** Classes that draw a border width (``border``, ``border-t``…), not colour-only tokens. */
function borderWidths(className: string): string[] {
  return className.split(/\s+/).filter((c) => /^(?:[\w-]+:)*border(?:-[trblxy])?(?:-\d)?$/.test(c))
}

describe('borderless controls', () => {
  it('draws no border on any button variant', () => {
    for (const variant of ['primary', 'secondary', 'quiet', 'danger', 'link'] as const) {
      expect({ variant, borders: borderWidths(buttonVariants({ variant })) }).toEqual({ variant, borders: [] })
    }
  })

  it('fills the primary button with the theme accent', () => {
    const primary = buttonVariants({ variant: 'primary' })
    expect(primary).toContain('bg-(--color-accent)')
    expect(primary).toContain('text-(--color-text-on-accent)')
  })

  it('gives a segmented track no border, only the padding the thumb sits in', () => {
    const track = segmentedTrackClass()
    expect(borderWidths(track)).toEqual([])
    expect(track).toContain('p-0.75')
    expect(segmentedTrackClass({ size: 'sm' })).toContain('p-0.5')
    expect(track).toContain('overflow-hidden')
  })

  it('puts the chosen segment on its own thumb, ringed by a hairline shadow rather than a border', () => {
    const active = segmentedItemClass({ active: true })
    expect(active).toContain('bg-(--color-thumb)')
    expect(active).toContain('text-(--color-text)')
    expect(active).toContain('shadow-(--shadow-thumb-ring)')
    expect(borderWidths(active)).toEqual([])
    // Concentric with the track: its corner is the track's less the padding.
    expect(active).toContain('rounded-[calc(var(--radius-control)-3px)]')
  })

  it('styles a tab list like a segmented track', () => {
    const list = tabsListVariants()
    expect(borderWidths(list)).toEqual([])
    expect(list).toContain('p-0.75')
  })

  it('has one chip style: soft', () => {
    expect(borderWidths(chipClass({ tone: 'neutral' }))).toEqual([])
    expect(borderWidths(chipClass({ tone: 'info' }))).toEqual([])
  })

  it('draws the switch track as a solid fill without a border', () => {
    const { getByRole, rerender } = render(<Switch checked={false} aria-label="Off switch" />)
    const off = getByRole('switch').className
    expect(borderWidths(off)).toEqual([])
    // The strong border tone in both themes: the lighter hairline tone left a
    // switch that is off at 1.5:1 on a paper card, its thumb lost in the track.
    expect(off).toContain('bg-(--color-border-strong)')
    expect(off).not.toMatch(/(?:^|\s)bg-\(--color-border\)(?:\s|$)/)
    rerender(<Switch checked aria-label="On switch" />)
    expect(getByRole('switch').className).toContain('bg-(--switch-on)')
  })

  it('frames a menu with one subtle hairline and highlights rows with the highlight wash', () => {
    expect(MENU_PANEL_CLASS).toContain('border-(--color-border-subtle)')
    expect(MENU_ITEM_CLASS).toContain('oa-menu-item')
    expect(css).toMatch(/\.oa-menu-item:is\(\[data-highlighted\], :focus-visible, :active\):not\([^)]*\)\s*\{\s*background-color:\s*var\(--color-fill-highlight\);\s*color:\s*var\(--color-text-on-highlight\);/)
    // A pointer hover lights a row only where hover exists (not after a tap).
    expect(css).toMatch(/@media \(hover: hover\)\s*\{\s*\.oa-menu-item:hover/)
  })

  it('keeps one hairline on text fields, stepping to the subtle text tone on focus', () => {
    const { getByRole } = render(
      <>
        <Input aria-label="Name" />
        <Textarea aria-label="Notes" />
      </>,
    )
    for (const name of ['Name', 'Notes']) {
      const classes = getByRole('textbox', { name }).className
      // ``file:border-0`` clears the file-picker button's border; it draws none.
      const drawn = borderWidths(classes).filter((c) => !c.endsWith('border-0'))
      expect({ name, borders: drawn }).toEqual({ name, borders: ['border'] })
      // The border tone (border-subtle all but vanished on a dark card, 1.15:1);
      // focus takes a 3:1 edge (border-strong was 2.25:1).
      expect(classes).toContain('border-(--color-border)')
      expect(classes).toContain('focus:border-(--color-text-subtle)')
    }
  })
})
