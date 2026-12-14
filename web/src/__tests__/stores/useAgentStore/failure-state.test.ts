/**
 * The failure machine (``stores/useAgentStore/failure-state.ts``): its
 * table, and each lifecycle keeping its own failure in the store.
 *
 * Mocks the API client through ./async-fixture; see there for why.
 */
import { describe, it, expect, beforeEach, mock } from "bun:test"
import { mockPostAgentChat, mockSessionHistory, makeMessageResponse, makeStream, resetAsyncStore } from "./async-fixture"
import { useAgentStore } from "@/stores/useAgentStore"
import { useToastStore } from "@/stores/useToastStore"
import { IllegalTransition } from "@/utils/machine"
import { NO_FAILURES, failureMachine, failureOf, failuresWith, isProviderFailure } from "@/stores/useAgentStore/failure-state"
import { runOf } from "@/stores/useAgentStore/run-state"

beforeEach(() => {
  resetAsyncStore()
  useAgentStore.setState({ failureSlots: NO_FAILURES })
})

describe("failure machine", () => {
  it("lists exactly these moves", () => {
    expect(failureMachine.moves()).toEqual([
      ["clear", "fail"],
      ["clear", "clear"],
      ["failed", "fail"],
      ["failed", "clear"],
    ])
  })

  it("keeps the failure it shows when a second frame reports the same one", () => {
    const first = failureMachine.transition(NO_FAILURES.send, { type: "fail", error: { message: "boom", title: "A" } })
    expect(failureMachine.transition(first, { type: "fail", error: "boom" })).toBe(first)
  })

  it("a different failure replaces the one shown instead of hiding behind it", () => {
    const first = failureMachine.transition(NO_FAILURES.stream, { type: "fail", error: "first" })
    expect(failureMachine.transition(first, { type: "fail", error: "second" })).toEqual({ kind: "failed", error: "second" })
  })

  it("refuses an event it does not know", () => {
    expect(() => failureMachine.transition(NO_FAILURES.send, { type: "teleport" } as never)).toThrow(IllegalTransition)
  })
})

describe("failures in the store", () => {
  it("an accepted send leaves a stream failure standing", async () => {
    useAgentStore.setState({ leadName: "lead", agentStreams: { lead: makeStream() } })
    useAgentStore.getState()._handleSSEEvent("error", { message: "provider is down" })
    expect(failureOf(useAgentStore.getState(), "stream")).toBe("provider is down")

    mockPostAgentChat.mockImplementation(async () => ({ status: "ok", session_id: "s1", message_id: "m1" }))
    await useAgentStore.getState().sendMessage("hello", undefined, { workspace: "/w" })

    expect(failureOf(useAgentStore.getState(), "stream")).toBe("provider is down")
  })

  it("a failed send is its own failure, and a later accepted send clears only that", async () => {
    mockPostAgentChat.mockImplementation(async () => { throw new Error("offline") })
    await useAgentStore.getState().sendMessage("hello", undefined, { workspace: "/w" })
    expect(failureOf(useAgentStore.getState(), "send")).toMatchObject({ message: "offline" })

    mockPostAgentChat.mockImplementation(async () => ({ status: "ok", session_id: "s1", message_id: "m1" }))
    await useAgentStore.getState().sendMessage("again", undefined, { workspace: "/w" })
    expect(failureOf(useAgentStore.getState(), "send")).toBeNull()
  })

  it("a stream failure is not hidden by an earlier unrelated one", () => {
    useAgentStore.setState({ failureSlots: failuresWith("revert", { title: "Couldn't undo", message: "snapshot failed" }) })
    useAgentStore.getState()._handleSSEEvent("agent_status", { agent: "lead", status: "error", message: "stream broke" })
    expect(failureOf(useAgentStore.getState(), "stream")).toMatchObject({ message: "stream broke" })
    expect(failureOf(useAgentStore.getState(), "revert")).toMatchObject({ message: "snapshot failed" })
  })

  it("one failure reported in two frames raises one toast", () => {
    const push = mock(() => "t-1")
    const real = useToastStore.getState().push
    useToastStore.setState({ push: push as never })
    try {
      useAgentStore.getState()._handleSSEEvent("agent_status", { agent: "lead", status: "error", message: "stream broke" })
      useAgentStore.getState()._handleSSEEvent("error", { message: "stream broke" })
      expect(push).toHaveBeenCalledTimes(1)
    } finally {
      useToastStore.setState({ push: real })
    }
  })

  it("a history load that succeeds clears a load failure and nothing else", async () => {
    useAgentStore.setState({ failureSlots: { ...failuresWith("load", "History unavailable"), stream: { kind: "failed", error: "stream broke" } } })
    mockSessionHistory.mockImplementation(() => Promise.resolve({
      lead: { id: "l", agent_name: "lead", title: null, created_at: null, updated_at: null, sub_sessions: [], messages: [makeMessageResponse({ id: "m1" })] },
      members: [], has_more: false, next_cursor: null,
    }))
    await useAgentStore.getState().loadSession("s1")
    expect(failureOf(useAgentStore.getState(), "load")).toBeNull()
    expect(failureOf(useAgentStore.getState(), "stream")).toBe("stream broke")
  })

  it("opening another session clears every slot", () => {
    useAgentStore.setState({ sessionRun: runOf(false), failureSlots: { ...failuresWith("load", "x"), send: { kind: "failed", error: "y" } } })
    useAgentStore.getState().beginResolvedSession("s2", { workspace: "/w" })
    expect(useAgentStore.getState().failureSlots).toEqual(NO_FAILURES)
  })
})

