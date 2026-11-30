import { afterEach, describe, expect, it } from 'bun:test'
import { createRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { LineWindow, WINDOW_MIN_ROWS } from '@/components/viewers/LineWindow'
import type { LineWindowHandle } from '@/components/viewers/LineWindow'

afterEach(cleanup)

const row = (index: number, measure: ((el: Element | null) => void) | undefined) => (
  <div key={index} data-index={index} ref={measure}>row {index}</div>
)

describe('LineWindow', () => {
  it(`draws every row of a list of ${WINDOW_MIN_ROWS} or fewer`, () => {
    const { container } = render(<LineWindow count={WINDOW_MIN_ROWS} estimateSize={20} renderRow={row} />)
    expect(container.querySelectorAll('[data-index]').length).toBe(WINDOW_MIN_ROWS)
  })

  it('draws the first rows of a longer list until it knows its scroll container', () => {
    const { container } = render(<LineWindow count={10_000} estimateSize={20} renderRow={row} />)
    expect(container.querySelectorAll('[data-index]').length).toBe(60)
    expect(container.querySelector<HTMLElement>('[data-line-window]')!.style.paddingBottom).toBe(`${(10_000 - 60) * 20}px`)
  })

  it('centres a revealed row of a short list in its scroll container', () => {
    const handle = createRef<LineWindowHandle>()
    const { container } = render(
      <div style={{ overflowY: 'auto', height: '100px' }} data-scroller>
        <LineWindow count={50} estimateSize={20} renderRow={row} handle={handle} />
      </div>,
    )
    const scroller = container.querySelector<HTMLElement>('[data-scroller]')!
    const target = container.querySelector<HTMLElement>('[data-index="30"]')!
    Object.defineProperty(scroller, 'clientHeight', { value: 100 })
    scroller.getBoundingClientRect = () => ({ top: 0, bottom: 100 }) as DOMRect
    target.getBoundingClientRect = () => ({ top: 600, bottom: 620 }) as DOMRect
    act(() => handle.current!.reveal(30))
    // 600 px below the top, then back by (100 - 20) / 2 to centre it.
    expect(scroller.scrollTop).toBe(560)
  })
})
