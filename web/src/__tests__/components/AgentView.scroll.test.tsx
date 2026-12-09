import { describe, it, expect, afterEach, beforeEach, mock } from "bun:test"
import { useFakeTimers } from '../fake-timers'
import { act, render, cleanup } from "@testing-library/react"
import { AgentView } from "@/components/AgentView"
import { useAgentStore } from "@/stores/useAgentStore"
import type { ContentBlock } from "@/api/types"

afterEach(() => {
  cleanup()
  act(() => {
    useAgentStore.setState({ sessionId: null })
  })
})

beforeEach(() => {
  document.documentElement.removeAttribute("data-keyboard-open")
})

mock.module("lucide-react", () => new Proxy({}, { get: () => () => null }))

// ── helpers ───────────────────────────────────────────────────────────────

function makeTextBlock(id: string, content: string): ContentBlock {
  return { id, type: "text", content }
}
function makeUserBlock(id: string, content: string): ContentBlock {
  return { id, type: "user", content }
}
function makeThinkingBlock(id: string, content: string): ContentBlock {
  return { id, type: "thinking", content }
}

function renderStream(props: Partial<React.ComponentProps<typeof AgentView>> = {}) {
  return render(
    <AgentView
      blocks={props.blocks ?? []}
      currentBlocks={props.currentBlocks ?? []}
      isWorking={props.isWorking ?? false}
    />,
  )
}

async function waitFrame() {
  await act(async () => {
    await new Promise((r) => requestAnimationFrame(() => r(undefined)))
  })
}

/** Set scroll position and fire a scroll event. dist = how far from bottom. */
async function fireScroll(el: HTMLDivElement, distFromBottom: number) {
  const scrollHeight = 1000
  const clientHeight = 500
  Object.defineProperty(el, "scrollHeight", { value: scrollHeight, configurable: true, writable: true })
  Object.defineProperty(el, "clientHeight", { value: clientHeight, configurable: true, writable: true })

  if (distFromBottom !== 0 && (!el.scrollTop || el.scrollTop === 0)) {
    // Simulate starting at the bottom first
    Object.defineProperty(el, "scrollTop", { value: scrollHeight - clientHeight, configurable: true, writable: true })
    await act(async () => { el.dispatchEvent(new Event("scroll", { bubbles: true })) })
    await waitFrame()
  }

  Object.defineProperty(el, "scrollTop",    { value: scrollHeight - clientHeight - distFromBottom, configurable: true, writable: true })
  await act(async () => { el.dispatchEvent(new Event("scroll", { bubbles: true })) })
  await waitFrame()
}

// ── scroll-button tests ───────────────────────────────────────────────────

