import { afterEach, describe, expect, mock, test } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { SegmentedControl } from '@/components/ui/segmented-control'

afterEach(cleanup)

type Box = { x: number; y: number; w: number; h: number }

/** happy-dom has no layout: give each segment (found by its text) a box. Returns the restore function. */
function stubLayout(boxes: Record<string, Box>): () => void {
  const props = { offsetLeft: 'x', offsetTop: 'y', offsetWidth: 'w', offsetHeight: 'h', scrollWidth: 'w', scrollHeight: 'h' } as const
  const saved = Object.entries(props).map(([name]) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const)
  for (const [name, key] of Object.entries(props)) {
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) { return boxes[this.textContent ?? '']?.[key] ?? 0 },
    })
  }
  return () => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor)
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name]
    }
  }
}

const OPTIONS = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta', disabled: true },
  { value: 'c', label: 'Gamma' },
] as const

const body = () => document.querySelector<HTMLElement>('[data-thumb-body]')!
const edge = () => document.querySelector<HTMLElement>('[data-thumb-edge]')!

function renderControl(value: 'a' | 'b' | 'c' = 'a', onChange = mock(() => {})) {
  render(<SegmentedControl label="Letters" value={value} onChange={onChange} options={OPTIONS} />)
  return onChange
}

describe('SegmentedControl', () => {
  test('exposes a named radiogroup with the chosen segment checked', () => {
    renderControl('c')
    expect(screen.getByRole('radiogroup', { name: 'Letters' })).toBeTruthy()
    expect(screen.getAllByRole('radio')).toHaveLength(3)
    expect(screen.getByRole('radio', { name: 'Gamma' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('radio', { name: 'Alpha' }).getAttribute('aria-checked')).toBe('false')
  })

  test('selects on click and ignores a click on the chosen segment', () => {
    const onChange = renderControl('a')
    fireEvent.click(screen.getByRole('radio', { name: 'Alpha' }))
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('radio', { name: 'Gamma' }))
    expect(onChange).toHaveBeenCalledWith('c')
  })

  test('keeps one tab stop on the chosen segment', () => {
    renderControl('c')
    expect(screen.getByRole('radio', { name: 'Gamma' }).tabIndex).toBe(0)
    expect(screen.getByRole('radio', { name: 'Alpha' }).tabIndex).toBe(-1)
  })

  test('arrow keys move and select, skipping disabled segments', () => {
    const onChange = renderControl('a')
    const alpha = screen.getByRole('radio', { name: 'Alpha' })
    fireEvent.keyDown(alpha, { key: 'ArrowRight' })
    expect(onChange).toHaveBeenLastCalledWith('c')
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Gamma' }))
    fireEvent.keyDown(alpha, { key: 'ArrowLeft' })
    expect(onChange).toHaveBeenLastCalledWith('c')
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Gamma' }), { key: 'Home' })
    expect(document.activeElement).toBe(alpha)
  })

  test('disables every segment when the group is disabled', () => {
    render(<SegmentedControl label="Letters" value="a" onChange={() => {}} options={OPTIONS} disabled />)
    for (const radio of screen.getAllByRole('radio')) expect((radio as HTMLButtonElement).disabled).toBe(true)
  })

  test('names icon-only segments from ariaLabel', () => {
    render(
      <SegmentedControl
        label="Theme"
        value="light"
        onChange={() => {}}
        options={[
          { value: 'light', ariaLabel: 'Light', icon: <svg /> },
          { value: 'dark', ariaLabel: 'Dark', icon: <svg /> },
        ]}
      />,
    )
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeTruthy()
  })

  // The chosen segment sits on one thumb, cut out of a layer the size of the
  // track by a clip-path (the edge 1px larger than the body), so it moves
  // without a layout property and its corners never stretch.
  test('cuts one thumb to the chosen segment once the segments have widths, and moves it to a new choice', () => {
    const restore = stubLayout({
      AlphaBetaGamma: { x: 0, y: 0, w: 150, h: 32 },
      Alpha: { x: 0, y: 0, w: 50, h: 32 },
      Beta: { x: 50, y: 0, w: 40, h: 32 },
      Gamma: { x: 90, y: 0, w: 60, h: 32 },
    })
    try {
      const view = render(<SegmentedControl label="Letters" value="a" onChange={() => {}} options={OPTIONS} />)
      expect(body().style.clipPath).toBe('inset(0px 100px 0px 0px round 0px)')
      expect(edge().style.clipPath).toBe('inset(-1px 99px -1px -1px round 1px)')
      expect(screen.getByRole('radio', { name: 'Alpha' }).className).toContain('bg-transparent')

      view.rerender(<SegmentedControl label="Letters" value="c" onChange={() => {}} options={OPTIONS} />)
      expect(body().style.clipPath).toBe('inset(0px 0px 0px 90px round 0px)')
    } finally {
      restore()
    }
  })

  // A wrapped track (the phone Providers filter) has several rows: the thumb
  // is the chosen segment's own box, not a full-height bar across every row.
  test("puts the thumb on the chosen segment's own row when the track wraps", () => {
    const restore = stubLayout({
      AlphaBetaGamma: { x: 0, y: 0, w: 90, h: 80 },
      Alpha: { x: 0, y: 0, w: 50, h: 36 },
      Beta: { x: 50, y: 0, w: 40, h: 36 },
      Gamma: { x: 0, y: 36, w: 60, h: 44 },
    })
    try {
      const view = render(<SegmentedControl label="Letters" value="c" onChange={() => {}} options={OPTIONS} />)
      expect(body().style.clipPath).toBe('inset(36px 30px 0px 0px round 0px)')
      view.rerender(<SegmentedControl label="Letters" value="a" onChange={() => {}} options={OPTIONS} />)
      expect(body().style.clipPath).toBe('inset(0px 40px 44px 0px round 0px)')
    } finally {
      restore()
    }
  })

  test('keeps its own thumb on the chosen segment until it can measure', () => {
    renderControl('a')
    expect(document.querySelector('[data-segment-indicator]')).toBeNull()
    expect(screen.getByRole('radio', { name: 'Alpha' }).className).toContain('bg-(--color-thumb)')
    expect(screen.getByRole('radio', { name: 'Alpha' }).className).not.toContain('bg-transparent')
  })

  describe('the elastic move', () => {
    const BOXES = {
      AlphaBetaGamma: { x: 0, y: 0, w: 150, h: 32 },
      Alpha: { x: 0, y: 0, w: 50, h: 32 },
      Beta: { x: 50, y: 0, w: 40, h: 32 },
      Gamma: { x: 90, y: 0, w: 60, h: 32 },
    }

    /** Records the keyframes each thumb layer is animated with. */
    function spyAnimate() {
      const saved = HTMLElement.prototype.animate
      const calls: { el: HTMLElement; frames: Keyframe[] }[] = []
      HTMLElement.prototype.animate = function (this: HTMLElement, frames: Keyframe[] | PropertyIndexedKeyframes | null) {
        calls.push({ el: this, frames: frames as Keyframe[] })
        return { cancel() {}, finished: Promise.resolve() } as unknown as Animation
      } as typeof HTMLElement.prototype.animate
      return { calls, restore: () => { HTMLElement.prototype.animate = saved } }
    }

    test('travels to a new choice with its leading edge ahead, then settles', () => {
      const restore = stubLayout(BOXES)
      const spy = spyAnimate()
      try {
        const view = render(<SegmentedControl label="Letters" value="a" onChange={() => {}} options={OPTIONS} />)
        expect(spy.calls).toHaveLength(0)
        view.rerender(<SegmentedControl label="Letters" value="c" onChange={() => {}} options={OPTIONS} />)
        const bodyCall = spy.calls.find((call) => call.el === body())!
        expect(bodyCall.frames).toHaveLength(3)
        expect(bodyCall.frames[0].clipPath).toBe('inset(0px 100px 0px 0px round 0px)')
        // Moving right: the right edge (leading) is 80% there, the left (trailing) 25%.
        expect(bodyCall.frames[1]).toMatchObject({ offset: 0.42, clipPath: 'inset(0px 20px 0px 22.5px round 0px)' })
        expect(bodyCall.frames[2].clipPath).toBe('inset(0px 0px 0px 90px round 0px)')
      } finally {
        spy.restore()
        restore()
      }
    })

    test('jumps under reduced motion', () => {
      const restore = stubLayout(BOXES)
      const spy = spyAnimate()
      const savedMatch = window.matchMedia
      window.matchMedia = ((query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
      try {
        const view = render(<SegmentedControl label="Letters" value="a" onChange={() => {}} options={OPTIONS} />)
        view.rerender(<SegmentedControl label="Letters" value="c" onChange={() => {}} options={OPTIONS} />)
        expect(spy.calls).toHaveLength(0)
        expect(body().style.clipPath).toBe('inset(0px 0px 0px 90px round 0px)')
      } finally {
        window.matchMedia = savedMatch
        spy.restore()
        restore()
      }
    })
  })
})

describe('touch area on a phone', () => {
  // The track is the phone's control step (40px); a segment is 6px less, sitting
  // in the track's padding. Its touch area takes the padding back, so the whole
  // track height picks it.
  test('each segment reaches over the track padding above and below', () => {
    render(<SegmentedControl label="View" options={[{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }]} value="a" onChange={() => {}} />)
    const segment = screen.getByRole('radio', { name: 'Beta' })
    expect(segment.className).toContain('phone:before:absolute')
    expect(segment.className).toContain('phone:before:-inset-y-0.75')
  })
})
