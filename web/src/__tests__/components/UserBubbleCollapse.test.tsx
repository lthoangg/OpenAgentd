import { beforeAll, describe, it, expect, beforeEach, afterEach, mock } from "bun:test"
import { prefetchSurfaces } from "@/lib/lazy-surface"
import "@testing-library/jest-dom"
import { render, screen, cleanup } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { AgentView } from "@/components/AgentView"
import { useAgentStore } from "@/stores/useAgentStore"
import type { ContentBlock } from "@/api/types"
import { composeWithDesignFeedback, type DesignFeedback } from "@/lib/design-feedback"
import { composeWithPlanComments, type PlanCommentsBlock } from "@/components/PlanReview/plan-comments-block"

// Seed sessionId so AgentView workspace links work
beforeEach(() => {
  useAgentStore.setState({ sessionId: "test-session-123" })
})

// The cards for Preview and plan comments load on first use; have them ready.
beforeAll(async () => {
  await prefetchSurfaces()
})

afterEach(cleanup)

/** One user message: the shape most tests here render. */
function userBlocks(content: string, rest: Partial<ContentBlock> = {}): ContentBlock[] {
  return [{ id: "1", type: "user", content, ...rest } as ContentBlock]
}

/** The bubble's expand/collapse buttons (the only ones with aria-expanded). */
function expandToggles() {
  return screen.queryAllByRole("button").filter((btn) => btn.getAttribute("aria-expanded") !== null)
}

function renderView(blocks: ContentBlock[]) {
  return render(<AgentView blocks={blocks} currentBlocks={[]} isWorking={false} />)
}

// ─────────────────────────────────────────────────────────────────────────────
// AgentView UserBubble Tests
// ─────────────────────────────────────────────────────────────────────────────

