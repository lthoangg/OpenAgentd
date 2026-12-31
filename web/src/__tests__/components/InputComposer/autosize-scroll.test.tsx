/**
 * Autosize must not move the transcript. ``resize()`` collapses the textarea
 * to ``auto`` to measure it, which briefly grows the transcript scroller; the
 * browser clamps its scrollTop to the smaller max and the clamp sticks. The
 * layout is modelled here with instance getters (Happy DOM has no layout).
 */
import { describe, it, expect, afterEach, spyOn } from 'bun:test'
import { cleanup, render, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { composerMaxHeight, useTextareaAutosize } from '@/components/InputComposer/autosize'

type Api = ReturnType<typeof useTextareaAutosize>
let api: Api

function Harness({ transcript = true }: { transcript?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  api = useTextareaAutosize(ref)
  return (
    <main>
      {transcript && <div className="oa-chat-scroll" />}
      <div>
        <textarea ref={ref} rows={1} />
      </div>
    </main>
  )
}

function setup(initialTextareaHeight: number, initialScrollTop: number) {
  const view = render(<Harness />)
  const textarea = view.container.querySelector('textarea') as HTMLTextAreaElement
  const scroller = view.container.querySelector('.oa-chat-scroll') as HTMLDivElement

  const composerHeight = () =>
    textarea.style.height === 'auto' ? 20 : parseFloat(textarea.style.height)
  const clientHeight = () => 500 - composerHeight()
  const maxTop = () => 1000 - clientHeight()
  let top = 0
  // A browser re-clamps scrollTop whenever layout changes, not only on access.
  const realStyle = textarea.style
  const style = new Proxy(realStyle, {
    get: (t, p) => Reflect.get(t, p, t),
    set: (t, p, v) => {
      Reflect.set(t, p, v, t)
      top = Math.min(Math.max(top, 0), maxTop())
      return true
    },
  })
  Object.defineProperty(textarea, 'style', { configurable: true, get: () => style })

  Object.defineProperty(textarea, 'scrollHeight', { configurable: true, get: () => 60 })
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 1000 })
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: clientHeight })
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true,
    get: () => (top = Math.min(Math.max(top, 0), maxTop())),
    set: (v: number) => {
      top = Math.min(Math.max(v, 0), maxTop())
    },
  })

  textarea.style.height = `${initialTextareaHeight}px`
  scroller.scrollTop = initialScrollTop
  return { textarea, scroller }
}

describe('useTextareaAutosize keeps the transcript scroll offset', () => {
  afterEach(cleanup)

  it('keeps a transcript at the bottom at the bottom', () => {
    const { textarea, scroller } = setup(60, 560)
    expect(scroller.scrollTop).toBe(560)
    api.resize()
    expect(textarea.style.height).toBe('60px')
    expect(scroller.scrollTop).toBe(560)
  })

  it('leaves a reader scrolled up where they were', () => {
    const { textarea, scroller } = setup(60, 300)
    api.resize()
    expect(textarea.style.height).toBe('60px')
    expect(scroller.scrollTop).toBe(300)
  })

  it('still resizes when there is no transcript (inline composer)', () => {
    const view = render(<Harness transcript={false} />)
    const textarea = view.container.querySelector('textarea') as HTMLTextAreaElement
    Object.defineProperty(textarea, 'scrollHeight', { configurable: true, get: () => 60 })
    api.resize()
    expect(textarea.style.height).toBe('60px')
  })

  it('caps at the CSS max-height (six lines), else 120px', () => {
    const view = render(<Harness transcript={false} />)
    const textarea = view.container.querySelector('textarea') as HTMLTextAreaElement
    Object.defineProperty(textarea, 'scrollHeight', { configurable: true, get: () => 400 })
    api.resize()
    expect(textarea.style.height).toBe('120px')
    textarea.style.maxHeight = '135px'
    api.resize()
    expect(textarea.style.height).toBe('135px')
  })
})

/**
 * A browser scrolls to the caret for typed text only. Ten lines of 20px in a
 * box that shows six; the mirror's lines are modelled from its text.
 */
describe('placeCaret scrolls a tall draft to the caret', () => {
  afterEach(cleanup)

  const LINE = 20
  function Tall({ text }: { text: string }) {
    const ref = useRef<HTMLTextAreaElement>(null)
    api = useTextareaAutosize(ref)
    return (
      <div>
        <textarea ref={ref} defaultValue={text} style={{ lineHeight: `${LINE}px` }} />
        <div data-composer-mirror="">{text}</div>
      </div>
    )
  }

  function scrollAfter(text: string, caret: number, from: number): number {
    const rect = spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) {
      const line = (this.startContainer.textContent ?? '').slice(0, this.startOffset).split('\n').length - 1
      return new DOMRect(0, line * LINE, 8, LINE)
    })
    try {
      const view = render(<Tall text={text} />)
      const textarea = view.container.querySelector('textarea') as HTMLTextAreaElement
      Object.defineProperty(textarea, 'scrollHeight', { configurable: true, get: () => text.split('\n').length * LINE })
      Object.defineProperty(textarea, 'clientHeight', { configurable: true, get: () => 6 * LINE })
      textarea.scrollTop = from
      api.placeCaret(caret)
      expect(textarea.selectionStart).toBe(caret)
      return textarea.scrollTop
    } finally {
      rect.mockRestore()
    }
  }

  const list = Array.from({ length: 10 }, (_, i) => `- ${i}`).join('\n')

  it('goes down to a caret below the box', () => {
    expect(scrollAfter(list, list.length, 0)).toBe(4 * LINE)
  })

  it('goes up to a caret above the box', () => {
    expect(scrollAfter(list, 7, 4 * LINE)).toBe(LINE)
  })

  it('stays where it is when the caret is in view', () => {
    expect(scrollAfter(list, 19, 2 * LINE)).toBe(2 * LINE)
  })

  it('counts the empty lines before the caret', () => {
    const text = `${'a\n'.repeat(7)}\n\n`
    expect(scrollAfter(text, text.length, 0)).toBe(4 * LINE)
    expect(scrollAfter('\n'.repeat(9), 9, 0)).toBe(4 * LINE)
  })
})

describe('the box measures itself again', () => {
  afterEach(() => {
    cleanup()
    delete document.documentElement.dataset.textSize
  })

  it('when the text size changes, without a keystroke', async () => {
    const view = render(<Harness />)
    const textarea = view.container.querySelector('textarea') as HTMLTextAreaElement
    let content = 25
    Object.defineProperty(textarea, 'scrollHeight', { configurable: true, get: () => content })
    textarea.style.maxHeight = '150px'
    api.resize()
    expect(textarea.style.height).toBe('25px')

    content = 27
    document.documentElement.dataset.textSize = 'large'
    await waitFor(() => expect(textarea.style.height).toBe('27px'))
  })
})

describe('composerMaxHeight', () => {
  it('is six line-heights', () => {
    expect(composerMaxHeight()).toBe('6lh')
  })
})
