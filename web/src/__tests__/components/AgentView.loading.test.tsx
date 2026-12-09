import { afterEach, describe, expect, it, mock } from "bun:test"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { AgentView } from "@/components/AgentView"
import { useAgentStore } from "@/stores/useAgentStore"
import type { ContentBlock } from "@/api/types"

mock.module("lucide-react", () => new Proxy({}, { get: () => () => null }))

afterEach(() => {
  cleanup()
  useAgentStore.setState({ sessionId: null, historyLoad: { kind: "none" as const } })
})

function renderTranscript(blocks: ContentBlock[] = []) {
  return render(
    <AgentView
      blocks={blocks}
      currentBlocks={[]}
      isWorking={false}
      emptyState={<p>Start something new</p>}
    />,
  )
}

describe("AgentView — opening a saved session", () => {
  it("shows a loading transcript, not the empty state, while its history is on the way", () => {
    useAgentStore.setState({ sessionId: "s1", historyLoad: { kind: "loading" as const } })
    renderTranscript()

    const loading = screen.getByRole("status", { name: "Loading conversation" })
    expect(loading.getAttribute("aria-busy")).toBe("true")
    expect(screen.queryByText("Start something new")).toBeNull()
  })

  it("shows the empty state once an empty session's history has loaded", () => {
    useAgentStore.setState({ sessionId: "s1", historyLoad: { kind: "loaded" as const } })
    renderTranscript()

    expect(screen.getByText("Start something new")).toBeTruthy()
    expect(screen.queryByRole("status", { name: "Loading conversation" })).toBeNull()
  })

  it("shows content that is already here instead of the placeholder", () => {
    useAgentStore.setState({ sessionId: "s1", historyLoad: { kind: "loading" as const } })
    renderTranscript([{ id: "u1", type: "user", content: "Hello" }])

    expect(screen.getByText("Hello")).toBeTruthy()
    expect(screen.queryByRole("status", { name: "Loading conversation" })).toBeNull()
  })

  it("says the server cannot be reached, not that the session is empty, when its history did not come", () => {
    useAgentStore.setState({ sessionId: "s1", historyLoad: { kind: "unavailable" as const, error: "Load failed", transient: true } })
    renderTranscript()

    expect(screen.getByText("Can't reach the server")).toBeTruthy()
    expect(screen.queryByText("Start something new")).toBeNull()
  })

  it("names the error and offers Retry when the server refused the history", () => {
    const retryHistory = mock(async () => {})
    useAgentStore.setState({ sessionId: "s1", retryHistory, historyLoad: { kind: "unavailable" as const, error: "Session is corrupt", transient: false } })
    renderTranscript()

    expect(screen.getByText("Couldn't load this session")).toBeTruthy()
    expect(screen.getByText("Session is corrupt")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(retryHistory).toHaveBeenCalledTimes(1)
  })
})