describe("AgentView — scroll-to-bottom button", () => {
  it("hidden by default (attached)", () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
  })

  it("appears when user scrolls away from bottom", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    await fireScroll(el, 200) // 200px above bottom → detach
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()
  })


  it("clicking button sets attached=true and hides button", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    await fireScroll(el, 200)

    const btn = container.querySelector('button[aria-label^="Jump to latest"]') as HTMLButtonElement
    expect(btn).toBeTruthy()

    await act(async () => { btn.click() })
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
  })

  it("uses smooth scroll and ignores scroll events during programmatic scroll", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement

    const scrollToMock = mock(() => {})
    el.scrollTo = scrollToMock

    await fireScroll(el, 200)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()

    const btn = container.querySelector('button[aria-label^="Jump to latest"]') as HTMLButtonElement
    await act(async () => { btn.click() })

    expect(scrollToMock).toHaveBeenCalledWith({ top: el.scrollHeight - el.clientHeight, behavior: "smooth" })

    // During the smooth scroll, intermediate scroll events should not detach the view
    await fireScroll(el, 150)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
  })

  it("hides button when user scrolls back to the bottom", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement

    await fireScroll(el, 200) // detach
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()

    await fireScroll(el, 0) // back at bottom → re-attach
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
  })

  it("is the one jump chip, saying Jump to latest, and counting what arrives while the reader is away", async () => {
    const view = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    const el = view.container.querySelector(".overflow-y-auto") as HTMLDivElement
    await fireScroll(el, 200)

    // No 28px icon-only button beside it.
    expect(view.container.querySelectorAll('button[aria-label*="latest"], button[aria-label*="bottom"]')).toHaveLength(1)
    const chip = view.container.querySelector('button[aria-label^="Jump to latest"]') as HTMLButtonElement
    expect(chip.getAttribute("aria-label")).toBe("Jump to latest")
    expect(chip.textContent).toBe("Jump to latest")
    expect(chip.dataset.side).toBe("inside")

    view.rerender(
      <AgentView
        blocks={[makeTextBlock("b1", "Hi"), makeTextBlock("b2", "More"), makeTextBlock("b3", "Even more")]}
        currentBlocks={[]}
        isWorking={false}
      />,
    )
    await waitFrame()
    expect(view.container.querySelector('button[aria-label^="Jump to latest"]')?.getAttribute("aria-label")).toBe("Jump to latest, 2 new")
  })

  it("does not detach when keyboard is open (data-keyboard-open attribute)", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")], isWorking: true })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement

    // Simulate keyboard open
    document.documentElement.setAttribute("data-keyboard-open", "")
    await fireScroll(el, 200) // would normally detach, but keyboard is open
    document.documentElement.removeAttribute("data-keyboard-open")

    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
  })

  it("hides stale button when session resets to empty", async () => {
    const { container, rerender } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    await fireScroll(el, 200)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()

    await act(async () => {
      rerender(<AgentView blocks={[]} currentBlocks={[]} isWorking={false} />)
    })
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
  })

  it("re-attaches when new user message arrives (regardless of scroll position)", async () => {
    const { container, rerender } = renderStream({
      blocks: [makeTextBlock("b1", "Hello")],
      isWorking: false,
    })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    await fireScroll(el, 200) // detach
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()

    await act(async () => {
      rerender(
        <AgentView
          blocks={[makeTextBlock("b1", "Hello"), makeUserBlock("u1", "New message")]}
          currentBlocks={[]}
          isWorking={true}
        />,
      )
    })
    await waitFrame()

    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
  })

  it("re-attaches after Jump to latest: a delta lets the glide run, then it lands on the new end", async () => {
    const { container, rerender } = renderStream({
      blocks: [makeTextBlock("b1", "First")],
      isWorking: true,
    })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement

    // Detach
    await fireScroll(el, 200)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()

    // Click button — sets attached=true and glides to the end. The glide's
    // fallback timer is held, so a slow parallel run cannot end it early.
    // The browser's own glide is stubbed out: happy-dom lands a smooth
    // scrollTo on a later timer, which a slow run lets fall after the
    // scrollTop spy below and read as the hook's own write.
    el.scrollTo = (() => {}) as typeof el.scrollTo
    const timers = useFakeTimers()
    try {
      const btn = container.querySelector('button[aria-label^="Jump to latest"]') as HTMLButtonElement
      await act(async () => { btn.click() })
      expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()

      // New stream content while the glide runs: no instant write cuts it short.
      const writes: number[] = []
      Object.defineProperty(el, "scrollHeight", { get: () => 1000, configurable: true })
      Object.defineProperty(el, "clientHeight", { get: () => 400, configurable: true })
      Object.defineProperty(el, "scrollTop", {
        get() { return 200 },
        set(value: number) { writes.push(value) },
        configurable: true,
      })
      await act(async () => {
        rerender(
          <AgentView
            blocks={[makeTextBlock("b1", "First"), makeTextBlock("b2", "Streamed")]}
            currentBlocks={[]}
            isWorking={true}
          />,
        )
      })
      await waitFrame()
      expect(writes).toEqual([])

      // The glide ends: it settles on the end as it is now.
      await act(async () => { el.dispatchEvent(new Event("scrollend")) })
      expect(writes).toEqual([600])
    } finally {
      timers.restore()
    }
  })

  it("observes both the inner content and the outer scroll container with ResizeObserver", () => {
    const observeMock = mock(() => {})
    const originalResizeObserver = globalThis.ResizeObserver

    globalThis.ResizeObserver = class {
      observe = observeMock
      unobserve() {}
      disconnect() {}
    } as unknown as typeof globalThis.ResizeObserver

    try {
      const { container } = renderStream({ blocks: [] })
      const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
      const content = container.querySelector(".mx-auto") as HTMLDivElement

      expect(observeMock).toHaveBeenCalledWith(el)
      expect(observeMock).toHaveBeenCalledWith(content)
    } finally {
      globalThis.ResizeObserver = originalResizeObserver
    }
  })


  it("does not detach on trailing scroll events after programmatic smooth scroll ends (due to scroll-up prevention)", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement

    // 1. Detach by scrolling away from bottom
    await fireScroll(el, 200)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()

    // 2. Click scroll to bottom button to trigger smooth scroll
    const btn = container.querySelector('button[aria-label^="Jump to latest"]') as HTMLButtonElement
    await act(async () => { btn.click() })

    // Button should be hidden immediately
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()

    // Wait for the programmatic scroll timeout to finish (500ms)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600))
    })

    // 3. Fire scroll event moving down (from 300 to 400). Even if it is not at the bottom yet,
    // since it is moving down (not scrolling up), it should NOT detach.
    Object.defineProperty(el, "scrollTop", { value: 400, configurable: true, writable: true })
    await act(async () => { el.dispatchEvent(new Event("scroll", { bubbles: true })) })
    await waitFrame()

    // Still attached and no button
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()

    // 4. Now fire a scroll event that actually scrolls UP (from 400 to 390)
    // This should detach!
    Object.defineProperty(el, "scrollTop", { value: 390, configurable: true, writable: true })
    await act(async () => { el.dispatchEvent(new Event("scroll", { bubbles: true })) })
    await waitFrame()

    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()
  })
})

