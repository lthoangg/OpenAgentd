/**
 * AgentView — scroll-to-top pagination tests
 *
 * Covers the two bugs fixed in AgentView:
 *  1. Stale closure: after loadOlderMessages resolves, a subsequent scroll-to-top
 *     must still call loadOlderMessages (not get stuck on showEarlierTurns).
 *  2. Restore unpin: the scroll-position restore must keep pinnedRef=false so
 *     the dimensionsChanged guard does not snap the user back to the bottom.
 *
 * NOTE: mock.module must appear before any store import (Bun module registry).
 */

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import { act, cleanup, render, waitFor } from "@testing-library/react"
import type { ContentBlock } from "@/api/types"

// ── Store mock ────────────────────────────────────────────────────────────────

const mockLoadOlderMessages = mock(() => Promise.resolve())

const storeState = {
  sessionId: "sess-1",
  historyPaging: { kind: "idle", cursor: null, epoch: 0 } as HistoryPaging,
  historyLoad: { kind: "loaded" as const },
  _pendingMessages: [] as unknown[],
  loadOlderMessages: mockLoadOlderMessages,
  // A prompt-less page seeks its prompt on mount; not what these tests cover.
  loadOlderUntilPrompt: mock(() => Promise.resolve(false)),
  questionCard: questionCardOf(null),
  sessionRun: runOf(false),
  revertState: REVERT_LIVE,
  resolvedQuestions: {},
}

mock.module("@/stores/useAgentStore", () => ({
  useAgentStore: Object.assign(
    (selector: (s: typeof storeState) => unknown) => selector(storeState),
    { getState: () => storeState },
  ),
}))

mock.module("lucide-react", () => new Proxy({}, { get: () => () => null }))

// ── Component import (after mocks) ───────────────────────────────────────────

import { AgentView } from "@/components/AgentView"
import { questionCardOf } from '@/stores/useAgentStore/question-state'
import { runOf } from '@/stores/useAgentStore/run-state'
import { REVERT_LIVE } from "@/stores/useAgentStore/revert-state"
import type { HistoryPaging } from "@/stores/useAgentStore/history-paging-state"

// ── Helpers ───────────────────────────────────────────────────────────────────

function block(id: string, type: ContentBlock["type"] = "text"): ContentBlock {
  return { id, type, content: `content-${id}` }
}

/** Build N interleaved user+text turns so partitionTurns produces 2N TurnItems. */
function makeTurns(n: number, prefix = ""): ContentBlock[] {
  const out: ContentBlock[] = []
  for (let i = 0; i < n; i++) {
    out.push(block(`${prefix}u${i}`, "user"), block(`${prefix}t${i}`, "text"))
  }
  return out
}

function getScrollEl(container: HTMLElement) {
  return container.querySelector(".overflow-y-auto") as HTMLDivElement
}

function setScrollProps(
  el: HTMLDivElement,
  { scrollTop = 0, scrollHeight = 1000, clientHeight = 500 } = {},
) {
  Object.defineProperty(el, "scrollTop", { value: scrollTop, configurable: true, writable: true })
  Object.defineProperty(el, "scrollHeight", { value: scrollHeight, configurable: true, writable: true })
  Object.defineProperty(el, "clientHeight", { value: clientHeight, configurable: true, writable: true })
}

async function scrollTo(el: HTMLDivElement, scrollTop: number) {
  await act(async () => {
    Object.defineProperty(el, "scrollTop", { value: scrollTop, configurable: true, writable: true })
    el.dispatchEvent(new Event("scroll", { bubbles: true }))
    await new Promise((r) => requestAnimationFrame(r))
  })
}

// ── Tests ─────────────────────────────────────────────────────────────────────

afterEach(() => {
  cleanup()
  mockLoadOlderMessages.mockClear()
  storeState.historyPaging = { kind: "idle", cursor: null, epoch: 0 }
  document.documentElement.removeAttribute("data-keyboard-open")
})

