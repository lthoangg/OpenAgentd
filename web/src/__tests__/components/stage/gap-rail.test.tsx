/**
 * GapRail: a scrollbar's rail sits midway in the stage gap right of its
 * panel, and falls back to its own place off the stage.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, render } from '@testing-library/react'

import { GapRail } from '@/components/stage/GapRail'
import { STAGE_GAP } from '@/lib/workbench-layout'

const realRect = HTMLElement.prototype.getBoundingClientRect

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect
}

beforeEach(() => {
  // happy-dom has no layout: the stage starts at (10, 20), the chat panel
  // ends 600px in, and the transcript frame runs from 60px down for 700px.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.hasAttribute('data-gap-rail-host')) return rect(10, 20, 1200, 900)
    if (this.hasAttribute('data-stage-panel')) return rect(18, 28, 600, 880)
    if (this.hasAttribute('data-spanned')) return rect(18, 60, 600, 700)
    return rect(0, 0, 0, 0)
  }
})

afterEach(() => {
  cleanup()
  HTMLElement.prototype.getBoundingClientRect = realRect
})

function Stage({ inert = false }: { inert?: boolean }) {
  return (
    <div data-gap-rail-host="" data-testid="host">
      <main data-stage-panel="" inert={inert}>
        <div data-spanned="">
          <GapRail data-testid="rail" inlineClassName="inline-place"><span /></GapRail>
        </div>
      </main>
    </div>
  )
}

describe('GapRail', () => {
  it('lays the rail over the gap right of its panel, as tall as what it stands for', () => {
    const { getByTestId } = render(<Stage />)
    const rail = getByTestId('rail')
    // Portalled into the host, out of the panel that clips.
    expect(rail.parentElement).toBe(getByTestId('host'))
    expect(rail.hasAttribute('data-in-gap')).toBe(true)
    // The panel's right edge (618) less the host's left (10); the frame's top (60) less the host's (20).
    expect(rail.style.left).toBe('608px')
    expect(rail.style.top).toBe('40px')
    expect(rail.style.height).toBe('700px')
    expect(rail.style.width).toBe(`${STAGE_GAP}px`)
    // Only the thumb takes the pointer there: the gap still resizes and drags.
    expect(rail.className.split(' ')).toContain('pointer-events-none')
    expect(rail.className).not.toContain('inline-place')
  })

  it('hides the rail while its panel is inert (covered by the canvas)', async () => {
    const { queryByTestId, rerender } = render(<Stage />)
    expect(queryByTestId('rail')).not.toBeNull()
    rerender(<Stage inert />)
    // The inert attribute is watched, not rendered through.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(queryByTestId('rail')).toBeNull()
  })

  it('sits in its own place off the stage', () => {
    const { getByTestId } = render(<div data-spanned=""><GapRail data-testid="rail" inlineClassName="inline-place" /></div>)
    const rail = getByTestId('rail')
    expect(rail.className).toContain('inline-place')
    expect(rail.hasAttribute('data-in-gap')).toBe(false)
  })

  it('renders nothing off the stage without an inline place', () => {
    const { queryByTestId } = render(<div><GapRail data-testid="rail" /></div>)
    expect(queryByTestId('rail')).toBeNull()
  })
})