// ── attach-to-stream regressions (desktop + mobile) ───────────────────────

describe("attach-to-stream — session switch", () => {
  it("AgentView re-attaches and scrolls to the bottom when the session changes", async () => {
    act(() => {
      useAgentStore.setState({ sessionId: "session-a" })
    })
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hello")] })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement

    // Detach in session A (user scrolled up to read).
    await fireScroll(el, 200)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()

    // Switch to session B — the stale detach must not leak across sessions.
    await act(async () => {
      useAgentStore.setState({ sessionId: "session-b" })
    })
    await waitFrame()

    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
    expect(el.scrollTop).toBe(500) // scrollHeight 1000 - clientHeight 500
  })

})

describe("attach-to-stream — smooth scroll no-op fallback (WKWebView)", () => {
  it("falls back to an instant jump when smooth scrollTo silently does nothing", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement

    await fireScroll(el, 200) // detach at scrollTop=300
    const btn = container.querySelector('button[aria-label^="Jump to latest"]') as HTMLButtonElement
    expect(btn).toBeTruthy()

    // WKWebView can silently no-op scrollTo({behavior:'smooth'}) — the view
    // never moves and no scroll/scrollend events fire.
    el.scrollTo = mock(() => {}) as unknown as typeof el.scrollTo

    await act(async () => { btn.click() })
    expect(el.scrollTop).toBe(300) // smooth scroll did nothing

    // After the programmatic-scroll window closes, the click must still land
    // the user at the bottom.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600))
    })
    expect(el.scrollTop).toBe(500)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
  })
})

