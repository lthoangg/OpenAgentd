import { afterEach, beforeAll, describe, expect, it } from 'bun:test'

import { cleanHtml, installCleanCopy } from '@/lib/text/clean-copy'

beforeAll(installCleanCopy)
afterEach(() => {
  document.getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
})

function range(html: string, start = '.oa-prose', end = start): Range {
  document.body.innerHTML = html
  const selected = document.createRange()
  selected.setStart(document.querySelector(start)!, 0)
  const last = document.querySelector(end)!
  selected.setEnd(last, last.childNodes.length)
  return selected
}

describe('cleanHtml', () => {
  it('keeps the structure and drops colours, captions and controls', () => {
    const html = cleanHtml(range(`<div class="oa-prose"><p style="color:red">A <strong class="x">bold</strong> <a href="https://a.b" class="l">link</a></p>
      <div data-slot="code-block"><div data-copy-skip=""><span>ts</span><button>Copy</button></div><pre class="p"><code><span class="k">const</span> a</code></pre></div>
      <table><tbody><tr><td colspan="2">1</td></tr></tbody></table></div>`))
    expect(html).toContain('<p>A <strong>bold</strong> <a href="https://a.b">link</a></p>')
    expect(html).toContain('<pre><code>const a</code></pre>')
    expect(html).toContain('<td colspan="2">1</td>')
    expect(html).not.toMatch(/style=|class=|data-|Copy|>ts</)
  })

  it('keeps list items in a list and rows in a table, and leaves words of one item as words', () => {
    expect(cleanHtml(range('<div class="oa-prose"><ol start="3"><li>a</li><li>b</li></ol></div>', 'ol'))).toBe('<ol start="3"><li>a</li><li>b</li></ol>')
    expect(cleanHtml(range('<div class="oa-prose"><ul><li>only words</li></ul></div>', 'li'))).toBe('only words')
    expect(cleanHtml(range('<div class="oa-prose"><table><tbody><tr><td>1</td></tr></tbody></table></div>', 'tr'))).toBe('<table><tr><td>1</td></tr></table>')
  })

  it('puts the words for a picture only this app can open', () => {
    expect(cleanHtml(range('<div class="oa-prose"><p><img src="/api/media/x.png" alt="Chart"></p></div>'))).toBe('<p>Chart</p>')
  })
})

describe('copying', () => {
  const copy = (target: Element) => {
    const written: Record<string, string> = {}
    const event = new Event('copy', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { setData: (type: string, value: string) => { written[type] = value } } })
    target.dispatchEvent(event)
    return { written, prevented: event.defaultPrevented }
  }

  it('writes the clean text of a reply', () => {
    document.getSelection()!.addRange(range('<div class="oa-prose"><p style="color:red">Hi</p></div>'))
    const { written, prevented } = copy(document.querySelector('p')!)
    expect(prevented).toBe(true)
    expect(written['text/html']).toBe('<p>Hi</p>')
    expect(written['text/plain']).toBe('Hi')
  })

  it('leaves other text and text fields alone', () => {
    document.getSelection()!.addRange(range('<p class="other">Hi</p><div class="oa-prose">x</div>', '.other'))
    expect(copy(document.querySelector('.other')!).prevented).toBe(false)

    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range('<div class="oa-prose">x</div><textarea></textarea>'))
    expect(copy(document.querySelector('textarea')!).prevented).toBe(false)
  })
})
