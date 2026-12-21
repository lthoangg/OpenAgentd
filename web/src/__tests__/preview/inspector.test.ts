/**
 * The preview inspector (`appv3/crates/preview/assets/inspector.js`) that the
 * backend adds to previewed pages, run inside a Happy DOM iframe so it sees
 * a parent window like the review dock.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const CODE = readFileSync(new URL('../../../../appv3/crates/preview/assets/inspector.js', import.meta.url), 'utf8')
const NS = 'openagentd-preview'

interface Internals {
  selectorFor: (el: Element) => string
  describe: (el: Element) => Record<string, unknown>
  flush: () => void
  getMode: () => string
  runCommand: (envelope: { id: string; command: Record<string, unknown> }) => Promise<void>
  cursorState: () => { visible: boolean; x: number | null; y: number | null; label: string }
  setCursorTiming: (timing: { move?: number; idle?: number }) => void
}

type FrameWindow = Window & typeof globalThis & { eval: (code: string) => void; __openagentdPreviewInternals: Internals }

let frame: FrameWindow
let received: Record<string, unknown>[]
let posted: { url: string; body: string }[]
let replies: { id: string; ok: boolean; result?: { text?: string; element?: Record<string, unknown> }; error?: string }[]
// The agent long poll: the first GET gets `nextCommand` (if any), later ones hang.
let nextCommand: Record<string, unknown> | null
const onMessage = (event: MessageEvent) => {
  if (event.data?.ns === NS) received.push(event.data)
}

function sendFromParent(data: Record<string, unknown>, source: unknown = frame.parent) {
  frame.dispatchEvent(new frame.MessageEvent('message', { data: { ns: NS, v: 1, ...data }, source: source as MessageEventSource }))
}

beforeEach(() => {
  received = []
  posted = []
  replies = []
  nextCommand = null
  window.addEventListener('message', onMessage)
  const iframe = document.createElement('iframe')
  document.body.appendChild(iframe)
  frame = iframe.contentWindow as FrameWindow
  frame.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url) === '/__openagentd/agent') {
      if (init?.method === 'POST') {
        replies.push(JSON.parse(String(init.body)))
        return new Response(null, { status: 204 })
      }
      if (nextCommand) {
        const body = JSON.stringify(nextCommand)
        nextCommand = null
        return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Promise<Response>(() => {})
    }
    posted.push({ url: String(url), body: String(init?.body) })
    return new Response(null, { status: 204 })
  }) as typeof fetch
  frame.document.body.innerHTML = [
    '<main>',
    '<section class="pricing"><button class="cta">Start   free</button><button>Other</button></section>',
    '<div id="uniq"><span>x</span></div>',
    '<p data-testid="note">n</p>',
    '</main>',
  ].join('')
  frame.eval(CODE)
})

afterEach(() => {
  window.removeEventListener('message', onMessage)
  document.body.innerHTML = ''
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
const internals = () => frame.__openagentdPreviewInternals

describe('preview inspector', () => {
  it('reports ready to the dock', async () => {
    await settle()
    expect(received.some((m) => m.type === 'ready' && m.status === 'ok')).toBe(true)
  })

  it('names its document on every ready, and says when the page starts to leave', async () => {
    sendFromParent({ type: 'hello' })
    await settle()
    const docs = received.filter((m) => m.type === 'ready').map((m) => m.doc)
    expect(docs.length).toBe(2)
    expect(typeof docs[0]).toBe('string')
    expect(docs[1]).toBe(docs[0])
    frame.dispatchEvent(new frame.Event('beforeunload'))
    await settle()
    expect(received.some((m) => m.type === 'leaving')).toBe(true)
  })

  it('stops the page from rubber-banding past its edges, at zero specificity', () => {
    const css = Array.from(frame.document.documentElement.querySelectorAll('style')).map((s) => s.textContent).join('')
    expect(css).toContain(':where(html,body){overscroll-behavior:none}')
  })

  it('shows a pin the dock asks for by scrolling its element into view', () => {
    const cta = frame.document.querySelector('button.cta') as HTMLElement
    let scrolled = 0
    cta.scrollIntoView = () => { scrolled += 1 }
    sendFromParent({ type: 'pins', pins: [{ n: 2, selector: 'button.cta' }] })
    sendFromParent({ type: 'show-pin', n: 2 })
    expect(scrolled).toBe(1)
    // A pin that is not on the page (or a number never sent) is left alone.
    sendFromParent({ type: 'show-pin', n: 9 })
    expect(scrolled).toBe(1)
  })

  it('scrolls the page the dock asks it to, by its own text lines and both ways', () => {
    const lines: number[] = []
    frame.scrollBy = ((_x: number, y: number) => { lines.push(y) }) as typeof frame.scrollBy
    frame.document.body.style.lineHeight = '20px'
    sendFromParent({ type: 'scroll', lines: 3 })
    sendFromParent({ type: 'scroll', lines: -3 })
    expect(lines).toEqual([60, -60])
  })

  it('scrolls to the top or bottom when the dock asks for an edge', () => {
    const calls: number[] = []
    frame.scrollTo = ((_x: number, y: number) => { calls.push(y) }) as typeof frame.scrollTo
    Object.defineProperty(frame.document.documentElement, 'scrollHeight', { configurable: true, value: 4200 })
    // The next two messages are the edge asks: g g and G in Vim mode.
    sendFromParent({ type: 'scroll', to: 'top' })
    sendFromParent({ type: 'scroll', to: 'bottom' })
    expect(calls).toEqual([0, 4200])
  })

  it('builds short, stable selectors', () => {
    const doc = frame.document
    const buttons = doc.querySelectorAll('button')
    expect(internals().selectorFor(buttons[1])).toBe('body > main > section > button:nth-of-type(2)')
    expect(internals().selectorFor(doc.querySelector('#uniq span') as Element)).toBe('#uniq > span')
    expect(internals().selectorFor(doc.querySelector('p') as Element)).toBe('p[data-testid="note"]')
    const d = internals().describe(buttons[0])
    expect(d.tag).toBe('button')
    expect(d.classes).toEqual(['cta'])
    expect(d.text).toBe('Start free')
    expect(d.html).toBe('<button class="cta">')
  })

  it('picks elements only in inspect mode and keeps the click from the page', async () => {
    const button = frame.document.querySelector('button.cta') as HTMLButtonElement
    let pageClicks = 0
    button.addEventListener('click', () => pageClicks++)

    button.click()
    expect(pageClicks).toBe(1)

    sendFromParent({ type: 'set-mode', mode: 'inspect' }, {})
    expect(internals().getMode()).toBe('browse')
    sendFromParent({ type: 'set-mode', mode: 'inspect' })
    expect(internals().getMode()).toBe('inspect')

    button.click()
    await settle()
    expect(pageClicks).toBe(1)
    const select = received.find((m) => m.type === 'select') as { element: { selector: string } } | undefined
    expect(select?.element.selector).toBe('body > main > section > button:nth-of-type(1)')

    frame.dispatchEvent(new frame.KeyboardEvent('keydown', { key: 'Escape' }))
    await settle()
    expect(internals().getMode()).toBe('browse')
    expect(received.some((m) => m.type === 'mode' && m.mode === 'browse')).toBe(true)
  })

  it('forwards Alt+C to the dock unless the user is typing', async () => {
    frame.document.body.insertAdjacentHTML('beforeend', '<input id="field">')
    const press = (target: EventTarget) => {
      const event = new frame.KeyboardEvent('keydown', { key: 'ç', code: 'KeyC', altKey: true, bubbles: true, cancelable: true })
      target.dispatchEvent(event)
      return event
    }
    expect(press(frame.document.body).defaultPrevented).toBe(true)
    await settle()
    expect(received.filter((m) => m.type === 'shortcut' && m.name === 'toggle-design')).toHaveLength(1)
    press(frame.document.getElementById('field') as HTMLElement)
    await settle()
    expect(received.filter((m) => m.type === 'shortcut')).toHaveLength(1)
  })

  it('forwards the close-tab shortcut so it never reaches the native Close Window', async () => {
    frame.document.body.insertAdjacentHTML('beforeend', '<input id="field">')
    // Cmd+W on macOS, Ctrl+W elsewhere, matching the dock's own handler.
    const mac = /Mac|iPhone|iPad|iPod/.test(frame.navigator.platform || frame.navigator.userAgent)
    const press = (target: EventTarget, extra: KeyboardEventInit = {}) => {
      const event = new frame.KeyboardEvent('keydown', { key: 'w', code: 'KeyW', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true, ...extra })
      target.dispatchEvent(event)
      return event
    }
    const closes = () => received.filter((m) => m.type === 'shortcut' && m.name === 'close-tab')
    expect(press(frame.document.body).defaultPrevented).toBe(true)
    // Also from a text field: the dock closes its tab from fields too.
    expect(press(frame.document.getElementById('field') as HTMLElement).defaultPrevented).toBe(true)
    await settle()
    expect(closes()).toHaveLength(2)

    // Other combinations stay with the page.
    expect(press(frame.document.body, { shiftKey: true }).defaultPrevented).toBe(false)
    expect(press(frame.document.body, { metaKey: !mac, ctrlKey: mac }).defaultPrevented).toBe(false)
    expect(press(frame.document.body, { metaKey: false, ctrlKey: false }).defaultPrevented).toBe(false)
    await settle()
    expect(closes()).toHaveLength(2)
  })

  describe('with the dock keymap', () => {
    const KEYS_NS = 'openagentd-keys'
    let keys: Record<string, unknown>[]
    const onKeys = (event: MessageEvent) => { if (event.data?.ns === KEYS_NS) keys.push(event.data) }
    const keymap = {
      mac: false,
      escape: true,
      chords: [
        { key: 'w', mod: true, shift: false, alt: false },
        { key: 'k', mod: true, shift: false, alt: false },
        { key: 'c', code: 'KeyC', mod: false, shift: false, alt: true },
      ],
    }
    const press = (target: EventTarget, init: KeyboardEventInit) => {
      const event = new frame.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      target.dispatchEvent(event)
      return event
    }

    beforeEach(() => {
      keys = []
      window.addEventListener('message', onKeys)
      sendFromParent({ type: 'keymap', keymap })
    })
    afterEach(() => window.removeEventListener('message', onKeys))

    it('forwards the app chords the page left alone, instead of the fixed shortcuts', async () => {
      expect(press(frame.document.body, { key: 'k', ctrlKey: true }).defaultPrevented).toBe(true)
      press(frame.document.body, { key: 'w', code: 'KeyW', ctrlKey: true })
      press(frame.document.body, { key: 'ç', code: 'KeyC', altKey: true })
      await settle()
      expect(keys.map((m) => m.key)).toEqual(['k', 'w', 'ç'])
      expect(received.filter((m) => m.type === 'shortcut')).toHaveLength(0)
    })

    it('keeps keys the page handled, and Alt chords typed in a field', async () => {
      frame.document.body.insertAdjacentHTML('beforeend', '<input id="field">')
      frame.document.body.addEventListener('keydown', (e) => { if (e.key === 'k') e.preventDefault() }, { once: true })
      press(frame.document.body, { key: 'k', ctrlKey: true })
      expect(press(frame.document.getElementById('field') as HTMLElement, { key: 'ç', code: 'KeyC', altKey: true }).defaultPrevented).toBe(false)
      await settle()
      expect(keys).toHaveLength(0)
    })

    it('forwards Vim mode’s bare keys from the page unless the user is typing', async () => {
      keys = []
      sendFromParent({
        type: 'keymap',
        keymap: {
          mac: false,
          escape: true,
          chords: [
            { key: 'g' }, { key: 'g', shift: true }, { key: 'j' }, { key: ' ' },
            { key: 'w' }, { key: 'h' }, { key: 'i' },
          ],
        },
      })
      frame.document.body.insertAdjacentHTML('beforeend', '<input id="field"><textarea id="writer"></textarea><button id="button"><span id="button-child">Go</span></button><summary id="summary">More</summary><a id="link" href="#x">Link</a><div id="switch" role="switch" tabindex="0"></div>')
      const field = frame.document.getElementById('field') as HTMLElement
      // The page’s own inputs keep every key, Shift held or not.
      expect(press(field, { key: 'j' }).defaultPrevented).toBe(false)
      expect(press(field, { key: 'G', code: 'KeyG', shiftKey: true }).defaultPrevented).toBe(false)
      expect(press(field, { key: ' ' }).defaultPrevented).toBe(false)
      // Space on a focused control belongs to the control, not the app leader.
      for (const id of ['button', 'button-child', 'summary', 'link', 'switch']) {
        expect(press(frame.document.getElementById(id) as HTMLElement, { key: ' ' }).defaultPrevented).toBe(false)
      }
      expect(press(frame.document.body, { key: 'j' }).defaultPrevented).toBe(true)
      expect(press(frame.document.body, { key: 'G', code: 'KeyG', shiftKey: true }).defaultPrevented).toBe(true)
      expect(press(frame.document.body, { key: ' ' }).defaultPrevented).toBe(true)
      // IME composition and a page handler that took the key stay with the page.
      expect(press(frame.document.body, { key: 'k', isComposing: true }).defaultPrevented).toBe(false)
      frame.document.body.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'w') e.preventDefault() }, { once: true })
      expect(press(frame.document.body, { key: 'w' }).defaultPrevented).toBe(true)
      await settle()
      expect(keys.map((m) => [m.key, m.shiftKey])).toEqual([['j', false], ['G', true], [' ', false]])
    })

    it('forwards Backspace and posts end for keys it does not forward in Vim mode', async () => {
      keys = []
      sendFromParent({
        type: 'keymap',
        keymap: { mac: false, escape: true, vim: true, chords: [{ key: 'j' }, { key: 'Backspace' }] },
      })
      const ends = () => received.filter((m) => m.type === 'end')
      frame.document.body.insertAdjacentHTML('beforeend', '<input id="field">')
      const field = frame.document.getElementById('field') as HTMLElement
      expect(press(frame.document.body, { key: 'Backspace' }).defaultPrevented).toBe(true)
      expect(press(field, { key: 'Backspace' }).defaultPrevented).toBe(false)
      expect(press(frame.document.body, { key: 'x' }).defaultPrevented).toBe(false)
      frame.document.body.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'w') e.preventDefault() }, { once: true })
      expect(press(frame.document.body, { key: 'w' }).defaultPrevented).toBe(true)
      expect(press(frame.document.body, { key: 'j' }).defaultPrevented).toBe(true)
      expect(press(frame.document.body, { key: 'Shift', shiftKey: true }).defaultPrevented).toBe(false)
      await settle()
      expect(keys.map((m) => m.key)).toEqual(['Backspace', 'j'])
      expect(ends()).toHaveLength(3)
    })

    it('leaves unlisted keys alone when Vim mode is off', async () => {
      press(frame.document.body, { key: 'x' })
      await settle()
      expect(received.some((m) => m.type === 'end')).toBe(false)
    })

    it('forwards any unhandled bare printable key while Vim mode is on, never from a field or a page handler', async () => {
      keys = []
      sendFromParent({ type: 'keymap', keymap: { mac: false, escape: false, bare: true, chords: [] } })
      frame.document.body.insertAdjacentHTML('beforeend', [
        '<input id="field">',
        '<textarea id="writer"></textarea>',
        '<select id="picker"><option>a</option></select>',
        '<div id="editor" contenteditable="true">x</div>',
        '<button id="button">Go</button>',
      ].join(''))
      const target = (id: string) => frame.document.getElementById(id) as HTMLElement
      // Every field keeps its keys, shifted or not, and so does Space on a control.
      for (const id of ['field', 'writer', 'picker', 'editor']) {
        expect(press(target(id), { key: 'x' }).defaultPrevented).toBe(false)
        expect(press(target(id), { key: 'j' }).defaultPrevented).toBe(false)
      }
      expect(press(target('button'), { key: ' ' }).defaultPrevented).toBe(false)
      // Unbound printable keys and Space off controls go to the dock.
      expect(press(frame.document.body, { key: 'x' }).defaultPrevented).toBe(true)
      expect(press(frame.document.body, { key: '?' }).defaultPrevented).toBe(true)
      expect(press(frame.document.body, { key: ' ' }).defaultPrevented).toBe(true)
      // Named, non-printable keys stay with the page.
      expect(press(frame.document.body, { key: 'Enter' }).defaultPrevented).toBe(false)
      expect(press(frame.document.body, { key: 'ArrowDown' }).defaultPrevented).toBe(false)
      // The page handles its own key first, and IME composition stays with the page.
      frame.document.body.addEventListener('keydown', (event) => { if ((event as KeyboardEvent).key === 'j') event.preventDefault() }, { once: true })
      expect(press(frame.document.body, { key: 'j' }).defaultPrevented).toBe(true)
      expect(press(frame.document.body, { key: 'k', isComposing: true }).defaultPrevented).toBe(false)
      await settle()
      expect(keys.map((m) => m.key)).toEqual(['x', '?', ' '])

      // With Vim mode off the dock sends no bare flag (or adds bare chords), so a bare key stays with the page.
      sendFromParent({ type: 'keymap', keymap: { mac: false, escape: false, chords: [] } })
      expect(press(frame.document.body, { key: 'z' }).defaultPrevented).toBe(false)
      await settle()
      expect(keys.map((m) => m.key)).toEqual(['x', '?', ' '])
    })

    it('keeps keys from fields and controls inside a shadow root while Vim mode is on', async () => {
      keys = []
      sendFromParent({ type: 'keymap', keymap: { mac: false, escape: false, bare: true, chords: [{ key: 'j' }] } })
      const host = frame.document.createElement('div')
      frame.document.body.appendChild(host)
      const shadow = host.attachShadow({ mode: 'open' })
      shadow.innerHTML = '<input id="shadow-field"><textarea id="shadow-writer"></textarea><div id="shadow-editor" contenteditable="true">x</div><button id="shadow-button"><span id="shadow-button-child">Go</span></button>'
      const target = (id: string) => shadow.getElementById(id) as HTMLElement
      // In a browser the window listener sees target = the shadow host and
      // composedPath()[0] = the inner element; Happy DOM does not retarget, so
      // shape the event the browser delivers.
      const pressInShadow = (inner: HTMLElement, key: string) => {
        const event = new frame.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true })
        const path: EventTarget[] = []
        let node: Node | null = inner
        while (node) {
          path.push(node)
          node = node.parentNode ?? (node as ShadowRoot).host ?? null
        }
        path.push(frame)
        Object.defineProperty(event, 'composedPath', { value: () => path })
        host.dispatchEvent(event)
        return event
      }
      for (const id of ['shadow-field', 'shadow-writer', 'shadow-editor']) {
        expect(pressInShadow(target(id), 'j').defaultPrevented).toBe(false)
        expect(pressInShadow(target(id), 'x').defaultPrevented).toBe(false)
      }
      expect(pressInShadow(target('shadow-button'), ' ').defaultPrevented).toBe(false)
      expect(pressInShadow(target('shadow-button-child'), ' ').defaultPrevented).toBe(false)
      // The shadow host itself is not a field: a bare key there still goes to the dock.
      expect(pressInShadow(host, 'j').defaultPrevented).toBe(true)
      await settle()
      expect(keys.map((m) => m.key)).toEqual(['j'])
    })

    it('forwards unhandled Escape, but Escape leaves inspect mode first', async () => {
      press(frame.document.body, { key: 'Escape' })
      sendFromParent({ type: 'set-mode', mode: 'inspect' })
      press(frame.document.body, { key: 'Escape' })
      await settle()
      expect(keys.map((m) => m.key)).toEqual(['Escape'])
      expect(internals().getMode()).toBe('browse')
    })

    it('forwards Control chords on macOS (⌃`, ⌃⌥←), from fields too, but not with ⌘', async () => {
      sendFromParent({
        type: 'keymap',
        keymap: {
          mac: true,
          escape: false,
          chords: [
            { key: 'w', mod: true, shift: false, alt: false },
            { key: '`', code: 'Backquote', mod: false, ctrl: true, shift: false, alt: false },
            { key: 'ArrowLeft', mod: false, ctrl: true, shift: false, alt: true },
          ],
        },
      })
      frame.document.body.insertAdjacentHTML('beforeend', '<input id="field">')
      const field = frame.document.getElementById('field') as HTMLElement
      expect(press(frame.document.body, { key: '`', code: 'Backquote', ctrlKey: true }).defaultPrevented).toBe(true)
      expect(press(field, { key: 'ArrowLeft', ctrlKey: true, altKey: true }).defaultPrevented).toBe(true)
      expect(press(frame.document.body, { key: '`', code: 'Backquote', ctrlKey: true, metaKey: true }).defaultPrevented).toBe(false)
      expect(press(frame.document.body, { key: 'w', code: 'KeyW', ctrlKey: true }).defaultPrevented).toBe(false)
      expect(press(frame.document.body, { key: 'w', code: 'KeyW', metaKey: true }).defaultPrevented).toBe(true)
      await settle()
      expect(keys.map((m) => m.key)).toEqual(['`', 'ArrowLeft', 'w'])
    })
  })

  it('forwards console output to the dock and the backend', async () => {
    frame.console.error('boom', { a: 1 })
    frame.console.warn(new Error('careful'))
    internals().flush()
    await settle()
    const batch = received.find((m) => m.type === 'console') as { entries: { level: string; message: string }[] } | undefined
    expect(batch?.entries.map((e) => e.level)).toEqual(['error', 'warn'])
    expect(batch?.entries[0].message).toBe('boom {"a":1}')
    expect(batch?.entries[1].message).toContain('careful')
    expect(posted).toHaveLength(1)
    expect(posted[0].url).toBe('/__openagentd/console')
    expect(JSON.parse(posted[0].body).entries).toHaveLength(2)
  })
})

describe('preview inspector — agent commands', () => {
  let seq = 0
  async function run(command: Record<string, unknown>) {
    const id = `c${++seq}`
    await internals().runCommand({ id, command })
    const reply = replies.find((r) => r.id === id)
    if (!reply) throw new Error(`no reply for ${id}`)
    return reply
  }

  beforeEach(() => {
    frame.document.body.innerHTML = [
      '<h1>Pricing</h1>',
      '<p>Billed <b>yearly</b></p>',
      '<div style="display:none"><button>Hidden</button></div>',
      '<form id="f"><label for="email">Email</label><input id="email" name="email">',
      '<select name="plan"><option value="s">Starter</option><option value="p">Pro</option></select>',
      '<input type="checkbox" aria-label="Agree">',
      '<button type="submit" class="cta">Start free</button></form>',
      '<a href="/about">About us</a>',
    ].join('')
    // The cursor jumps instead of gliding, so commands run at once.
    internals().setCursorTiming({ move: 0 })
  })

  it('outlines the page with refs on controls, skipping hidden parts', async () => {
    const reply = await run({ action: 'snapshot' })
    expect(reply.ok).toBe(true)
    const text = reply.result?.text ?? ''
    expect(text.split('\n')[0]).toMatch(/^Page: /)
    expect(text).toContain('Viewport 1024×768, scrolled 0 of 0px')
    expect(text).toContain('heading(1) "Pricing"')
    expect(text).toContain('text "Billed yearly"')
    expect(text).toContain('[e1] input[text] "Email"')
    expect(text).toContain('[e2] select "plan" value="s" options=["Starter", "Pro"]')
    expect(text).toContain('[e3] input[checkbox] "Agree" unchecked')
    expect(text).toContain('[e4] button "Start free"')
    expect(text).toContain('[e5] link "About us" -> /about')
    expect(text).not.toContain('Hidden')
    expect(received.some((m) => m.type === 'agent' && m.action === 'snapshot')).toBe(true)
  })

  it('clicks, fills, checks, selects, and submits with Enter', async () => {
    const doc = frame.document
    // Each reply waits 250 ms for the page to settle; this test checks what
    // the actions do, so the page's clock runs 25 times faster.
    const pageSetTimeout = frame.setTimeout
    frame.setTimeout = ((callback: () => void, ms?: number) => pageSetTimeout(callback, (ms ?? 0) / 25)) as typeof frame.setTimeout
    let clicks = 0
    let inputs = 0
    let submits = 0
    doc.querySelector('button.cta')?.addEventListener('click', (e) => { clicks++; e.preventDefault() })
    doc.querySelector('#email')?.addEventListener('input', () => inputs++)
    doc.querySelector('form')?.addEventListener('submit', (e) => { submits++; e.preventDefault() })
    await run({ action: 'snapshot' })

    // Design mode is on, but the agent's own events still reach the page.
    sendFromParent({ type: 'set-mode', mode: 'inspect' })
    const clicked = await run({ action: 'click', ref: 'e4' })
    expect(clicked.result?.text).toMatch(/^Clicked <button> "Start free"\. Page is now \S+\.$/)
    expect(clicks).toBe(1)

    expect((await run({ action: 'fill', ref: 'e1', value: 'a@b.co' })).ok).toBe(true)
    expect((doc.querySelector('#email') as HTMLInputElement).value).toBe('a@b.co')
    expect(inputs).toBe(1)
    await run({ action: 'fill', ref: 'e2', value: 'Pro' })
    expect((doc.querySelector('select') as HTMLSelectElement).value).toBe('p')
    await run({ action: 'fill', ref: 'e3', value: 'true' })
    expect((doc.querySelector('input[type=checkbox]') as HTMLInputElement).checked).toBe(true)

    await run({ action: 'press', ref: 'e1', key: 'Enter' })
    expect(submits).toBe(1)
  })

  it('reports bad refs, bad selectors, and foreign navigation as errors', async () => {
    expect(await run({ action: 'click', ref: 'e9' })).toMatchObject({ ok: false, error: expect.stringContaining('No element e9') })
    expect(await run({ action: 'click', selector: '#nope' })).toMatchObject({ ok: false, error: expect.stringContaining('No element matches #nope') })
    expect(await run({ action: 'navigate', to: 'https://example.com/' })).toMatchObject({ ok: false, error: expect.stringContaining('within the preview') })
    expect(await run({ action: 'fill', selector: 'h1', value: 'x' })).toMatchObject({ ok: false, error: expect.stringContaining('not a form field') })
    expect(await run({ action: 'dance' })).toMatchObject({ ok: false, error: 'Unknown action dance.' })
  })

  it('says which document a snapshot came from, and refuses a ref from another one', async () => {
    const shot = (await run({ action: 'snapshot' })) as unknown as { ok: boolean; result: { doc: string; at: string } }
    expect(shot.ok).toBe(true)
    expect(shot.result.doc).toMatch(/\S+/)
    // The same document: the ref is this snapshot's.
    expect(await run({ action: 'inspect', ref: 'e1', doc: shot.result.doc, from: shot.result.at })).toMatchObject({ ok: true })
    // A snapshot of another document (the page navigated, or another copy answered).
    const other = await run({ action: 'click', ref: 'e1', doc: 'another-document', from: '/apps' })
    expect(other.ok).toBe(false)
    expect(String(other.error)).toContain('Ref e1 is from the snapshot of /apps, but the page is now ')
    // (The server adds the page as it is now to an error that says this.)
    expect(String(other.error)).toContain('another document; take a new snapshot.')
    // The same path in a new document: the page reloaded, which the message says.
    const reloaded = await run({ action: 'click', ref: 'e1', doc: 'another-document', from: shot.result.at })
    expect(reloaded.ok).toBe(false)
    expect(String(reloaded.error)).toContain(`Ref e1 is from an earlier load of ${shot.result.at}: the page reloaded`)
    expect(String(reloaded.error)).not.toContain('another document')
  })

  it('shows a labeled cursor on the acted-on element and fades it when idle', async () => {
    await run({ action: 'snapshot' })
    // Reading the page alone does not bring the cursor up.
    expect(internals().cursorState().visible).toBe(false)

    await run({ action: 'click', ref: 'e3' })
    const r = (frame.document.querySelector('input[type=checkbox]') as HTMLElement).getBoundingClientRect()
    expect(internals().cursorState()).toEqual({ visible: true, x: r.left + r.width / 2, y: r.top + r.height / 2, label: 'Clicking' })

    // The reply waits 250 ms for the page to settle, longer than this idle time.
    internals().setCursorTiming({ idle: 30 })
    await run({ action: 'fill', ref: 'e1', value: 'x' })
    expect(internals().cursorState()).toMatchObject({ visible: false, label: 'Typing' })
  })

  it('waits for text and inspects elements', async () => {
    setTimeout(() => { frame.document.body.insertAdjacentHTML('beforeend', '<p>Saved!</p>') }, 150)
    const waited = await run({ action: 'wait', text: 'Saved!', timeout_ms: 2000 })
    expect(waited.result?.text).toMatch(/^Found "Saved!" after \d+ ms\.$/)
    const timedOut = await run({ action: 'wait', selector: '.never', timeout_ms: 150 })
    expect(timedOut.error).toContain('Timed out after 150 ms')
    const inspected = await run({ action: 'inspect', selector: 'button.cta' })
    expect(inspected.result?.element?.selector).toBe('#f > button')
    expect(String(inspected.result?.element?.outerHTML)).toContain('Start free')
  })

  it('answers a snapshot for another path with an error, and waits for the page to settle when asked', async () => {
    const path = frame.location.pathname
    expect(await run({ action: 'snapshot', path: '/elsewhere' })).toMatchObject({ ok: false, error: `The page is at ${path}, not /elsewhere yet.` })
    expect(await run({ action: 'snapshot', width: 390 })).toMatchObject({ ok: false, error: 'The page is 1024px wide, not 390px yet.' })
    // A page drawn scaled (a site's view at a device size) may round a pixel off.
    expect(await run({ action: 'snapshot', width: 1025 })).toMatchObject({ ok: true })
    expect(await run({ action: 'snapshot', width: 1026 })).toMatchObject({ ok: false })
    setTimeout(() => { frame.document.body.insertAdjacentHTML('beforeend', '<button>Late</button>') }, 100)
    const settled = await run({ action: 'snapshot', settle: true, path })
    expect(settled.result?.text).toContain('button "Late"')
  })

  it('has no handoff action any more', async () => {
    expect(await run({ action: 'handoff', text: 'Type your email.' })).toMatchObject({ ok: false })
  })

  it('never shows what the user typed in a password, one-time code or card field', async () => {
    frame.document.body.innerHTML = [
      '<input type="password" aria-label="Password" value="hunter2">',
      '<input autocomplete="one-time-code" aria-label="Code" value="123456">',
      '<input autocomplete="billing cc-number" aria-label="Card" value="4242424242424242">',
      '<input aria-label="Name" value="Ada">',
    ].join('')
    const text = (await run({ action: 'snapshot' })).result?.text ?? ''
    for (const secret of ['hunter2', '123456', '4242']) expect(text).not.toContain(secret)
    expect(text).toContain('"Code" value=(hidden)')
    expect(text).toContain('"Name" value="Ada"')
  })

  it('picks commands up from the long poll and posts the result', async () => {
    const iframe = document.createElement('iframe')
    document.body.appendChild(iframe)
    const second = iframe.contentWindow as FrameWindow
    second.document.body.innerHTML = '<button>Go</button>'
    second.fetch = frame.fetch
    nextCommand = { id: 'poll-1', command: { action: 'snapshot' } }
    second.eval(CODE)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const reply = replies.find((r) => r.id === 'poll-1')
    expect(reply?.ok).toBe(true)
    expect(reply?.result?.text).toContain('[e1] button "Go"')
  })
})

describe('preview inspector — React 19 sources', () => {
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  function vlq(n: number): string {
    let v = n < 0 ? (-n << 1) | 1 : n << 1
    let out = ''
    do {
      let digit = v & 31
      v >>>= 5
      if (v) digit |= 32
      out += B64[digit]
    } while (v)
    return out
  }
  // Generated line 3, column 5 (the JSX call) maps to Pricing.tsx line 42.
  const map = { version: 3, sources: ['Pricing.tsx'], mappings: `;;${vlq(0)}${vlq(0)}${vlq(10)}${vlq(0)},${vlq(4)}${vlq(0)}${vlq(31)}${vlq(2)}` }
  const withMap = `import x from "/x";\n\nexport const a = jsxDEV("button")\n//# sourceMappingURL=data:application/json;base64,${btoa(JSON.stringify(map))}`

  /** A same-origin frame (the inspector only follows frames from its own origin). */
  async function loadFrame(modules: Record<string, string>) {
    const happyDOM = (window as unknown as { happyDOM: { settings: { fetch: { interceptor: unknown } } } }).happyDOM
    happyDOM.settings.fetch.interceptor = {
      beforeAsyncRequest: async ({ request }: { request: Request }) =>
        request.url.includes('/frame-page') ? new Response('<!doctype html><html><head></head><body></body></html>', { headers: { 'content-type': 'text/html' } }) : undefined,
    }
    const iframe = document.createElement('iframe')
    iframe.src = `${window.location.origin}/frame-page`
    document.body.appendChild(iframe)
    await new Promise((resolve) => iframe.addEventListener('load', resolve))
    happyDOM.settings.fetch.interceptor = null
    const win = iframe.contentWindow as FrameWindow
    const fetched: string[] = []
    win.fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url)
      if (u.endsWith('/__openagentd/agent')) {
        if (init?.method === 'POST') {
          replies.push(JSON.parse(String(init.body)))
          return new Response(null, { status: 204 })
        }
        return new Promise<Response>(() => {})
      }
      fetched.push(u)
      const path = new URL(u).pathname
      return path in modules ? new Response(modules[path]) : new Response('', { status: 404 })
    }) as typeof fetch
    win.eval(CODE)
    return { win, fetched }
  }

  function reactButton(win: Window, stack: string) {
    const button = win.document.createElement('button')
    button.textContent = 'Start free'
    function Pricing() {}
    Object.assign(button, { '__reactFiber$abc': { type: 'button', _debugStack: { stack }, return: { type: Pricing, return: null } } })
    win.document.body.appendChild(button)
  }

  async function inspectSource(win: FrameWindow) {
    const id = `src-${Math.random()}`
    await (win.__openagentdPreviewInternals as Internals).runCommand({ id, command: { action: 'inspect', selector: 'button' } })
    return replies.find((r) => r.id === id)?.result?.element?.source
  }

  it('maps the JSX call site through the module source map (V8 stacks)', async () => {
    const { win, fetched } = await loadFrame({ '/src/Pricing.tsx': withMap })
    const origin = window.location.origin
    reactButton(win, `Error: react-stack-top-frame\n    at exports.jsxDEV (${origin}/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:250:30)\n    at Pricing (${origin}/src/Pricing.tsx?t=1:3:5)`)
    expect(await inspectSource(win)).toEqual({ file: '/src/Pricing.tsx', line: 42, component: 'Pricing' })
    // The dependency frame is skipped, and the module is fetched once.
    expect(fetched).toEqual([`${origin}/src/Pricing.tsx?t=1`])
    await inspectSource(win)
    expect(fetched).toHaveLength(1)
  })

  it('reads Safari and Firefox stacks, and falls back to the file without a map', async () => {
    const { win } = await loadFrame({ '/src/Plain.tsx': 'export const a = 1\n' })
    reactButton(win, `jsxDEV@${window.location.origin}/node_modules/.vite/deps/react.js:1:1\nPricing@${window.location.origin}/src/Plain.tsx?t=2:3:5`)
    expect(await inspectSource(win)).toEqual({ file: '/src/Plain.tsx', line: null, component: 'Pricing' })
  })

  it('ignores frames from other origins', async () => {
    const { win, fetched } = await loadFrame({})
    reactButton(win, 'Error\n    at Pricing (https://cdn.example.com/app.js:3:5)')
    expect(await inspectSource(win)).toEqual({ file: null, line: null, component: 'Pricing' })
    expect(fetched).toEqual([])
  })
})