describe("AgentView — scroll-to-top pagination", () => {
  it("does not call loadOlderMessages when nothing older is left", async () => {
    storeState.historyPaging = { kind: "idle", cursor: null, epoch: 0 }
    const { container } = render(
      <AgentView blocks={[block("b1")]} currentBlocks={[]} isWorking={false} />,
    )
    const el = getScrollEl(container)
    setScrollProps(el, { scrollTop: 0, scrollHeight: 1000, clientHeight: 500 })
    await scrollTo(el, 0)
    expect(mockLoadOlderMessages).not.toHaveBeenCalled()
  })

  it("calls loadOlderMessages when scrollTop is within threshold and older history is left", async () => {
    storeState.historyPaging = { kind: "idle", cursor: "cursor-1", epoch: 0 }
    const { container } = render(
      <AgentView blocks={[block("b1")]} currentBlocks={[]} isWorking={false} />,
    )
    const el = getScrollEl(container)
    setScrollProps(el, { scrollTop: 0, scrollHeight: 1000, clientHeight: 500 })
    await scrollTo(el, 0)
    expect(mockLoadOlderMessages).toHaveBeenCalledTimes(1)
  })

  it("loads older messages at the top while the mobile keyboard is open", async () => {
    storeState.historyPaging = { kind: "idle", cursor: "cursor-1", epoch: 0 }
    document.documentElement.setAttribute("data-keyboard-open", "")
    const { container } = render(
      <AgentView blocks={[block("b1")]} currentBlocks={[]} isWorking={false} />,
    )
    const el = getScrollEl(container)
    setScrollProps(el, { scrollTop: 500, scrollHeight: 1000, clientHeight: 400 })
    await scrollTo(el, 0)
    expect(mockLoadOlderMessages).toHaveBeenCalledTimes(1)
  })

  it("does not call loadOlderMessages when scrollTop is beyond the threshold", async () => {
    storeState.historyPaging = { kind: "idle", cursor: "cursor-1", epoch: 0 }
    const { container } = render(
      <AgentView blocks={[block("b1")]} currentBlocks={[]} isWorking={false} />,
    )
    const el = getScrollEl(container)
    setScrollProps(el, { scrollTop: 400, scrollHeight: 1000, clientHeight: 500 })
    await scrollTo(el, 400)
    expect(mockLoadOlderMessages).not.toHaveBeenCalled()
  })

  it("offers no button for turns past the render window", async () => {
    // 90 turns = 180 blocks (user+text pairs) → hiddenTurnCount > 0 with INITIAL=80
    const manyBlocks = makeTurns(90)
    const { container } = render(
      <AgentView blocks={manyBlocks} currentBlocks={[]} isWorking={false} />,
    )
    expect(container.querySelector('[data-block-id="u0"]')).toBeNull()
    expect(container.querySelector("button[aria-label*='earlier']")).toBeNull()
  })

  it("calls showEarlierTurns (not loadOlderMessages) when hiddenTurnCount > 0", async () => {
    storeState.historyPaging = { kind: "idle", cursor: "cursor-1", epoch: 0 }
    const manyBlocks = makeTurns(90)
    const { container } = render(
      <AgentView blocks={manyBlocks} currentBlocks={[]} isWorking={false} />,
    )
    const el = getScrollEl(container)
    setScrollProps(el, { scrollTop: 0, scrollHeight: 5000, clientHeight: 500 })
    await scrollTo(el, 0)
    // loadOlderMessages must NOT fire — local hidden turns should be shown first
    expect(mockLoadOlderMessages).not.toHaveBeenCalled()
    // 180 items, 80 rendered: one reveal brings 80 more, down to item 20 (u10).
    expect(container.querySelector('[data-block-id="u10"]')).not.toBeNull()
    expect(container.querySelector('[data-block-id="u9"]')).toBeNull()
  })

  it("calls loadOlderMessages after all local hidden turns are revealed (stale-closure regression)", async () => {
    storeState.historyPaging = { kind: "idle", cursor: "cursor-1", epoch: 0 }

    // makeTurns(n) produces 2n TurnItems (one user + one assistant per iteration).
    // INITIAL_RENDERED_TURNS=80 so we need ≤40 turns to keep hiddenTurnCount=0 initially.
    const blocks = makeTurns(30) // 60 TurnItems — all within the 80-item window
    const { container, rerender } = render(
      <AgentView blocks={blocks} currentBlocks={[]} isWorking={false} />,
    )
    const el = getScrollEl(container)
    setScrollProps(el, { scrollTop: 0, scrollHeight: 5000, clientHeight: 500 })

    // First scroll: hiddenTurnCount=0 → loadOlderMessages fires
    await scrollTo(el, 0)
    expect(mockLoadOlderMessages).toHaveBeenCalledTimes(1)
    mockLoadOlderMessages.mockClear()

    // Simulate server returning 50 older turns (prepended): TurnItems grows to 160 → hiddenTurnCount=80
    const olderBlocks = makeTurns(50, "old-")
    await act(async () => {
      rerender(<AgentView blocks={[...olderBlocks, ...blocks]} currentBlocks={[]} isWorking={false} />)
    })

    // Scroll to top: hiddenTurnCount=80 → showEarlierTurns fires (NOT loadOlderMessages)
    setScrollProps(el, { scrollTop: 0, scrollHeight: 6000, clientHeight: 500 })
    await scrollTo(el, 0)
    expect(mockLoadOlderMessages).not.toHaveBeenCalled()

    // renderedTurnCount expanded to 160; hiddenTurnCount back to 0.
    // Scroll to top again → loadOlderMessages must fire (stale-closure regression test).
    await scrollTo(el, 0)
    expect(mockLoadOlderMessages).toHaveBeenCalledTimes(1)
  })

  // A running session adds turns at the end; counted from the end, each one
  // hid the top turn and moved everything above the reader (on-device).
  it("keeps the same turns hidden while new ones arrive at the end", async () => {
    const blocks = makeTurns(45) // 90 items, 80 rendered: u0–u4 and t0–t4 hidden
    const { container, rerender } = render(<AgentView blocks={blocks} currentBlocks={[]} isWorking={false} />)
    expect(container.querySelector('[data-block-id="u5"]')).not.toBeNull()

    await act(async () => {
      rerender(<AgentView blocks={[...blocks, ...makeTurns(2, "new-")]} currentBlocks={[]} isWorking={false} />)
    })

    expect(container.querySelector('[data-block-id="u5"]')).not.toBeNull()
    expect(container.querySelector('[data-block-id="u4"]')).toBeNull()
    expect(container.querySelector('[data-block-id="new-t1"]')).not.toBeNull()
  })

  it("does not snap back to bottom after scroll-position restore (unpin regression)", async () => {
    storeState.historyPaging = { kind: "idle", cursor: "cursor-1", epoch: 0 }

    // Resolve immediately so we can observe the post-restore state synchronously
    mockLoadOlderMessages.mockImplementation(() => Promise.resolve())

    const { container } = render(
      <AgentView blocks={[block("b1")]} currentBlocks={[]} isWorking={false} />,
    )
    const el = getScrollEl(container)

    // Simulate starting at the bottom first so that scrolling to 0 is detected as scroll-up
    setScrollProps(el, { scrollTop: 1500, scrollHeight: 2000, clientHeight: 500 })
    // The reader detaches from the bottom with the wheel, away from the top
    // (a wheel up at the top asks for earlier turns by itself).
    await act(async () => {
      el.dispatchEvent(new WheelEvent("wheel", { deltaY: -10, bubbles: true }))
    })
    await scrollTo(el, 1500)

    setScrollProps(el, { scrollTop: 0, scrollHeight: 2000, clientHeight: 500 })
    await scrollTo(el, 0)
    expect(mockLoadOlderMessages).toHaveBeenCalledTimes(1)

    // Simulate older messages being prepended: scrollHeight grows
    await act(async () => {
      Object.defineProperty(el, "scrollHeight", { value: 4000, configurable: true, writable: true })
      // Trigger the restore (blocks.length change) by dispatching a scroll at restored position
      Object.defineProperty(el, "scrollTop", { value: 2000, configurable: true, writable: true })
      el.dispatchEvent(new Event("scroll", { bubbles: true }))
      await new Promise((r) => requestAnimationFrame(r))
    })

    // The scroll-to-bottom button should be visible — user is mid-page, NOT snapped to bottom
    const btn = container.querySelector('button[aria-label^="Jump to latest"]')
    expect(btn).not.toBeNull()
  })
})

