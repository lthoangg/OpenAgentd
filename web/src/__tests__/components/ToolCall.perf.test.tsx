/**
 * Performance regression: `getToolDisplay` / `getDiffStats` must not be
 * recomputed on every render while a tool is "running" — specifically not
 * on every elapsed-timer tick driven by `ToolCall`'s internal
 * `setInterval`. Both derivations are pure functions of `(name, args,
 * result)`; recomputing them on an unrelated timer tick wastes CPU (full
 * JSON.parse + an O(oldLines*newLines) diff for edit/patch/write tools)
 * for the entire lifetime of a running tool call purely to redraw a
 * "3.2s" duration label.
 */
import { describe, it, expect, afterEach, beforeEach, spyOn } from "bun:test"
import { fakeIntervals } from "../helpers/fake-timers"
import { act, render, cleanup, fireEvent } from "@testing-library/react"
import { ToolCall } from "@/components/ToolCall"
import * as displayModule from "@/components/ToolCall/display"

afterEach(cleanup)

beforeEach(() => {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: () => Promise.resolve() },
    configurable: true,
    writable: true,
  })
})

describe("ToolCall — perf: memoized display/diff derivation", () => {
  it("updates the elapsed label at most once per second", () => {
    const timers = fakeIntervals()
    try {
      render(<ToolCall name="shell" args='{"command":"bun test"}' done={false} startedAt={-1000} />)

      expect(timers.intervals()).toContain(1000)
      expect(timers.intervals()).not.toContain(100)
    } finally {
      timers.restore()
    }
  })

  it("does not recompute getToolDisplay on every elapsed-timer tick while running", () => {
    const spy = spyOn(displayModule, "getToolDisplay")
    const timers = fakeIntervals()
    try {
      const args = JSON.stringify({ path: "src/main.py" })
      render(<ToolCall name="read" args={args} done={false} startedAt={-1000} />)

      const callsAfterMount = spy.mock.calls.length
      expect(callsAfterMount).toBeGreaterThan(0)

      // Advance one elapsed-timer tick without any prop change — only the
      // internal `now` state changes to redraw the duration label.
      act(() => { timers.tick(1000) })

      // The memoized derivation must not scale with unrelated re-renders.
      expect(spy.mock.calls.length).toBe(callsAfterMount)
    } finally {
      timers.restore()
      spy.mockRestore()
    }
  })

})

// Reopening a long run mounts hundreds of collapsed tool rows at once. The
// expanded details unwrap JSON-encoded string arguments and pretty-print the
// result (a full parse + stringify of arguments that can hold whole files),
// so that work must wait until a row is opened.
describe("ToolCall — argument details", () => {
  it("formats argument details only once the row is expanded", () => {
    const args = JSON.stringify({ payload: JSON.stringify({ nested: true }) })
    const stringify = spyOn(JSON, "stringify")
    const sawUnwrapped = () =>
      stringify.mock.calls.some(([value]) => {
        const payload = value && typeof value === "object" ? (value as { payload?: unknown }).payload : undefined
        return typeof payload === "object" && payload !== null
      })
    try {
      const { getByRole, container } = render(<ToolCall name="custom_tool" args={args} done result="ok" />)
      expect(sawUnwrapped()).toBe(false)

      fireEvent.click(getByRole("button", { name: /Expand .* details/ }))

      expect(sawUnwrapped()).toBe(true)
      expect(container.textContent).toContain('"nested": true')
    } finally {
      stringify.mockRestore()
    }
  })
})

// The enter animation marks a tool that just joined a live transcript. Rows
// mounted already finished are history (a reopen, a revealed turn, an older
// page): animating them started hundreds of compositor animations at once.
describe("ToolCall — enter animation", () => {
  it("animates a row that arrives while still running, and keeps it once done", () => {
    const { container, rerender } = render(<ToolCall name="custom_tool" args='{"a":1}' done={false} />)
    expect(container.querySelector(".tool-row-enter")).not.toBeNull()
    rerender(<ToolCall name="custom_tool" args='{"a":1}' done result="ok" />)
    expect(container.querySelector(".tool-row-enter")).not.toBeNull()
  })

  it("shows a row that mounts already finished without the enter animation", () => {
    const { container } = render(<ToolCall name="custom_tool" args='{"a":1}' done result="ok" />)
    expect(container.querySelector(".tool-row-enter")).toBeNull()
    expect(container.textContent).toContain("custom_tool")
  })
})
