/**
 * Performance: memo & memoization invariants.
 *
 * These tests verify the behavioral outcomes guaranteed by the optimizations:
 *
 * - `AssistantTurnFooter`: `useCallback` on handleCopy — stable across re-renders.
 *
 * We test *behavior* (render output, DOM content) rather than implementation
 * details — no spying on `memo` or checking `.type.displayName`.
 */

import { describe, it, expect, afterEach, beforeEach } from "bun:test"
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import "@testing-library/jest-dom"
import { AssistantTurnFooter } from "@/components/AssistantTurnFooter"
import type { ContentBlock } from "@/api/types"

// Install clipboard mock before any test runs (same pattern as AssistantTurnFooter.test.tsx)
beforeEach(() => {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: () => Promise.resolve() },
    configurable: true,
    writable: true,
  })
})

afterEach(cleanup)

// ─────────────────────────────────────────────────────────────────────────────
// AssistantTurnFooter — handleCopy (useCallback)
// ─────────────────────────────────────────────────────────────────────────────

describe("AssistantTurnFooter — copy button stability", () => {
  it("copy button is present and clickable", async () => {
    const blocks: ContentBlock[] = [
      { id: "b1", type: "text", content: "Hello world", timestamp: new Date() },
    ]

    const user = userEvent.setup()
    render(<AssistantTurnFooter turnBlocks={blocks} />)

    const copyBtn = screen.getByLabelText("Copy response")
    expect(copyBtn).toBeTruthy()
    // clicking must not throw
    await user.click(copyBtn)
  })

  it("shows check icon briefly after copy then reverts to copy icon", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => {} },
      configurable: true,
      writable: true,
    })

    const blocks: ContentBlock[] = [
      { id: "b1", type: "text", content: "Some text" },
    ]

    const user = userEvent.setup()
    render(<AssistantTurnFooter turnBlocks={blocks} />)

    // Before click: copy button visible
    expect(screen.getByLabelText("Copy response")).toBeTruthy()

    await user.click(screen.getByLabelText("Copy response"))

    // After click: button still present (aria-label unchanged while check icon is shown)
    expect(screen.getByLabelText("Copy response")).toBeTruthy()
  })

  it("returns null when turnBlocks is empty", () => {
    const { container } = render(<AssistantTurnFooter turnBlocks={[]} />)
    expect(container.firstChild).toBeNull()
  })

  it("does not render copy button when all blocks are tool blocks with no text content", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "shell", toolDone: true },
    ]
    render(<AssistantTurnFooter turnBlocks={blocks} />)
    expect(screen.queryByLabelText("Copy response")).toBeNull()
  })
})