describe("AgentView — the row for earlier messages loading", () => {
  it("says earlier messages are loading while an older page is on its way, above the first turn", () => {
    storeState.historyPaging = { kind: "loading", cursor: "cursor-1", epoch: 0 }
    const { container } = render(
      <AgentView blocks={[block("b1", "user"), block("b2")]} currentBlocks={[]} isWorking={false} />,
    )

    const row = container.querySelector("[data-loading-earlier]") as HTMLElement
    expect(row.getAttribute("role")).toBe("status")
    expect(row.textContent).toBe("Loading earlier messages…")
    const first = container.querySelector("[data-block-id]") as HTMLElement
    expect(row.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  // Its coming and going must not move the turns: a pill in a box of no
  // height, pinned to the top, outside the spaced list of turns.
  it("takes no room in the list, so the turns never shift for it", () => {
    storeState.historyPaging = { kind: "loading", cursor: "cursor-1", epoch: 0 }
    const { container } = render(
      <AgentView blocks={[block("b1", "user"), block("b2")]} currentBlocks={[]} isWorking={false} />,
    )
    const slot = container.querySelector("[data-loading-earlier-slot]") as HTMLElement
    expect(slot.className.split(/\s+/)).toEqual(expect.arrayContaining(["sticky", "top-0", "h-0"]))
    const first = container.querySelector("[data-block-id]") as HTMLElement
    expect(slot.contains(first)).toBe(false)
    expect(first.parentElement!.contains(slot)).toBe(false)
  })

  it("shows nothing when no older page is loading, even when more exist", () => {
    storeState.historyPaging = { kind: "idle", cursor: "cursor-1", epoch: 0 }
    const { container } = render(
      <AgentView blocks={[block("b1", "user"), block("b2")]} currentBlocks={[]} isWorking={false} />,
    )

    expect(container.querySelector("[data-loading-earlier]")).toBeNull()
  })
})

/**
 * Earlier turns landing above the view. Every block is 100px tall and they
 * stack in DOM order, so turns landing above push the ones below down.
 */
describe("AgentView — earlier turns landing above the view", () => {
  const originalRect = HTMLElement.prototype.getBoundingClientRect

  function rect(top: number, height: number): DOMRect {
    return { top, bottom: top + height, left: 0, right: 800, width: 800, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect
  }

  beforeEach(() => {
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const scroller = this.closest<HTMLElement>(".oa-chat-scroll")
      if (this === scroller) return rect(0, 500)
      if (!scroller || this.dataset.blockId === undefined) return rect(0, 0)
      const runway = parseFloat(scroller.querySelector<HTMLElement>("[data-history-runway]")?.style.height ?? "") || 0
      const index = [...scroller.querySelectorAll("[data-block-id]")].indexOf(this)
      return rect(runway + index * 100 - scroller.scrollTop, 100)
    }
  })

  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = originalRect
    mockLoadOlderMessages.mockImplementation(() => Promise.resolve())
  })

  /** The reader scrolled up by hand to ``scrollTop``. */
  async function readAt(el: HTMLDivElement, scrollTop: number) {
    setScrollProps(el, { scrollTop: 1500, scrollHeight: 5000, clientHeight: 500 })
    await act(async () => {
      el.dispatchEvent(new WheelEvent("wheel", { deltaY: -10, bubbles: true }))
    })
    await scrollTo(el, scrollTop)
  }

  it("keeps the view where the reader was when a page loads at the top", async () => {
    storeState.historyPaging = { kind: "idle", cursor: "cursor-1", epoch: 0 }
    const blocks = makeTurns(3)
    const { container, rerender } = render(<AgentView blocks={blocks} currentBlocks={[]} isWorking={false} />)
    const el = getScrollEl(container)
    // Two older turns are four blocks: 400px above what the reader sees.
    mockLoadOlderMessages.mockImplementation(async () => {
      rerender(<AgentView blocks={[...makeTurns(2, "old-"), ...blocks]} currentBlocks={[]} isWorking={false} />)
    })

    await readAt(el, 150)

    expect(mockLoadOlderMessages).toHaveBeenCalledTimes(1)
    expect(el.scrollTop).toBe(550)
  })

  // The hold compensates for the page itself; native anchoring (on while
  // reading) would shift the view a second time, so it pauses for the hold.
  it("pauses native anchoring while a page loads above the reader", async () => {
    storeState.historyPaging = { kind: "idle", cursor: "cursor-1", epoch: 0 }
    const blocks = makeTurns(3)
    const { container, rerender } = render(<AgentView blocks={blocks} currentBlocks={[]} isWorking={false} />)
    const el = getScrollEl(container)
    let holdDuringLoad: string | undefined
    mockLoadOlderMessages.mockImplementation(async () => {
      holdDuringLoad = el.dataset.viewHold
      rerender(<AgentView blocks={[...makeTurns(2, "old-"), ...blocks]} currentBlocks={[]} isWorking={false} />)
    })

    await readAt(el, 150)
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })

    expect(holdDuringLoad).toBe("")
    expect(el.dataset.viewHold).toBeUndefined()
  })

  it("keeps the view where the reader was when earlier turns are revealed", async () => {
    // 45 turns are 90 items; the 80 rendered leave 10 items (10 blocks) hidden.
    const { container } = render(<AgentView blocks={makeTurns(45)} currentBlocks={[]} isWorking={false} />)
    const el = getScrollEl(container)
    await readAt(el, 400)

    // Near the top, which reveals them. One synchronous act, as a browser
    // commits the reveal before the hold's release frame.
    act(() => {
      Object.defineProperty(el, "scrollTop", { value: 250, configurable: true, writable: true })
      el.dispatchEvent(new Event("scroll", { bubbles: true }))
    })

    expect(el.scrollTop).toBe(1250)
  })

  it("keeps rendered replies mounted when earlier turns load above them", async () => {
    const blocks = makeTurns(3)
    const { container, rerender } = render(<AgentView blocks={blocks} currentBlocks={[]} isWorking={false} />)
    const reply = container.querySelector('[data-block-id="t1"]')
    expect(reply).not.toBeNull()

    await act(async () => {
      rerender(<AgentView blocks={[...makeTurns(2, "old-"), ...blocks]} currentBlocks={[]} isWorking={false} />)
    })

    expect(container.querySelector('[data-block-id="t1"]')).toBe(reply)
  })

  // Touch: earlier turns land in a runway of empty room above the first
  // turn, so the turns in view never move and a fling is never stopped by a
  // scrollTop write. The runway is sized only while the scroll rests.
  describe("on touch, with the runway", () => {
    const originalMatchMedia = window.matchMedia
    beforeEach(() => {
      window.matchMedia = ((query: string) => ({ matches: query.includes("coarse"), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
      storeState.historyPaging = { kind: "idle", cursor: "cursor-1", epoch: 0 }
    })
    afterEach(() => {
      window.matchMedia = originalMatchMedia
    })

    const runwayOf = (container: HTMLElement) => (container.querySelector("[data-history-runway]") as HTMLElement).style.height
    const firstTop = (container: HTMLElement, id: string) => (container.querySelector(`[data-block-id="${id}"]`) as HTMLElement).getBoundingClientRect().top
    /** Long enough for the scroll to count as at rest, and for its frames to run. */
    const rest = () => act(async () => { await new Promise((r) => setTimeout(r, 400)) })

    it("draws only the newest turns first: a phone mounting a whole page stalled its first frame", async () => {
      const { container } = render(<AgentView blocks={makeTurns(45)} currentBlocks={[]} isWorking={false} />)
      // The reader is at the end of a transcript taller than the view.
      setScrollProps(getScrollEl(container), { scrollTop: 4500, scrollHeight: 5000, clientHeight: 500 })
      await rest()
      // 90 turn items, the newest 16 drawn: u37 to u44.
      expect(container.querySelectorAll("[data-block-id]").length).toBe(16)
      expect(container.querySelector('[data-block-id="u37"]')).not.toBeNull()
      expect(container.querySelector('[data-block-id="u36"]')).toBeNull()
    })

    it("brings in earlier turns when the newest ones leave nothing to scroll up to", async () => {
      storeState.historyPaging = { kind: "idle", cursor: null, epoch: 0 }
      const { container } = render(<AgentView blocks={makeTurns(45)} currentBlocks={[]} isWorking={false} />)
      // Short turns: everything drawn fits, so the reader cannot scroll.
      const el = getScrollEl(container)
      setScrollProps(el, { scrollTop: 0, scrollHeight: 500, clientHeight: 500 })
      // The view is held where it was, so the turns that came in sit above it.
      await waitFor(() => expect(container.querySelector('[data-block-id="u36"]')).not.toBeNull())
      expect(el.scrollTop).toBeGreaterThan(0)
    })

    it("at rest, keeps a runway above the turns without moving them", async () => {
      const { container } = render(<AgentView blocks={makeTurns(45)} currentBlocks={[]} isWorking={false} />)
      const el = getScrollEl(container)
      await readAt(el, 3000)
      const before = firstTop(container, "u40")

      await rest()

      expect(runwayOf(container)).toBe("1500px")
      expect(el.scrollTop).toBe(4500)
      expect(firstTop(container, "u40")).toBe(before)
    })

    it("mid-fling, earlier turns fill the runway and scrollTop is never written", async () => {
      const { container } = render(<AgentView blocks={makeTurns(45)} currentBlocks={[]} isWorking={false} />)
      const el = getScrollEl(container)
      await readAt(el, 3000)
      await rest()

      // The first turn comes within two screens: four turns come in. The
      // clock stands still, so the fling is still moving when we look, however
      // slow the machine: past the rest delay, the rest's top-up writes scrollTop.
      const clock = spyOn(performance, "now").mockReturnValue(performance.now())
      try {
        await scrollTo(el, 2400)
      } finally {
        clock.mockRestore()
      }

      expect(container.querySelectorAll("[data-block-id]").length).toBe(16 + 4)
      expect(el.scrollTop).toBe(2400)
      expect(runwayOf(container)).toBe("1100px")
    })

    it("mid-fling with no runway yet, waits for the scroll to rest", async () => {
      const { container } = render(<AgentView blocks={makeTurns(45)} currentBlocks={[]} isWorking={false} />)
      const el = getScrollEl(container)

      await readAt(el, 600)

      expect(container.querySelectorAll("[data-block-id]").length).toBe(16)
      expect(el.scrollTop).toBe(600)
    })

    it("with nothing more to come, the runway folds away at rest", async () => {
      // Every turn drawn (16 items, one touch window): only the server's pages are left.
      const { container } = render(<AgentView blocks={makeTurns(8)} currentBlocks={[]} isWorking={false} />)
      const el = getScrollEl(container)
      await readAt(el, 3000)
      await rest()
      expect(runwayOf(container)).toBe("1500px")

      storeState.historyPaging = { kind: "idle", cursor: null, epoch: 0 }
      await scrollTo(el, 4400)
      const before = firstTop(container, "u0")
      await rest()

      expect(runwayOf(container)).toBe("0px")
      expect(el.scrollTop).toBe(2900)
      expect(firstTop(container, "u0")).toBe(before)
    })

    it("a page loaded at rest near the top comes in without moving the view", async () => {
      const blocks = makeTurns(3)
      const { container, rerender } = render(<AgentView blocks={blocks} currentBlocks={[]} isWorking={false} />)
      const el = getScrollEl(container)
      mockLoadOlderMessages.mockImplementation(async () => {
        rerender(<AgentView blocks={[...makeTurns(20, "old-"), ...blocks]} currentBlocks={[]} isWorking={false} />)
      })
      await readAt(el, 800)
      const before = firstTop(container, "u0")

      // Outside act: the page commits on its own, as in a browser, rather
      // than when an act scope ends.
      await new Promise((r) => setTimeout(r, 500))

      expect(mockLoadOlderMessages).toHaveBeenCalledTimes(1)
      expect(container.querySelectorAll("[data-block-id]").length).toBe(6 + 16)
      expect(firstTop(container, "u0")).toBe(before)
      expect(runwayOf(container)).toBe("1500px")
    })
  })
})
