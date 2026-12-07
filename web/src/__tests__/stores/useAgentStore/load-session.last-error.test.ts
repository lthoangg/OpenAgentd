/**
 * The error a turn stopped on is kept on the session (``last_error``), so a
 * chat opened after the stream closed (a reload, a switch back, another
 * device) still shows it in place of the composer.
 */
import { describe, it, expect, beforeEach } from "bun:test"
import { mockAgentStatus, mockSessionHistory, makeMessageResponse, resetAsyncStore } from "./async-fixture"
import { useAgentStore } from "@/stores/useAgentStore"
import { runStoppedError } from "@/components/composer/useComposerNeed"

beforeEach(() => {
  resetAsyncStore()
  mockAgentStatus.mockImplementation(() => Promise.resolve({ lead: { name: "code", model: "gpt-4", state: "idle" }, members: [] }))
})

const history = (lead: { running: boolean; last_error?: string }) => ({
  lead: {
    id: "sess-1",
    agent_name: "code",
    title: null,
    created_at: null,
    updated_at: null,
    sub_sessions: [],
    ...lead,
    messages: [makeMessageResponse({ id: "u1", role: "user", content: "hi" })],
  },
  members: [],
  has_more: false,
  next_cursor: null,
})

describe("loadSession and the session's last error", () => {
  it("shows the error the last turn stopped on", async () => {
    mockSessionHistory.mockImplementation(() => Promise.resolve(history({ running: false, last_error: "The provider returned HTTP 500." })))
    await useAgentStore.getState().loadSession("sess-1")

    expect(runStoppedError(useAgentStore.getState())?.message).toBe("The provider returned HTTP 500.")
  })

  it("shows nothing when the last turn ended well", async () => {
    mockSessionHistory.mockImplementation(() => Promise.resolve(history({ running: false })))
    await useAgentStore.getState().loadSession("sess-1")

    expect(runStoppedError(useAgentStore.getState())).toBeNull()
  })

  it("shows nothing while a turn runs", async () => {
    mockSessionHistory.mockImplementation(() => Promise.resolve(history({ running: true, last_error: "stale" })))
    await useAgentStore.getState().loadSession("sess-1")

    expect(runStoppedError(useAgentStore.getState())).toBeNull()
  })
})