describe("session layout resize", () => {
  for (const [name, viewportWidth, renderChat] of [
    ["AgentView on desktop", 1440, () => renderStream({ blocks: [makeTextBlock("b1", "Hi")] })],
    ["AgentView on mobile", 390, () => renderStream({ blocks: [makeTextBlock("b1", "Hi")] })],
  ] as const) {
    it(`${name} stays attached when collapsing content lowers the scroll range`, async () => {
      const originalResizeObserver = globalThis.ResizeObserver
      const originalInnerWidth = window.innerWidth
      const resizeObservers: Array<{
        callback: ResizeObserverCallback
        targets: Element[]
      }> = []

      globalThis.ResizeObserver = class {
        private readonly entry: (typeof resizeObservers)[number]

        constructor(callback: ResizeObserverCallback) {
          this.entry = { callback, targets: [] }
          resizeObservers.push(this.entry)
        }
        observe(target: Element) {
          this.entry.targets.push(target)
        }
        unobserve() {}
        disconnect() {}
      } as unknown as typeof globalThis.ResizeObserver

      try {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: viewportWidth })
        const { container } = renderChat()
        const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
        const content = name.startsWith("AgentView")
          ? container.querySelector(".mx-auto") as HTMLDivElement
          : el.firstElementChild as HTMLDivElement
        let scrollHeight = 1200
        const clientHeight = 500
        let scrollTop = 0
        let requestedScrollTop = 0
        let contentHeight = 1200

        Object.defineProperties(el, {
          scrollHeight: { configurable: true, get: () => scrollHeight },
          clientHeight: { configurable: true, get: () => clientHeight },
          scrollTop: {
            configurable: true,
            get: () => scrollTop,
            set: (value: number) => {
              requestedScrollTop = value
              scrollTop = Math.min(value, Math.max(0, scrollHeight - clientHeight))
            },
          },
        })
        content.getBoundingClientRect = () => ({
          x: 0,
          y: 0,
          width: 800,
          height: contentHeight,
          top: 0,
          right: 800,
          bottom: contentHeight,
          left: 0,
          toJSON: () => ({}),
        })
        // Auto-follow's observer is the one on the bottom anchor; the
        // timeline scrubber keeps its own.
        const anchor = container.querySelector("[data-chat-scroll-anchor]")!
        const observer = resizeObservers.find((entry) => entry.targets.includes(anchor))
        expect(observer).toBeTruthy()

        await act(async () => {
          observer?.callback([{ target: content } as unknown as ResizeObserverEntry], {} as ResizeObserver)
          el.dispatchEvent(new Event("scroll"))
        })
        expect(scrollTop).toBe(700)
        expect(requestedScrollTop).toBe(700)

        scrollHeight = 900
        contentHeight = 900
        await act(async () => {
          observer?.callback([{ target: content } as unknown as ResizeObserverEntry], {} as ResizeObserver)
          el.dispatchEvent(new Event("scroll"))
        })

        expect(scrollTop).toBe(400)
        expect(requestedScrollTop).toBe(400)
        expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
      } finally {
        globalThis.ResizeObserver = originalResizeObserver
        Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth })
      }
    })
  }

  it("stays attached when content height collapses during stream growth (does not falsely detach)", async () => {
    const originalResizeObserver = globalThis.ResizeObserver
    const resizeObservers: Array<{
      callback: ResizeObserverCallback
      targets: Element[]
    }> = []

    globalThis.ResizeObserver = class {
      private readonly entry: (typeof resizeObservers)[number]
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: [] }
        resizeObservers.push(this.entry)
      }
      observe(target: Element) { this.entry.targets.push(target) }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof globalThis.ResizeObserver

    try {
      const { container } = renderStream({ blocks: [makeTextBlock("b1", "Initial content")], isWorking: true })
      const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
      const content = container.querySelector(".mx-auto") as HTMLDivElement
      let scrollHeight = 1200
      const clientHeight = 500
      let scrollTop = 700
      let contentHeight = 1200

      Object.defineProperties(el, {
        scrollHeight: { configurable: true, get: () => scrollHeight },
        clientHeight: { configurable: true, get: () => clientHeight },
        scrollTop: {
          configurable: true,
          get: () => scrollTop,
          set: (value: number) => { scrollTop = value },
        },
      })
      content.getBoundingClientRect = () => ({
        x: 0, y: 0, width: 800, height: contentHeight, top: 0, right: 800, bottom: contentHeight, left: 0, toJSON: () => ({}),
      })
      const anchor = container.querySelector("[data-chat-scroll-anchor]")!
      const observer = resizeObservers.find((entry) => entry.targets.includes(anchor))

      await act(async () => {
        observer?.callback([{ target: content } as unknown as ResizeObserverEntry], {} as ResizeObserver)
        el.dispatchEvent(new Event("scroll"))
      })
      expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()

      // Stream grows to 1600 (content and scrollHeight grow)
      scrollHeight = 1600
      contentHeight = 1600
      await act(async () => {
        observer?.callback([{ target: content } as unknown as ResizeObserverEntry], {} as ResizeObserver)
      })

      // Now earlier tool call content collapses: height drops to 1400, and layout shifts scrollTop down to 600
      scrollHeight = 1400
      contentHeight = 1400
      scrollTop = 600
      await act(async () => {
        el.dispatchEvent(new Event("scroll"))
      })

      expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
    } finally {
      globalThis.ResizeObserver = originalResizeObserver
    }
  })
})

