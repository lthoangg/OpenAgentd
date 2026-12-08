/**
 * With "reduce transparency" on, frosted surfaces turn opaque and drop their
 * blur (the `reduce-transparency:` variant in index.css).
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { FileLightbox } from '@/components/FileLightbox'

afterEach(cleanup)

describe('reduced transparency', () => {
  it('defines the variant on the OS preference', () => {
    const css = readFileSync(fileURLToPath(new URL('../../index.css', import.meta.url)), 'utf8')
    expect(css).toContain('@custom-variant reduce-transparency (@media (prefers-reduced-transparency: reduce));')
  })

  it('keeps the lightbox arrows opaque and makes the counter opaque under the preference', () => {
    const items = [
      { type: 'image' as const, src: '/a.png', name: 'a.png' },
      { type: 'image' as const, src: '/b.png', name: 'b.png' },
    ]
    render(<FileLightbox items={items} index={0} isOpen onClose={() => {}} />)

    for (const button of screen.getAllByRole('button', { name: /previous|next/i })) {
      // Floating over the image on a ScrimTile: an opaque card fill and a shadow, no border, no blur to drop.
      let tile: HTMLElement | null = button
      while (tile && !tile.className.split(' ').includes('shadow-(--shadow-depth)')) tile = tile.parentElement
      const classes = (tile?.className ?? '').split(' ')
      expect(classes).toEqual(expect.arrayContaining(['bg-(--bg-card)', 'shadow-(--shadow-depth)']))
      expect(classes).not.toContain('border')
      expect(classes).not.toContain('backdrop-blur')
    }
    // Opaque at all times now: there is no blur for the preference to drop.
    const counter = screen.getByText('1 / 2').className.split(' ')
    expect(counter).toContain('bg-(--bg-card)')
    expect(counter.some((c) => c.includes('backdrop-blur'))).toBe(false)
  })
})
