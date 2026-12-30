/**
 * What the transcript shows after the live feed is cut mid-turn and attached
 * again: the server replays only the step in progress, and the history holds
 * the steps saved while the client was away.
 */
import { mock, describe, it, expect, beforeEach } from "bun:test"

const connections: any[] = []
const mockSessionHistorySince = mock(async () => ({})) as any
const mockSessionHistory = mock(async () => ({})) as any
;(mock as any).module("@/api/client", () => ({
  agentStream: mock((_sid: any, callbacks: any) => { connections.push(callbacks) }),
  sessionHistorySince: mockSessionHistorySince,
  sessionHistory: mockSessionHistory,
  agentStatus: mock(async () => ({ lead: null, members: [] })),
}))

import { useAgentStore } from "@/stores/useAgentStore"
import { isRunLive, runOf } from "@/stores/useAgentStore/run-state"
import type { ContentBlock } from "@/api/types"

const id = (n: number) => `01a18c00-0000-7000-8000-00000000000${n}`
const at = (s: number) => `2026-12-25T00:00:0${s}Z`
const user = { id: id(1), role: "user", content: "go", created_at: at(1), seq: 1 }
const reply = (n: number, content: string, call?: string, reasoning?: string) => ({
  id: id(n),
  role: "assistant",
  content,
  reasoning_content: reasoning,
  tool_calls: call ? [{ id: call, type: "function", function: { name: "shell", arguments: "{}" } }] : null,
  created_at: at(n),
  seq: n,
})
const result = (n: number, call: string) => ({ id: id(n), role: "tool", content: "ok", tool_call_id: call, name: "shell", created_at: at(n), seq: n })
const page = (messages: unknown[], running = true) => ({
  lead: { agent_name: "lead", messages, running },
  members: [],
  has_more: false,
  next_cursor: null,
  truncated: false,
})

const store = () => useAgentStore.getState()
const shownBlocks = () => [...store().agentStreams.lead.blocks, ...store().agentStreams.lead.currentBlocks]
const shown = () => shownBlocks().map((b) => `${b.type}:${b.toolCallId ?? b.content}`)
const settle = () => new Promise((resolve) => setTimeout(resolve, 40))
const attach = () => {
  store().connectStream()
  return connections[connections.length - 1]
}
const says = (feed: any, type: "message" | "thinking", text: string) => feed.onEvent(type, { agent: "lead", text })

function seed(currentBlocks: ContentBlock[]) {
  useAgentStore.setState({
    sessionId: "s1",
    _workspace: "/repo",
    _sessionGeneration: store()._sessionGeneration + 1,
    leadName: "lead",
    agentNames: ["lead"],
    liveAgentNames: ["lead"],
    sessionRun: runOf(true),
    _syncedThrough: user.id,
    agentStreams: {
      lead: {
        ...store().agentStreams.lead,
        blocks: [{ id: user.id, type: "user", content: "go", timestamp: new Date(user.created_at) }],
        currentBlocks,
        _unsyncedBlockIds: [],
        status: "working",
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 },
      } as never,
    },
  })
}

/** The step the feed was cut in was saved, and the history now holds it. */
function serverSaved(rows: unknown[]) {
  mockSessionHistorySince.mockImplementation(async () => page(rows))
  mockSessionHistory.mockImplementation(async () => page([user, ...rows]))
}

beforeEach(() => {
  connections.length = 0
  mockSessionHistorySince.mockImplementation(async () => page([]))
  mockSessionHistory.mockImplementation(async () => page([user]))
  seed([])
})