// ── bounce dots ───────────────────────────────────────────────────────────

describe("AgentView — bounce dots indicator", () => {
  it("no dots when isWorking=false and no blocks", () => {
    const { container } = renderStream({ blocks: [], currentBlocks: [], isWorking: false })
    expect(container.querySelectorAll('[aria-label="Agent is preparing a response"] > span').length).toBe(0)
  })

  it("shows 3 dots when isWorking=true before the first block arrives", () => {
    const { container } = renderStream({ blocks: [], currentBlocks: [], isWorking: true })
    expect(container.querySelectorAll('[aria-label="Agent is preparing a response"] > span').length).toBe(3)
  })

  it("shows 3 dots when isWorking=true with only user currentBlocks", () => {
    const { container } = renderStream({
      blocks: [],
      currentBlocks: [makeUserBlock("u1", "Hello")],
      isWorking: true,
    })
    expect(container.querySelectorAll('[aria-label="Agent is preparing a response"] > span').length).toBe(3)
  })

  it("no dots when isWorking=true with a text block in currentBlocks", () => {
    const { container } = renderStream({
      blocks: [],
      currentBlocks: [makeTextBlock("b1", "Response")],
      isWorking: true,
    })
    expect(container.querySelectorAll('[aria-label="Agent is preparing a response"] > span').length).toBe(0)
  })

  it("no dots when isWorking=true with mixed blocks including text", () => {
    const { container } = renderStream({
      blocks: [],
      currentBlocks: [makeUserBlock("u1", "Hi"), makeTextBlock("b1", "Response")],
      isWorking: true,
    })
    expect(container.querySelectorAll('[aria-label="Agent is preparing a response"] > span').length).toBe(0)
  })

  it("no dots when isWorking=true with thinking block only", () => {
    const { container } = renderStream({
      blocks: [],
      currentBlocks: [makeThinkingBlock("t1", "Thinking...")],
      isWorking: true,
    })
    expect(container.querySelectorAll('[aria-label="Agent is preparing a response"] > span').length).toBe(0)
  })

  it("no dots when isWorking=true with user and thinking blocks", () => {
    const { container } = renderStream({
      blocks: [],
      currentBlocks: [makeUserBlock("u1", "Hi"), makeThinkingBlock("t1", "Thinking...")],
      isWorking: true,
    })
    expect(container.querySelectorAll('[aria-label="Agent is preparing a response"] > span').length).toBe(0)
  })

  // Regression: a provider (e.g. OpenAI /responses reasoning-part boundary,
  // or the very first reasoning delta) can emit a whitespace-only chunk
  // before any real content exists. `appendThinking` still creates a
  // `thinking` block from it, which flips `currentBlocks.every(b => b.type
  // === 'user')` to false — hiding the dots — even though `Thinking`
  // renders no visible sections for blank content. The user is left
  // staring at a blank chat area with no dots and no content.
  it("still shows dots when the only non-user block is a whitespace-only thinking chunk", () => {
    const { container } = renderStream({
      blocks: [],
      currentBlocks: [makeUserBlock("u1", "Hi"), makeThinkingBlock("t1", "\n\n")],
      isWorking: true,
    })
    expect(container.querySelectorAll('[aria-label="Agent is preparing a response"] > span').length).toBe(3)
  })

  it("still shows dots when the only non-user block is a whitespace-only text chunk", () => {
    const { container } = renderStream({
      blocks: [],
      currentBlocks: [makeUserBlock("u1", "Hi"), makeTextBlock("b1", "   ")],
      isWorking: true,
    })
    expect(container.querySelectorAll('[aria-label="Agent is preparing a response"] > span').length).toBe(3)
  })
})