// One rule decides whether a failure is the provider's: the transcript shows
// it and no toast repeats it. Two lists once disagreed on these words.
describe("isProviderFailure", () => {
  it.each([
    ["provider", "The provider is down"],
    ["rate limit", "Rate limit reached"],
    ["quota", "You exceeded your current quota"],
    ["429", "HTTP 429"],
    ["invalid api key", "Invalid API key"],
    ["authentication", "Authentication failed"],
    ["anthropic", "Anthropic returned an error"],
    ["openai", "OpenAI returned an error"],
  ])("reads %s in the text as the provider's", (_word, message) => {
    expect(isProviderFailure(undefined, message)).toBe(true)
    expect(isProviderFailure(message, "x")).toBe(true)
  })

  it("reads the server's category and codes before the text", () => {
    expect(isProviderFailure(undefined, "x", undefined, "provider")).toBe(true)
    expect(isProviderFailure(undefined, "x", "provider_unavailable")).toBe(true)
    expect(isProviderFailure(undefined, "x", "agent_not_configured")).toBe(true)
  })

  it("leaves other failures alone", () => {
    expect(isProviderFailure(undefined, "snapshot failed", "io", "system")).toBe(false)
  })

  it("shows a quota failure in the transcript and raises no toast", () => {
    const push = mock(() => "t-1")
    const real = useToastStore.getState().push
    useToastStore.setState({ push: push as never })
    try {
      useAgentStore.setState({ leadName: "lead", agentStreams: { lead: makeStream({ status: "working" as const }) } })
      useAgentStore.getState()._handleSSEEvent("error", { message: "You exceeded your current quota" })
      const lead = useAgentStore.getState().agentStreams.lead
      expect(lead.blocks.some((b) => b.type === "provider_status")).toBe(true)
      expect(push).not.toHaveBeenCalled()
    } finally {
      useToastStore.setState({ push: real })
    }
  })

  it("shows a 429 failure in the transcript, as the toast already assumed", () => {
    useAgentStore.setState({ leadName: "lead", agentStreams: { lead: makeStream({ status: "working" as const }) } })
    useAgentStore.getState()._handleSSEEvent("error", { message: "HTTP 429 from upstream" })
    const lead = useAgentStore.getState().agentStreams.lead
    expect(lead.blocks.some((b) => b.type === "provider_status")).toBe(true)
  })
})
