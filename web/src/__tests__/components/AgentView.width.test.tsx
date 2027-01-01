import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test"
import { act, cleanup, render } from "@testing-library/react"
import { AgentView } from "@/components/AgentView"
import { _resetScrollMemoryForTests } from "@/hooks/transcript-scroll/saved-scroll-position"
import { useAgentStore } from "@/stores/useAgentStore"
import { useDisplayPrefsStore } from "@/stores/useDisplayPrefsStore"
import type { ContentBlock } from "@/api/types"

mock.module("lucide-react", () => new Proxy({}, { get: () => () => null }))

beforeEach(() => useAgentStore.setState({ sessionId: "s" }))
afterEach(() => {
  cleanup()
  useAgentStore.setState({ sessionId: null })
  _resetScrollMemoryForTests()
  useDisplayPrefsStore.setState({ chatWidth: "standard" })
})

const blocks: ContentBlock[] = [
  { id: "u1", type: "user", content: "hello" },
  { id: "t1", type: "text", content: "a long answer" },
]
const nextFrame = () => act(async () => { await new Promise((r) => requestAnimationFrame(() => r(undefined))) })

describe("AgentView — chat width", () => {
  it("keeps the reading measure at Standard and drops it at Full", () => {
    const { container } = render(<AgentView blocks={blocks} currentBlocks={[]} isWorking={false} />)
    const column = container.querySelector(".oa-chat-scroll")!.firstElementChild!
    expect(column.className.split(" ")).toContain("max-w-reading")

    act(() => useDisplayPrefsStore.getState().setChatWidth("full"))
    expect(column.className).not.toContain("max-w-reading")
  })

  it("keeps the answer being read in place when the width changes", async () => {
    const { container } = render(<AgentView blocks={blocks} currentBlocks={[]} isWorking={false} />)
    const el = container.querySelector<HTMLElement>(".oa-chat-scroll")!
    // The prompt is 100px; the answer 2,000px at Standard, half that at Full.
    const answerHeight = () => (useDisplayPrefsStore.getState().chatWidth === "full" ? 1000 : 2000)
    let scrollTop = 0
    Object.defineProperties(el, {
      clientHeight: { configurable: true, get: () => 600 },
      scrollHeight: { configurable: true, get: () => 100 + answerHeight() + 3000 },
      scrollTop: { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = v } },
    })
    const place = (node: Element, top: () => number, height: () => number) => {
      node.getBoundingClientRect = () => ({ top: top(), bottom: top() + height(), height: height(), left: 0, right: 600, width: 600, x: 0, y: top(), toJSON: () => ({}) })
    }
    place(el, () => 0, () => 600)
    place(container.querySelector('[data-block-id="u1"]')!, () => -scrollTop, () => 100)
    place(container.querySelector('[data-block-id="t1"]')!, () => 100 - scrollTop, answerHeight)

    // Half way through the answer.
    act(() => {
      el.dispatchEvent(new WheelEvent("wheel", { deltaY: -10 }))
      scrollTop = 1100
      el.dispatchEvent(new Event("scroll"))
    })
    await nextFrame()

    act(() => useDisplayPrefsStore.getState().setChatWidth("full"))
    // Still half way through it.
    expect(scrollTop).toBe(600)
  })
})