// ── user scroll intent (wheel / touch) during stream growth ───────────────
//
// Regression: during heavy stream growth (e.g. a shell tool result flushing a
// large output block) the auto-follow ResizeObserver rewrites scrollTop back
// to the bottom BEFORE the scroll listener runs. The listener reads
// el.scrollTop live at dispatch time, so it never observes the user's upward
// movement and never detaches — the user cannot scroll up until the stream
// pauses. The wheel/touch events are the only reliable signal of user intent.

async function fireWheel(el: HTMLDivElement, deltaY: number) {
  await act(async () => {
    const ev = new Event("wheel", { bubbles: true })
    Object.defineProperty(ev, "deltaY", { value: deltaY })
    el.dispatchEvent(ev)
  })
  await waitFrame()
}

async function fireTouch(el: HTMLDivElement, type: "touchstart" | "touchmove", clientY: number) {
  await act(async () => {
    const ev = new Event(type, { bubbles: true })
    Object.defineProperty(ev, "touches", { value: [{ clientY }] })
    el.dispatchEvent(ev)
  })
  await waitFrame()
}

describe("attach-to-stream — wheel/touch detach during stream growth", () => {
  it("AgentView detaches on wheel-up even when scroll events never observe an upward scrollTop", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")], isWorking: true })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    await fireScroll(el, 0) // establish scrollable metrics, at bottom, attached

    // The RO snaps scrollTop back to bottom before any scroll event is seen —
    // the wheel event is the only observable signal of the user's gesture.
    await fireWheel(el, -50)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()
  })

  it("does not re-attach at the bottom while the wheel gesture is still in flight", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")], isWorking: true })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    await fireScroll(el, 0)

    await fireWheel(el, -50)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()

    // A small trackpad delta leaves the view within SCROLL_THRESHOLD of the
    // bottom (or the RO already snapped it back): the resulting scroll event
    // must NOT re-attach while the user's upward gesture is recent.
    await fireScroll(el, 0)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()
  })

  it("re-attaches at the bottom once the gesture window has passed", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")], isWorking: true })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    await fireScroll(el, 0)

    await fireWheel(el, -50)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()

    await act(async () => { await new Promise((r) => setTimeout(r, 400)) })
    await fireScroll(el, 0) // user scrolled back to the bottom, gesture over
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
  })

  it("does not detach on wheel-down", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")], isWorking: true })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    await fireScroll(el, 0)

    await fireWheel(el, 50)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
  })

  it("does not detach on wheel-up when the pane cannot scroll", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")], isWorking: true })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    // default happy-dom metrics: scrollHeight = clientHeight = 0 → not scrollable

    await fireWheel(el, -50)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
  })

  it("detaches when a touch drag moves the finger downward (scrolling up)", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")], isWorking: true })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    await fireScroll(el, 0)

    await fireTouch(el, "touchstart", 200)
    await fireTouch(el, "touchmove", 260)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()
  })

  it("does not detach when a touch drag moves the finger upward (scrolling down)", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")], isWorking: true })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    await fireScroll(el, 0)

    await fireTouch(el, "touchstart", 260)
    await fireTouch(el, "touchmove", 200)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
  })

})

