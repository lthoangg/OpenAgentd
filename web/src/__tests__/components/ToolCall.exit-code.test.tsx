/**
 * A failed shell command's collapsed row: its output stays on the server,
 * but the server sends the exit code with the call, so the row says
 * "exit 3" in the failure style. A successful command still shows its time,
 * and the code survives opening the row (its fetched output says the same).
 */
import { describe, it, expect, afterEach, beforeEach, mock } from "bun:test"

mock.module("@/api/client/tool-results", () => ({
  toolResult: mock(async (...args: unknown[]) => {
    const [, toolCallId] = args as [string, string]
    return { tool_call_id: toolCallId, name: "shell", content: "[Failed — exit code 3]\n\nboom" }
  }),
  toolCallArguments: mock(async () => ({ tool_call_id: "x", name: "shell", arguments: "{}" })),
}))

import { fireEvent, render, screen, cleanup, waitFor } from "@testing-library/react"
import { ToolCall } from "@/components/ToolCall"
import { clearToolResultCache } from "@/components/ToolCall/useToolResult"
import { useAgentStore } from "@/stores/useAgentStore"

afterEach(() => {
  cleanup()
  clearToolResultCache()
})
beforeEach(() => {
  useAgentStore.setState({ sessionId: "s1" })
})

function row(): HTMLElement {
  return document.querySelector("[data-tool-label]") as HTMLElement
}

describe("a failed shell row whose result stayed on the server", () => {
  it("shows the exit code the server sent with the call, in the failure style", () => {
    render(<ToolCall name="shell" args='{"command":"false"}' done toolCallId="c1" resultBytes={30} exitCode={3} />)
    expect(row().textContent).toContain("exit 3")
    expect(row().querySelector('[class*="diff-del-text"]')).toBeTruthy()
  })

  it("shows no exit code and keeps the time when the server sent none", () => {
    render(<ToolCall name="shell" args='{"command":"true"}' done toolCallId="c2" resultBytes={20} durationMs={12} />)
    expect(row().textContent).not.toContain("exit")
    expect(row().textContent).toContain("12 ms")
  })

  it("still shows the exit code once the output is fetched", async () => {
    render(<ToolCall name="shell" args='{"command":"false"}' done toolCallId="c3" resultBytes={30} exitCode={3} />)
    expect(row().textContent).toContain("exit 3")
    fireEvent.click(row())
    await waitFor(() => expect(screen.getByText(/boom/)).toBeTruthy())
    expect(row().textContent).toContain("exit 3")
  })
})
