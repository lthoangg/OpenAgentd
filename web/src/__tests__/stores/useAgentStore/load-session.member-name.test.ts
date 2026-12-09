/**
 * A member that shares the session's own agent name must not take the
 * session's stream: the transcript renders the session's rows, and the
 * member keeps a stream of its own (``memberStreamKey``).
 */
import { describe, it, expect, beforeEach } from "bun:test"
import { mockAgentStatus, mockSessionHistory, makeMessageResponse, resetAsyncStore } from "./async-fixture"
import { useAgentStore } from "@/stores/useAgentStore"
import { memberStreamKey } from "@/stores/useAgentStore/helpers"
import { isRunLive } from "@/stores/useAgentStore/run-state"

beforeEach(() => {
  resetAsyncStore()
  // The roster names the same lead the history does.
  mockAgentStatus.mockImplementation(() => Promise.resolve({ lead: { name: "agent#1", model: "gpt-4", state: "idle" }, members: [] }))
})

const history = (leadRows: string[], memberRows: string[]) => ({
  lead: {
    id: "lead-sess",
    agent_name: "agent#1",
    title: null,
    created_at: null,
    updated_at: null,
    sub_sessions: [],
    messages: leadRows.map((id) => makeMessageResponse({ id, role: "assistant", content: id })),
  },
  members: [{ name: "agent#1", session_id: "member-sess", running: false, messages: memberRows.map((id) => makeMessageResponse({ id, role: "assistant", content: id })) }],
  has_more: false,
  next_cursor: null,
})

describe("memberStreamKey", () => {
  it("keeps a member's own name and moves one that equals the session's", () => {
    expect(memberStreamKey("lead", "worker")).toBe("worker")
    expect(memberStreamKey("agent#1", "agent#1")).not.toBe("agent#1")
  })
})

describe("a member named like the session itself", () => {
  it("loadSession renders the session's transcript, not the member's", async () => {
    mockSessionHistory.mockImplementation(() => Promise.resolve(history(["l1", "l2"], [])))
    await useAgentStore.getState().loadSession("sess-1")

    const { agentStreams } = useAgentStore.getState()
    expect(agentStreams["agent#1"].blocks.map((b) => b.content)).toEqual(["l1", "l2"])
    expect(agentStreams[memberStreamKey("agent#1", "agent#1")]).toBeDefined()
  })

  it("keeps both transcripts when each has rows", async () => {
    mockSessionHistory.mockImplementation(() => Promise.resolve(history(["l1"], ["m1", "m2"])))
    await useAgentStore.getState().loadSession("sess-1")

    const { agentStreams } = useAgentStore.getState()
    expect(agentStreams["agent#1"].blocks.map((b) => b.content)).toEqual(["l1"])
    expect(agentStreams[memberStreamKey("agent#1", "agent#1")].blocks.map((b) => b.content)).toEqual(["m1", "m2"])
  })

  it("a reload does not prune the member's stream or merge it into the session's", async () => {
    mockSessionHistory.mockImplementation(() => Promise.resolve(history(["l1"], ["m1"])))
    await useAgentStore.getState().loadSession("sess-1")
    await useAgentStore.getState().loadSession("sess-1")

    const { agentStreams } = useAgentStore.getState()
    expect(Object.keys(agentStreams).sort()).toEqual(["agent#1", memberStreamKey("agent#1", "agent#1")].sort())
    expect(agentStreams["agent#1"].blocks.map((b) => b.content)).toEqual(["l1"])
  })

  it("an older page lands on the session's stream, and the member's on its own", async () => {
    mockSessionHistory.mockImplementation(() => Promise.resolve(history(["l2"], ["m2"])))
    await useAgentStore.getState().loadSession("sess-1")
    useAgentStore.setState({ historyPaging: { kind: "idle", cursor: "c1", epoch: 0 } })

    mockSessionHistory.mockImplementation(() => Promise.resolve(history(["l1"], ["m1"])))
    await useAgentStore.getState().loadOlderMessages()

    const { agentStreams } = useAgentStore.getState()
    expect(agentStreams["agent#1"].blocks.map((b) => b.content)).toEqual(["l1", "l2"])
    expect(agentStreams[memberStreamKey("agent#1", "agent#1")].blocks.map((b) => b.content)).toEqual(["m1", "m2"])
  })

  it("a member that works while the session is idle shows working without making the session's run live", async () => {
    const page = history(["l1"], [])
    page.members[0].running = true
    mockSessionHistory.mockImplementation(() => Promise.resolve(page))
    await useAgentStore.getState().loadSession("sess-1")

    const s = useAgentStore.getState()
    // The member runs in its own session: the lead's composer has no turn to stop.
    expect(isRunLive(s.sessionRun)).toBe(false)
    expect(s.agentStreams["agent#1"].status).toBe("idle")
    expect(s.agentStreams[memberStreamKey("agent#1", "agent#1")].status).toBe("working")
  })
})