describe("AgentView — UserBubble collapse feature", () => {
  // ── Short message (≤8 lines) ────────────────────────────────────────────

  it("allows user bubbles to span full width on mobile and caps width from md up", () => {
    const blocks = userBlocks("Full-width mobile message")

    const { container } = renderView(blocks)

    const wrapper = container.querySelector("div[class*='max-w-full'][class*='md:max-w-[min(78%,38rem)]']")
    expect(wrapper).toBeTruthy()
  })

  it("allows long unbroken user text to wrap inside the bubble", () => {
    const blocks = userBlocks("https://example.com/" + "a".repeat(180))

    const { container } = renderView(blocks)

    // ``overflow-clip``, not ``hidden``: a clipping scroller would stop the collapse button pinning.
    const bubble = container.querySelector("div[class*='min-w-0'][class*='max-w-full'][class*='overflow-clip']")
    const text = container.querySelector("p[class*='overflow-wrap:anywhere']")
    expect(bubble).toBeTruthy()
    expect(text).toBeTruthy()
  })

  it("shows full content without collapse button for short message (≤8 lines)", () => {
    const shortContent = "line1\nline2\nline3\nline4\nline5"
    const blocks = userBlocks(shortContent, { timestamp: new Date() })

    renderView(blocks)

    // Full content visible
    expect(screen.getByText(/line1/)).toBeTruthy()
    expect(screen.getByText(/line5/)).toBeTruthy()

    // No expand/collapse button
    // Filter out scroll-to-bottom button (if any)
    const collapseButtons = expandToggles()
    expect(collapseButtons.length).toBe(0)
  })

  it("shows full content for exactly 8 lines without collapse button", () => {
    const tenLines = Array.from({ length: 8 }, (_, i) => `line${i + 1}`).join("\n")
    const blocks = userBlocks(tenLines, { timestamp: new Date() })

    renderView(blocks)

    // All 8 lines visible, unclipped
    expect(screen.getByText(/line8/)).toBeTruthy()
    expect(document.querySelector("p[data-collapsed]")).toBeNull()

    // No collapse button
    const collapseButtons = expandToggles()
    expect(collapseButtons.length).toBe(0)
  })

  // ── Long message (>8 lines) ─────────────────────────────────────────────

  it("folds a message longer than 8 lines to its first 6", () => {
    const elevenLines = Array.from({ length: 9 }, (_, i) => `line${i + 1}`).join("\n")
    const blocks = userBlocks(elevenLines, { timestamp: new Date() })

    renderView(blocks)

    // The text stays in the DOM (copy, find) and is clipped to 6 lines.
    const text = document.querySelector("p[data-collapsed]") as HTMLElement
    expect(text).toBeTruthy()
    expect(text.textContent).toContain("line9")
    expect(text.style.maxHeight).toBe(`${6 * 1.625}em`)

    // Collapse button exists
    const collapseButtons = expandToggles()
    expect(collapseButtons.length).toBe(1)
  })

  it("collapses long single-paragraph messages", async () => {
    const user = userEvent.setup()
    const longContent = `${"word ".repeat(160)}tail-marker`
    const blocks = userBlocks(longContent, { timestamp: new Date() })

    renderView(blocks)

    // Wrapped lines count, not newlines.
    expect(document.querySelector("p[data-collapsed]")).toBeTruthy()

    const collapseBtn = expandToggles()[0]
    expect(collapseBtn).toBeTruthy()

    await user.click(collapseBtn!)
    expect(document.querySelector("p[data-collapsed]")).toBeNull()
  })

  it("collapse button has aria-expanded=false initially", () => {
    const longContent = Array.from({ length: 15 }, (_, i) => `line${i + 1}`).join("\n")
    const blocks = userBlocks(longContent, { timestamp: new Date() })

    renderView(blocks)

    const collapseBtn = expandToggles()[0]
    expect(collapseBtn?.getAttribute("aria-expanded")).toBe("false")
  })

  it("collapse button has title='Expand' when collapsed", () => {
    const longContent = Array.from({ length: 15 }, (_, i) => `line${i + 1}`).join("\n")
    const blocks = userBlocks(longContent, { timestamp: new Date() })

    renderView(blocks)

    const collapseBtn = expandToggles()[0]
    expect(collapseBtn?.getAttribute("aria-label")).toBe("Expand")
  })

  // ── Expand behavior ──────────────────────────────────────────────────────

  it("expands to show all content when collapse button is clicked", async () => {
    const user = userEvent.setup()
    const longContent = Array.from({ length: 15 }, (_, i) => `line${i + 1}`).join("\n")
    const blocks = userBlocks(longContent, { timestamp: new Date() })

    renderView(blocks)

    // Initially clipped
    expect(document.querySelector("p[data-collapsed]")).toBeTruthy()

    // Click expand button
    const collapseBtn = expandToggles()[0]
    await user.click(collapseBtn!)

    // Now unclipped
    expect(document.querySelector("p[data-collapsed]")).toBeNull()
  })

  it("changes aria-expanded to true when expanded", async () => {
    const user = userEvent.setup()
    const longContent = Array.from({ length: 15 }, (_, i) => `line${i + 1}`).join("\n")
    const blocks = userBlocks(longContent, { timestamp: new Date() })

    renderView(blocks)

    const collapseBtn = expandToggles()[0]

    await user.click(collapseBtn!)

    expect(collapseBtn?.getAttribute("aria-expanded")).toBe("true")
  })

  it("changes button title to 'Collapse' when expanded", async () => {
    const user = userEvent.setup()
    const longContent = Array.from({ length: 15 }, (_, i) => `line${i + 1}`).join("\n")
    const blocks = userBlocks(longContent, { timestamp: new Date() })

    renderView(blocks)

    const collapseBtn = expandToggles()[0]

    await user.click(collapseBtn!)

    expect(collapseBtn?.getAttribute("aria-label")).toBe("Collapse")
  })

  // ── Collapse again ───────────────────────────────────────────────────────

  it("collapses again when button is clicked a second time", async () => {
    const user = userEvent.setup()
    const longContent = Array.from({ length: 15 }, (_, i) => `line${i + 1}`).join("\n")
    const blocks = userBlocks(longContent, { timestamp: new Date() })

    renderView(blocks)

    const collapseBtn = expandToggles()[0]

    // Expand
    await user.click(collapseBtn!)
    expect(document.querySelector("p[data-collapsed]")).toBeNull()

    // Collapse
    await user.click(collapseBtn!)
    expect(document.querySelector("p[data-collapsed]")).toBeTruthy()
  })

  it("returns to aria-expanded=false when collapsed again", async () => {
    const user = userEvent.setup()
    const longContent = Array.from({ length: 15 }, (_, i) => `line${i + 1}`).join("\n")
    const blocks = userBlocks(longContent, { timestamp: new Date() })

    renderView(blocks)

    const collapseBtn = expandToggles()[0]

    await user.click(collapseBtn!) // expand
    await user.click(collapseBtn!) // collapse

    expect(collapseBtn?.getAttribute("aria-expanded")).toBe("false")
  })

  // ── Copy button behavior ─────────────────────────────────────────────────

  it("shows copy button when timestamp is provided", () => {
    const content = "Test message"
    const timestamp = new Date()
    const blocks = userBlocks(content, { timestamp })

    renderView(blocks)

    // Copy button should be present (aria-label="Copy prompt")
    const copyBtn = screen.getByLabelText("Copy prompt")
    expect(copyBtn).toBeTruthy()
  })

  it("still offers copy when the prompt has no timestamp yet", () => {
    const content = "Test message"
    const blocks: ContentBlock[] = [
      {
        id: "1",
        type: "user",
        content,
        // No timestamp
      },
    ]

    renderView(blocks)

    // Copy does not depend on the metadata row's contents.
    expect(screen.getByLabelText("Copy prompt")).toBeTruthy()
  })

  it("copies message content to clipboard when copy button is clicked", async () => {
    const user = userEvent.setup()
    const content = "Test message to copy"
    const timestamp = new Date()
    const blocks = userBlocks(content, { timestamp })

    // Mock clipboard API using defineProperty
    const clipboardWriteText = mock(() => Promise.resolve())
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: clipboardWriteText },
      writable: true,
    })

    renderView(blocks)

    const copyBtn = screen.getByLabelText("Copy prompt")
    await user.click(copyBtn)

    expect(clipboardWriteText).toHaveBeenCalledWith(content)
  })

  // ── Timestamp visibility ─────────────────────────────────────────────────

  it("shows timestamp on mouse hover", async () => {
    const user = userEvent.setup()
    const content = "Test message"
    const timestamp = new Date("2026-04-29T12:00:00Z")
    const blocks = userBlocks(content, { timestamp })

    const { container } = renderView(blocks)

    // The hover region: the prompt and its row (one wrapper).
    const region = container.querySelector("[data-user-bubble] > div")
    expect(region).toBeTruthy()

    // The latest (here the only) prompt hides its row at rest too.
    const timeSpan = screen.getByText(/^Apr 29, .*12:00$/)
    expect(timeSpan.closest("div")?.className).toContain("opacity-0")

    // Hover over the prompt
    await user.hover(region!)

    // Timestamp should now have opacity-100
    expect(timeSpan.closest("div")?.className).toContain("opacity-100")
  })

  it("shows the model from user message metadata in the prompt's hover row", async () => {
    const user = userEvent.setup()
    const blocks = userBlocks("Test message", { timestamp: new Date("2026-04-29T12:00:00Z"), extra: { model: "openrouter:anthropic/claude-sonnet-4.5" } })

    const { container } = renderView(blocks)
    const modelLabel = container.querySelector("[data-model-name]") as HTMLElement
    expect(modelLabel.textContent).toBe("openrouter:anthropic/claude-sonnet-4.5")
    expect(modelLabel.closest("div")?.className).toContain("opacity-0")

    await user.hover(container.querySelector("[data-user-bubble] > div")!)

    expect(modelLabel.closest("div")?.className).toContain("opacity-100")
  })

  it("does not show a model label for legacy user messages without metadata", async () => {
    const user = userEvent.setup()
    const blocks = userBlocks("Legacy message", { timestamp: new Date("2026-04-29T12:00:00Z") })

    const { container } = renderView(blocks)
    await user.hover(container.querySelector("[data-user-bubble] > div")!)

    expect(screen.queryByText("gpt-4")).toBeNull()
    expect(screen.getByText(/^Apr 29, .*12:00$/)).toBeTruthy()
  })

  it("hides timestamp on mouse leave", async () => {
    const user = userEvent.setup()
    const content = "Test message"
    const timestamp = new Date("2026-04-29T12:00:00Z")
    const blocks = userBlocks(content, { timestamp })

    const { container } = renderView(blocks)

    const region = container.querySelector("[data-user-bubble] > div")
    const timeSpan = screen.getByText(/^Apr 29, .*12:00$/)

    // Hover in
    await user.hover(region!)
    expect(timeSpan.closest("div")?.className).toContain("opacity-100")

    // Hover out
    await user.unhover(region!)
    expect(timeSpan.closest("div")?.className).toContain("opacity-0")
  })

  it("keeps the row hidden at rest on desktop, even on the latest prompt, and shown on touch and keyboard focus", () => {
    const blocks: ContentBlock[] = [
      { id: "1", type: "user", content: "First", timestamp: new Date("2026-04-29T12:00:00Z") },
      { id: "2", type: "user", content: "Latest", timestamp: new Date("2026-04-29T12:30:00Z") },
    ]

    renderView(blocks)

    for (const time of [/12:00$/, /12:30$/]) {
      const row = screen.getByText(time).closest("div") as HTMLElement
      const classes = row.className.split(/\s+/)
      expect(classes).toContain("opacity-0")
      expect(classes).not.toContain("opacity-100")
      expect(row.className).toContain("focus-within:opacity-100")
      expect(row.className).toContain("pointer-coarse:opacity-100")
    }
  })

  // ── Gradient fade overlay ────────────────────────────────────────────────

  it("shows gradient fade overlay when message is collapsed", () => {
    const longContent = Array.from({ length: 15 }, (_, i) => `line${i + 1}`).join("\n")
    const blocks = userBlocks(longContent, { timestamp: new Date() })

    const { container } = renderView(blocks)

    // Find the gradient fade div (has pointer-events-none and inset-x-0 bottom-0)
    const gradientFade = container.querySelector("div[class*='pointer-events-none'][class*='inset-x-0'][class*='bottom-0']")
    expect(gradientFade).toBeTruthy()
  })

  it("hides gradient fade overlay when message is expanded", async () => {
    const user = userEvent.setup()
    const longContent = Array.from({ length: 15 }, (_, i) => `line${i + 1}`).join("\n")
    const blocks = userBlocks(longContent, { timestamp: new Date() })

    const { container } = renderView(blocks)

    // Initially, gradient fade exists
    let gradientFade = container.querySelector("div[class*='pointer-events-none'][class*='inset-x-0'][class*='bottom-0']")
    expect(gradientFade).toBeTruthy()

    // Click expand
    const collapseBtn = expandToggles()[0]
    await user.click(collapseBtn!)

    // Gradient fade should be gone (removed from DOM)
    gradientFade = container.querySelector("div[class*='pointer-events-none'][class*='inset-x-0'][class*='bottom-0']")
    expect(gradientFade).toBeNull()
  })

  it("positions collapse button at the top right of the user bubble with room for text", () => {
    const longContent = Array.from({ length: 15 }, (_, i) => `line${i + 1}`).join("\n")
    const blocks = userBlocks(longContent, { timestamp: new Date() })

    const { container } = renderView(blocks)

    const rail = container.querySelector("div[class*='absolute'][class*='top-1.5'][class*='right-1.5']")
    expect(rail?.querySelector("button[aria-expanded]")).toBeTruthy()
    const text = container.querySelector("p[class*='pr-6']")
    expect(text).toBeTruthy()
  })

  it("keeps the collapse button in view while scrolling through an expanded message", async () => {
    const user = userEvent.setup()
    const longContent = Array.from({ length: 60 }, (_, i) => `line${i + 1}`).join("\n")
    renderView([{ id: "1", type: "user", content: longContent }])

    const toggle = screen.getByRole("button", { name: "Expand" })
    await user.click(toggle)

    // The button rides a rail as tall as the bubble, pinned to the top of the view.
    const rail = toggle.closest("div[class*='absolute']") as HTMLElement
    expect(rail.className).toContain("bottom-1.5")
    expect(toggle.closest("div[class*='sticky']")).toBeTruthy()
  })

  it("pins an opened subagent report's header, whose toggle closes it again", async () => {
    const user = userEvent.setup()
    const longReport = "Found:\n" + Array.from({ length: 8 }, (_, i) => `- Item ${i + 1}`).join("\n")
    renderView([{ id: "r1", type: "user", content: longReport, extra: { from_agent: "explorer#1" } }])
    const toggle = screen.getByRole("button", { name: "Expand report from explorer#1" })
    const header = toggle.parentElement as HTMLElement
    expect(header.className).not.toContain("sticky")

    await user.click(toggle)

    expect(header.className).toContain("sticky")
    await user.click(screen.getByRole("button", { name: "Collapse report from explorer#1" }))
    expect(screen.getByRole("button", { name: "Expand report from explorer#1" })).toBeTruthy()
    expect(header.className).not.toContain("sticky")
  })

  it("renders incoming subagent message with handle badge, closed until its header is clicked", async () => {
    const blocks: ContentBlock[] = [
      {
        id: "sub-msg-1",
        type: "user",
        content: "Here are the 4 verified auth routes in the codebase.",
        extra: { from_agent: "explorer#1" },
        timestamp: new Date(),
      },
    ]

    renderView(blocks)
    expect(screen.getByText("explorer#1")).toBeTruthy()
    expect(screen.getByText("Report from")).toBeTruthy()
    // A short report starts closed too.
    expect(screen.queryByText(/Here are the 4 verified auth routes/)).toBeNull()
    await userEvent.setup().click(screen.getByRole("button", { name: "Expand report from explorer#1" }))
    expect(screen.getByText(/Here are the 4 verified auth routes/)).toBeTruthy()
  })

  it("starts a long subagent report closed and shows it in full once opened", async () => {
    const user = userEvent.setup()
    const longReport = "Found following items in repository:\n" + Array.from({ length: 8 }, (_, i) => `- Item ${i + 1}: /src/path/to/module_${i + 1}.py`).join("\n")
    const blocks: ContentBlock[] = [
      {
        id: "sub-msg-long",
        type: "user",
        content: longReport,
        extra: { from_agent: "explorer#1" },
        timestamp: new Date(),
      },
    ]

    renderView(blocks)

    const toggleBtn = screen.getByRole("button", { name: "Expand report from explorer#1" })
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("false")
    expect(screen.queryByText(/Item 1:/)).toBeNull()
    // No clipped preview or separate Expand link any more.
    expect(screen.queryByRole("button", { name: /^Expand$/ })).toBeNull()

    await user.click(toggleBtn)

    expect(screen.getByText(/Item 1:/)).toBeTruthy()
    expect(screen.getByText(/Item 8:/)).toBeTruthy()
    const minimizeBtn = screen.getByRole("button", { name: "Collapse report from explorer#1" })
    expect(minimizeBtn.getAttribute("aria-expanded")).toBe("true")

    await user.click(minimizeBtn)
    expect(screen.getByRole("button", { name: "Expand report from explorer#1" })).toBeTruthy()
  })

  it("copies subagent report content to clipboard when copy button is clicked", async () => {
    const user = userEvent.setup()
    const content = "Verified report content to copy"
    const clipboardWriteText = mock(() => Promise.resolve())
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: clipboardWriteText },
      writable: true,
    })

    const blocks: ContentBlock[] = [
      {
        id: "sub-msg-copy",
        type: "user",
        content,
        extra: { from_agent: "researcher#1" },
        timestamp: new Date(),
      },
    ]

    renderView(blocks)
    const copyBtn = screen.getByLabelText("Copy report")
    expect(copyBtn).toBeTruthy()
    await user.click(copyBtn)
    expect(clipboardWriteText).toHaveBeenCalledWith(content)
  })
})