/**
 * Auto-follow can only be escaped by `wheel` and `touchmove` today: the
 * ResizeObserver rewrites `scrollTop` before the scroll listener runs, so
 * `onScroll` never observes the upward movement. Keyboard scrolling and
 * scrollbar drags produce neither event, so during a long streaming tool call
 * (a test run keeps output flowing for minutes) the view yanked the user back
 * to the bottom every time output arrived.
 */
describe("AgentView — escaping auto-follow without a wheel event", () => {
  function scrollable(container: HTMLElement) {
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    Object.defineProperty(el, "scrollHeight", { value: 1000, configurable: true, writable: true })
    Object.defineProperty(el, "clientHeight", { value: 500, configurable: true, writable: true })
    Object.defineProperty(el, "scrollTop", { value: 500, configurable: true, writable: true })
    return el
  }

  it("detaches when the user scrolls up with the keyboard", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    scrollable(container)

    // With nothing focused the browser targets <body> — that is the case in
    // which it actually scrolls the transcript.
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", bubbles: true }))
    })

    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()
  })

  it("ignores scroll keys typed into a text field", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    scrollable(container)
    const input = document.createElement("textarea")
    document.body.appendChild(input)

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }))
    })

    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
    input.remove()
  })

  it("ignores scroll keys aimed at a menu or dialog outside the transcript", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    scrollable(container)
    // A listbox/menu item elsewhere in the app navigating itself with arrows.
    const menuItem = document.createElement("div")
    menuItem.setAttribute("role", "option")
    document.body.appendChild(menuItem)

    await act(async () => {
      menuItem.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }))
    })

    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeNull()
    menuItem.remove()
  })

  it("does not snap to the bottom while the pointer is held down", async () => {
    const originalResizeObserver = globalThis.ResizeObserver
    const observers: Array<{ callback: ResizeObserverCallback; targets: Element[] }> = []
    globalThis.ResizeObserver = class {
      private readonly entry: (typeof observers)[number]
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: [] }
        observers.push(this.entry)
      }
      observe(target: Element) { this.entry.targets.push(target) }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof globalThis.ResizeObserver

    try {
      const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
      const el = scrollable(container)
      const content = el.querySelector(".space-y-3")?.parentElement as HTMLElement
      const anchor = container.querySelector("[data-chat-scroll-anchor]")!
      const observer = observers.find((o) => o.targets.includes(anchor))
      expect(observer).toBeTruthy()

      // User presses the mouse (scrollbar thumb / text selection) and drags up.
      await act(async () => {
        el.dispatchEvent(new Event("pointerdown", { bubbles: true }))
      })
      el.scrollTop = 120

      // Output arrives and the transcript grows mid-drag.
      await act(async () => {
        observer!.callback(
          [{ target: content }] as unknown as ResizeObserverEntry[],
          {} as ResizeObserver,
        )
      })

      expect(el.scrollTop).toBe(120)
    } finally {
      globalThis.ResizeObserver = originalResizeObserver
    }
  })
})

// ── streaming compositor blank ────────────────────────────────────────────
//
// During a live stream with no user input, ResizeObserver used to assign
// `scrollTop` on every markdown reflow. Chromium/WebKit then drop the
// scroller's compositor tiles — the transcript paints blank until the user
// scrolls. Native overflow-anchor on a stable bottom sentinel pins the view
// without those writes; JS scrollTop is reserved for viewport changes,
// content shrink, and explicit jumps.