describe("text cut mid-step", () => {
  const saved = [reply(2, "Let me look at the file.", "c1"), result(3, "c1")]
  const whole = ["user:go", "text:Let me look at the file.", "tool:c1", "text:Now I know."]

  it("shows each step once after a reconnect during the next step", async () => {
    says(attach(), "message", "Let me lo")
    await settle()
    serverSaved(saved)

    says(attach(), "message", "Now I know.")
    await settle()
    expect(shown()).toEqual(whole)
  })

  it("shows each step once when the history was read before the attach", async () => {
    seed([{ id: "x1", type: "text", content: "Let me lo" }])
    serverSaved(saved)
    await store().loadSession("s1", "/repo")

    says(attach(), "message", "Now I know.")
    await settle()
    expect(shown()).toEqual(whole)
  })

  it("drops the cut text when the next step has only a tool call", async () => {
    seed([{ id: "x1", type: "text", content: "Let me lo" }])
    serverSaved(saved)
    await store().loadSession("s1", "/repo")

    attach().onEvent("tool_call", { agent: "lead", name: "shell", tool_call_id: "c2" })
    await settle()
    expect(shown()).toEqual(["user:go", "text:Let me look at the file.", "tool:c1", "tool:c2"])
  })

  it("shows cut thinking once", async () => {
    seed([{ id: "x1", type: "thinking", content: "I should ch" }])
    serverSaved([reply(2, "Checking.", "c1", "I should check it."), result(3, "c1")])
    await store().loadSession("s1", "/repo")

    const feed = attach()
    says(feed, "thinking", "Next step")
    says(feed, "message", "Now.")
    await settle()
    expect(shown()).toEqual(["user:go", "thinking:I should check it.", "text:Checking.", "tool:c1", "thinking:Next step", "text:Now."])
  })

  it("shows cut thinking once when the next step does not think", async () => {
    seed([{ id: "x1", type: "thinking", content: "I should ch" }])
    serverSaved([reply(2, "Checking.", "c1", "I should check it."), result(3, "c1")])
    await store().loadSession("s1", "/repo")

    says(attach(), "message", "Now.")
    await settle()
    expect(shown()).toEqual(["user:go", "thinking:I should check it.", "text:Checking.", "tool:c1", "text:Now."])
  })

  it("keeps text still streaming that an earlier saved step starts with", async () => {
    const feed = attach()
    says(feed, "message", "Let me")
    await settle()
    serverSaved(saved)
    await store().loadSession("s1", "/repo")

    says(feed, "message", " think again.")
    await settle()
    expect(shown()).toEqual(["user:go", "text:Let me look at the file.", "tool:c1", "text:Let me think again."])
  })

  it("does not join a retried reply to the attempt it replaced", async () => {
    says(attach(), "message", "Hello wor")
    await settle()

    says(attach(), "message", "Hi there")
    await settle()
    expect(shown()).toContain("text:Hi there")
  })

  it("recognises the replay of a step that thought and spoke twice", async () => {
    const feed = attach()
    says(feed, "thinking", "T1.")
    says(feed, "message", "X1.")
    says(feed, "thinking", "T2.")
    says(feed, "message", "X2.")
    await settle()

    const again = attach()
    says(again, "thinking", "T1.T2.")
    says(again, "message", "X1.X2. More.")
    await settle()
    expect(shown()).toEqual(["user:go", "thinking:T1.", "text:X1.", "thinking:T2.", "text:X2. More."])
  })
})

describe("a tool running at the re-attach", () => {
  const card = () => shownBlocks().find((b) => b.toolCallId === "c1")!
  const elapsed = () => Date.now() - card().startedAt!
  const running = (startedAt: number): ContentBlock => ({ id: "c1", type: "tool", content: "", toolName: "shell", toolArgs: "{}", toolCallId: "c1", toolDone: false, toolOutput: "line 1\n", startedAt })

  it("keeps its clock and its output when the history page brings its row", async () => {
    seed([running(Date.now() - 300_000)])
    mockSessionHistory.mockImplementation(async () => page([user, reply(2, "", "c1")]))
    await store().loadSession("s1", "/repo")

    expect(card().toolOutput).toBe("line 1\n")
    expect(elapsed()).toBeGreaterThanOrEqual(300_000)
  })

  it("takes its clock from the replay when this client never saw it start", async () => {
    const feed = attach()
    feed.onEvent("tool_call", { agent: "lead", name: "shell", tool_call_id: "c1" })
    feed.onEvent("tool_start", { agent: "lead", name: "shell", tool_call_id: "c1", arguments: "{}", elapsed_ms: 300_000 })
    expect(elapsed()).toBeGreaterThanOrEqual(300_000)

    feed.onEvent("tool_end", { agent: "lead", name: "shell", tool_call_id: "c1", result: "ok" })
    expect(card().durationMs).toBeGreaterThanOrEqual(300_000)
  })

  it("takes its clock from the replay for a card the history brought", async () => {
    mockSessionHistory.mockImplementation(async () => page([user, reply(2, "", "c1")]))
    await store().loadSession("s1", "/repo")

    attach().onEvent("tool_start", { agent: "lead", name: "shell", tool_call_id: "c1", arguments: "{}", elapsed_ms: 300_000 })
    expect(elapsed()).toBeGreaterThanOrEqual(300_000)
  })
})

describe("history reads that land out of order", () => {
  it("keeps the newer page when an older one lands last", async () => {
    const landing: Array<(page: unknown) => void> = []
    mockSessionHistory.mockImplementation(() => new Promise((resolve) => landing.push(resolve)))
    const older = store().loadSession("s1", "/repo")
    const newer = store().reconcileTurnTail("s1", "/repo")
    await settle()

    landing[1](page([user, reply(2, "Final answer.")], false))
    await newer
    landing[0](page([user], true))
    await older
    expect(shown()).toEqual(["user:go", "text:Final answer."])
    expect(isRunLive(store().sessionRun)).toBe(false)
  })

  it("keeps the finished turn when a page asked for during it lands last", async () => {
    const landing: Array<(page: unknown) => void> = []
    mockSessionHistory.mockImplementation(() => new Promise((resolve) => landing.push(resolve)))
    mockSessionHistorySince.mockImplementation(async () => page([reply(2, "Final answer.")], false))
    const older = store().loadSession("s1", "/repo")
    useAgentStore.setState({ sessionRun: runOf(false) })
    const newer = store().reconcileTurnTail("s1", "/repo")
    await settle()

    landing[1]?.(page([user, reply(2, "Final answer.")], false))
    await newer
    landing[0](page([user], true))
    await older
    expect(shown()).toEqual(["user:go", "text:Final answer."])
    expect(isRunLive(store().sessionRun)).toBe(false)
  })
})