describe("AgentView — design feedback in user messages", () => {
  const feedback: DesignFeedback = {
    where: "http://localhost:5173/pricing",
    device: "Mobile 390×844",
    items: [
      { n: 1, element: "<button.cta>", text: "Start free", selector: "main > button.cta", source: "@src/Pricing.tsx#L42-L71", html: "<button class=\"cta\">", styles: "", page: null, comment: "Make this larger" },
      { n: 2, element: "<h1>", text: "Plans", selector: "h1", source: null, html: "<h1>", styles: "", page: null, comment: "Warmer tone" },
    ],
  }

  it("shows the block as a card and only the typed text in the bubble", () => {
    const content = composeWithDesignFeedback("Please fix these", [feedback])
    renderView([{ id: "u1", type: "user", content }])
    expect(screen.getByText("Please fix these")).toBeTruthy()
    const card = screen.getByRole("region", { name: "Preview comments · 2 comments" })
    expect(card.textContent).toContain("localhost:5173/pricing · Mobile 390×844")
    expect(card.textContent).toContain("Make this larger")
    expect(card.textContent).toContain("@src/Pricing.tsx#L42-L71")
    expect(screen.queryByText(/<design-feedback/)).toBeNull()
    // A long block does not make the short typed text collapsible.
    expect(screen.queryByLabelText("Expand")).toBeNull()
  })

  it("renders a feedback-only message without an empty bubble", () => {
    const content = composeWithDesignFeedback("", [feedback])
    const { container } = renderView([{ id: "u2", type: "user", content }])
    expect(screen.getByRole("region", { name: "Preview comments · 2 comments" })).toBeTruthy()
    expect(container.querySelector(".selectable-text")).toBeNull()
  })
})