describe("AgentView — streaming auto-follow without compositor churn", () => {
  it("opts the transcript scroller out of overflow-anchor and pins a bottom sentinel", () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    const anchor = el.querySelector("[data-chat-scroll-anchor]") as HTMLElement

    expect(el.className).toContain("oa-chat-scroll")
    expect(anchor).toBeTruthy()
    expect(anchor.getAttribute("aria-hidden")).toBe("true")
    expect(anchor.style.overflowAnchor).toBe("auto")
  })

  // ``overflow-y: auto`` alone makes ``overflow-x`` compute to ``auto``, so one
  // over-wide row let the whole transcript pan sideways on touch screens. Wide
  // content (code, tables, diagrams) scrolls inside its own box.
  it("scrolls the transcript vertically only", () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    const el = container.querySelector(".oa-chat-scroll") as HTMLDivElement

    expect(el.className).toContain("overflow-x-hidden")
  })

  it("disables the sentinel's overflow-anchor when the user detaches, and restores it on re-attach", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    const anchor = el.querySelector("[data-chat-scroll-anchor]") as HTMLElement

    await fireScroll(el, 200)
    expect(container.querySelector('button[aria-label^="Jump to latest"]')).toBeTruthy()
    expect(anchor.style.overflowAnchor).toBe("none")

    const btn = container.querySelector('button[aria-label^="Jump to latest"]') as HTMLButtonElement
    await act(async () => { btn.click() })
    expect(anchor.style.overflowAnchor).toBe("auto")
  })

  // Reading history, content that grows above the view (an image, KaTeX, a
  // late-highlighted block) must not push the text being read. The scroller
  // opts into native anchoring only then (index.css keys on data-follow);
  // while following, JS owns the position.
  it("marks the scroller as reading while detached so the browser anchors the view", async () => {
    const { container } = renderStream({ blocks: [makeTextBlock("b1", "Hi")] })
    const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
    expect(el.dataset.follow).toBe("live")

    await fireScroll(el, 200)
    expect(el.dataset.follow).toBe("reading")

    const btn = container.querySelector('button[aria-label^="Jump to latest"]') as HTMLButtonElement
    await act(async () => { btn.click() })
    expect(el.dataset.follow).toBe("live")
  })

  it("assigns scrollTop from ResizeObserver when stream content grows while attached", async () => {
    const originalResizeObserver = globalThis.ResizeObserver
    const observers: Array<{ callback: ResizeObserverCallback; targets: Element[] }> = []
    globalThis.ResizeObserver = class {
      private readonly entry: (typeof observers)[number]
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: [] }
        observers.push(this.entry)
      }
      observe(target: Element) { this.entry.targets.push(target) }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof globalThis.ResizeObserver

    try {
      const { container } = renderStream({
        blocks: [makeTextBlock("b1", "Hi")],
        currentBlocks: [makeTextBlock("b2", "Streaming…")],
        isWorking: true,
      })
      const el = container.querySelector(".overflow-y-auto") as HTMLDivElement
      const content = el.querySelector(".mx-auto") as HTMLDivElement
      const anchor = container.querySelector("[data-chat-scroll-anchor]")!
      const observer = observers.find((o) => o.targets.includes(anchor))
      expect(observer).toBeTruthy()

      let scrollHeight = 1200
      const clientHeight = 500
      let scrollTop = scrollHeight - clientHeight
      let contentHeight = 1000
      let assignments = 0
      Object.defineProperties(el, {
        scrollHeight: { configurable: true, get: () => scrollHeight },
        clientHeight: { configurable: true, get: () => clientHeight },
        scrollTop: {
          configurable: true,
          get: () => scrollTop,
          set: (value: number) => {
            assignments += 1
            scrollTop = value
          },
        },
      })
      content.getBoundingClientRect = () => ({
        x: 0, y: 0, width: 800, height: contentHeight, top: 0, right: 800, bottom: contentHeight, left: 0, toJSON: () => ({}),
      })

      await act(async () => {
        // First observation establishes the baseline height.
        observer!.callback(
          [{ target: content } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        )
        await new Promise((r) => requestAnimationFrame(() => r(undefined)))
        assignments = 0

        // Stream growth: content grows while the view stays pinned at bottom.
        contentHeight = 1500
        scrollHeight = 1700
        observer!.callback(
          [{ target: content } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        )
        await new Promise((r) => requestAnimationFrame(() => r(undefined)))
      })

      expect(assignments).toBe(1)
      expect(scrollTop).toBe(1200) // 1700 - 500
    } finally {
      globalThis.ResizeObserver = originalResizeObserver
    }
  })
})