describe("AgentView — plan comments in user messages", () => {
  const block: PlanCommentsBlock = {
    path: ".agents/plans/ship-it-0000abcd.md",
    revision: 3,
    comments: [
      { quote: "Approach: 3 to 7 milestones", text: "Split milestone 2 in two" },
      { quote: "Risks: the agent only sees", text: "Add a test for this" },
    ],
  }

  it("shows the typed text in the bubble and the comments as a card under it", () => {
    const content = composeWithPlanComments("Also keep the old path", block)
    renderView([{ id: "u1", type: "user", content }])
    expect(screen.getByText("Also keep the old path")).toBeTruthy()
    const card = screen.getByRole("region", { name: "Plan comments · 2 comments" })
    expect(card.textContent).toContain("rev 3")
    expect(card.textContent).toContain("Approach: 3 to 7 milestones")
    expect(card.textContent).toContain("Split milestone 2 in two")
    expect(card.textContent).toContain("Add a test for this")
    expect(screen.queryByText(/<plan-comments/)).toBeNull()
    expect(screen.queryByLabelText("Expand")).toBeNull()
  })

  it("renders a comments-only message without an empty bubble, beside design feedback", () => {
    const feedback: DesignFeedback = { where: "http://localhost:5173/", device: "Desktop", items: [{ n: 1, element: "<h1>", text: "", selector: "h1", source: null, html: "<h1>", styles: "", page: null, comment: "Bigger" }] }
    const content = composeWithPlanComments(composeWithDesignFeedback("", [feedback]), block)
    const { container } = renderView([{ id: "u2", type: "user", content }])
    expect(screen.getByRole("region", { name: "Plan comments · 2 comments" })).toBeTruthy()
    expect(screen.getByRole("region", { name: "Preview comments · 1 comment" })).toBeTruthy()
    expect(container.querySelector(".selectable-text")).toBeNull()
  })
})

// ─────────────────────────────────────────────────────────────────────────────

// The fold follows the lines on screen: a narrower chat (sidebar or dock
// open) wraps the same prompt to more lines. happy-dom has no layout, so the
// text reports a fake height and the ResizeObserver is driven by hand.
describe("AgentView — UserBubble folds by rendered lines", () => {
  const LINE = 20
  let height = 0
  let width = 400
  let resize: (() => void) | null = null
  let observedTexts = 0
  const realObserver = globalThis.ResizeObserver
  const realComputed = window.getComputedStyle
  const heightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight")
  const widthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth")

  beforeEach(() => {
    height = 0
    width = 400
    resize = null
    observedTexts = 0
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.tagName === "P" ? height : 0
      },
    })
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get(this: Element) {
        return this.tagName === "P" ? width : 0
      },
    })
    window.getComputedStyle = ((el: Element) =>
      el.tagName === "P" ? ({ lineHeight: `${LINE}px` } as CSSStyleDeclaration) : realComputed(el)) as typeof window.getComputedStyle
    const textObservers: (() => void)[] = []
    resize = () => textObservers.forEach((callback) => callback())
    globalThis.ResizeObserver = class {
      callback: (entries: unknown[]) => void
      constructor(callback: (entries: unknown[]) => void) {
        this.callback = callback
      }
      // Only the bubble text's observer is driven; others (scroll follow) stay idle.
      observe(target: Element) {
        if (target.tagName === "P") {
          observedTexts += 1
          textObservers.push(() => this.callback([]))
        }
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  })

  afterEach(() => {
    if (heightDescriptor) Object.defineProperty(HTMLElement.prototype, "scrollHeight", heightDescriptor)
    if (widthDescriptor) Object.defineProperty(HTMLElement.prototype, "clientWidth", widthDescriptor)
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth
    window.getComputedStyle = realComputed
    globalThis.ResizeObserver = realObserver
  })

  it("folds when the bubble narrows past 8 lines and unfolds when it widens again", async () => {
    const { act } = await import("@testing-library/react")
    height = 5 * LINE
    const prompt = "a fairly long single paragraph prompt that wraps to a few lines in a wide session and to many more once the sidebar and the dock are both open"
    renderView([{ id: "1", type: "user", content: prompt }])
    expect(document.querySelector("p[data-collapsed]")).toBeNull()

    height = 11 * LINE
    act(() => resize?.())
    expect(document.querySelector("p[data-collapsed]")).toBeTruthy()

    height = 7 * LINE
    act(() => resize?.())
    expect(document.querySelector("p[data-collapsed]")).toBeNull()
  })

  it("ignores a zero-width reading from a hidden session column", async () => {
    const { act } = await import("@testing-library/react")
    height = 3 * LINE
    renderView([{ id: "1", type: "user", content: "Reply with exactly: purple elephant, then list the three files you changed and say which test covers each of them" }])
    expect(observedTexts).toBe(1)

    // Hidden: every character on its own line.
    width = 0
    height = 35 * LINE
    act(() => resize?.())

    expect(document.querySelector("p[data-collapsed]")).toBeNull()
  })

  // Measuring costs a style read, an observer and a second render per bubble;
  // a session opens with many short prompts that could never fold.
  it("does not measure a prompt too short to reach 8 lines in any bubble", () => {
    renderView([{ id: "1", type: "user", content: "continue" }, { id: "2", type: "user", content: "yes\nand run the tests" }])
    expect(observedTexts).toBe(0)
    expect(document.querySelector("p[data-collapsed]")).toBeNull()
  })
})
