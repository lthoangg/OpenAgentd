/**
 * The revert machine (``stores/useAgentStore/revert-state.ts``): its table,
 * the selectors over it, and the store refusing a second undo or redo while
 * one is running.
 */
import { beforeEach, describe, expect, it, mock } from "bun:test"
import type { AgentCommandResponse, ContentBlock } from "@/api/types"
import { IllegalTransition } from "@/utils/machine"
import {
  REVERT_LIVE,
  isRevertBusy,
  revertBoundaryTime,
  hiddenTail,
  revertKeepsFiles,
  revertMachine,
  revertedAt,
  revertedCountOf,
  revertedMessagesOf,
} from "@/stores/useAgentStore/revert-state"
import { runOf } from "@/stores/useAgentStore/run-state"
import { NO_FAILURES } from '@/stores/useAgentStore/failure-state'

const postAgentCommand = mock(async (..._args: unknown[]): Promise<AgentCommandResponse> => ({ status: "accepted", session_id: "session-1", command: "undo" }))
mock.module("@/api/client", () => ({
  cancelQueuedMessage: mock(async () => {}),
  postAgentChat: mock(async () => ({ status: "accepted", session_id: "session-1" })),
  postAgentCommand,
  updateSessionInteractionMode: mock(async () => { throw new Error("not used") }),
  updateSessionRunSettings: mock(async () => { throw new Error("not used") }),
  sessionHistory: mock(async () => { throw new Error("not used") }),
  sessionHistorySince: mock(async () => { throw new Error("not used") }),
  agentStatus: mock(async () => { throw new Error("not used") }),
  agentStream: mock(() => {}),
}))
const { useAgentStore } = await import("@/stores/useAgentStore")

const T = 1_700_000_000_000

describe("revert machine", () => {
  it("lists exactly these moves", () => {
    expect(revertMachine.moves()).toEqual([
      ["live", "undo_start"],
      ["live", "redo_start"],
      ["live", "nothing_to_redo"],
      ["live", "sync"],
      ["live", "clear"],
      ["live", "reset"],
      ["reverted", "undo_start"],
      ["reverted", "redo_start"],
      ["reverted", "sync"],
      ["reverted", "clear"],
      ["reverted", "reset"],
      ["reverting", "undone"],
      ["reverting", "fail"],
      ["reverting", "sync"],
      ["reverting", "clear"],
      ["reverting", "reset"],
      ["redoing", "redone"],
      ["redoing", "fail"],
      ["redoing", "nothing_to_redo"],
      ["redoing", "sync"],
      ["redoing", "clear"],
      ["redoing", "reset"],
    ])
  })

  it("undo goes live → reverting → reverted, and the boundary is read through it", () => {
    const reverting = revertMachine.transition(REVERT_LIVE, { type: "undo_start" })
    expect(isRevertBusy(reverting)).toBe(true)
    const reverted = revertMachine.transition(reverting, { type: "undone", boundary: T, keepsFiles: true, hidden: {} })
    expect(reverted).toEqual(revertedAt(T, true))
    expect(revertBoundaryTime(reverted)).toBe(T)
    expect(revertKeepsFiles(reverted)).toBe(true)
  })

  it("keeps the earlier boundary in force while a second undo or a redo is out", () => {
    const redoing = revertMachine.transition(revertedAt(T), { type: "redo_start" })
    expect(revertBoundaryTime(redoing)).toBe(T)
    expect(revertMachine.transition(redoing, { type: "fail" })).toEqual(revertedAt(T))
  })

  it("cannot start an undo or redo while one is out", () => {
    const reverting = revertMachine.transition(REVERT_LIVE, { type: "undo_start" })
    expect(revertMachine.can(reverting, { type: "undo_start" })).toBe(false)
    expect(revertMachine.can(reverting, { type: "redo_start" })).toBe(false)
    expect(() => revertMachine.transition(reverting, { type: "redo_start" })).toThrow(IllegalTransition)
  })

  it("a redo with nothing after it ends live; one with more stays reverted", () => {
    const redoing = revertMachine.transition(revertedAt(T), { type: "redo_start" })
    expect(revertMachine.transition(redoing, { type: "redone", boundary: null, keepsFiles: false, hidden: {} })).toEqual(REVERT_LIVE)
    expect(revertMachine.transition(redoing, { type: "redone", boundary: T + 5, keepsFiles: false, hidden: {} })).toEqual(revertedAt(T + 5))
    expect(revertMachine.transition(redoing, { type: "nothing_to_redo" })).toEqual(REVERT_LIVE)
  })

  it("a page read meanwhile becomes the place a failure returns to", () => {
    const reverting = revertMachine.transition(REVERT_LIVE, { type: "undo_start" })
    const synced = revertMachine.transition(reverting, { type: "sync", boundary: T, keepsFiles: false, hidden: {} })
    expect(revertMachine.transition(synced, { type: "fail" })).toEqual(revertedAt(T))
  })

  it("a send meanwhile makes the undone messages permanent but the undo still lands", () => {
    const reverting = revertMachine.transition(revertedAt(T), { type: "undo_start" })
    const cleared = revertMachine.transition(reverting, { type: "clear" })
    expect(revertBoundaryTime(cleared)).toBeNull()
    expect(revertMachine.transition(cleared, { type: "undone", boundary: T + 9, keepsFiles: false, hidden: {} })).toEqual(revertedAt(T + 9))
  })

  it("a send, a compaction or a switch clears the boundary", () => {
    expect(revertMachine.transition(revertedAt(T), { type: "clear" })).toEqual(REVERT_LIVE)
    expect(revertMachine.transition(revertedAt(T), { type: "reset" })).toEqual(REVERT_LIVE)
  })
})

const user = (id: string, content: string): ContentBlock => ({ id, type: "user", content })
const reply = (id: string): ContentBlock => ({ id, type: "text", content: `reply ${id}` })

describe("the hidden tail", () => {
  it("is part of the reverted state, per stream, and live has none", () => {
    const hidden = { lead: [user("u2", "second"), reply("a2")], worker: [reply("w1")] }
    const reverted = revertMachine.transition(
      revertMachine.transition(REVERT_LIVE, { type: "undo_start" }),
      { type: "undone", boundary: T, keepsFiles: false, hidden },
    )
    expect(hiddenTail(reverted, "lead").map((b) => b.id)).toEqual(["u2", "a2"])
    expect(hiddenTail(reverted, "worker").map((b) => b.id)).toEqual(["w1"])
    expect(hiddenTail(reverted, "nobody")).toEqual([])
    expect(hiddenTail(REVERT_LIVE, "lead")).toEqual([])
  })

  it("stays readable while a second undo or a redo is out, and a failure keeps it", () => {
    const state = revertedAt(T, false, { lead: [user("u2", "second")] })
    const redoing = revertMachine.transition(state, { type: "redo_start" })
    expect(hiddenTail(redoing, "lead").map((b) => b.id)).toEqual(["u2"])
    expect(revertMachine.transition(redoing, { type: "fail" })).toEqual(state)
  })

  it("a redo of everything, a send or a switch leaves no tail", () => {
    const state = revertedAt(T, false, { lead: [user("u2", "second")] })
    const redoing = revertMachine.transition(state, { type: "redo_start" })
    const done = revertMachine.transition(redoing, { type: "redone", boundary: null, keepsFiles: false, hidden: { lead: [] } })
    expect(done).toEqual(REVERT_LIVE)
    expect(revertMachine.transition(state, { type: "clear" })).toEqual(REVERT_LIVE)
    expect(hiddenTail(revertMachine.transition(state, { type: "reset" }), "lead")).toEqual([])
  })

  it("a page that hides rows by id alone is still reverted, though it names no time", () => {
    const synced = revertMachine.transition(REVERT_LIVE, { type: "sync", boundary: null, keepsFiles: false, hidden: { lead: [user("u2", "second")] } })
    expect(synced.kind).toBe("reverted")
    expect(revertMachine.transition(REVERT_LIVE, { type: "sync", boundary: null, keepsFiles: false, hidden: { lead: [] } })).toEqual(REVERT_LIVE)
  })

  it("derives the count and the notice from the tail, counting prompts and compactions only", () => {
    const state = revertedAt(T, false, {
      lead: [user("u2", "second"), reply("a2"), { id: "c1", type: "compaction", content: "" }, user("u3", "  ")],
    })
    expect(revertedCountOf(state, "lead")).toBe(3)
    expect(revertedMessagesOf(state, "lead")).toEqual([
      { role: "user", content: "second" },
      { role: "user", content: "Earlier messages summarized" },
    ])
    expect(revertedCountOf(REVERT_LIVE, "lead")).toBe(0)
    // Stable between calls, so a selector over it does not re-render.
    expect(revertedMessagesOf(state, "lead")).toBe(revertedMessagesOf(state, "lead"))
    expect(revertedMessagesOf(REVERT_LIVE, "lead")).toBe(revertedMessagesOf(REVERT_LIVE, "other"))
  })
})

describe("undo and redo in the store", () => {
  beforeEach(() => {
    postAgentCommand.mockReset()
    useAgentStore.setState({
      agentStreams: {},
      leadName: "lead",
      agentNames: ["lead"],
      sessionId: "session-1",
      sessionRun: runOf(false),
      revertState: REVERT_LIVE,
      failureSlots: NO_FAILURES,
      pendingDraft: null,
      _workspace: "/repo",
      _sessionGeneration: 0,
      cacheInvalidations: [],
    })
  })

  it("a second undo or redo while one runs sends nothing", async () => {
    let reply!: (r: AgentCommandResponse) => void
    postAgentCommand.mockImplementation(() => new Promise((resolve) => { reply = resolve }))
    const first = useAgentStore.getState().undoAgent()
    expect(isRevertBusy(useAgentStore.getState().revertState)).toBe(true)

    expect(await useAgentStore.getState().undoAgent()).toBeUndefined()
    expect(await useAgentStore.getState().redoAgent()).toBeUndefined()
    expect(await useAgentStore.getState().redoAllAgent()).toBeUndefined()
    expect(postAgentCommand).toHaveBeenCalledTimes(1)

    reply({ status: "accepted", session_id: "session-1", command: "undo" })
    await first
    expect(isRevertBusy(useAgentStore.getState().revertState)).toBe(false)
  })

  it("a failed undo returns to where it started", async () => {
    useAgentStore.setState({ revertState: revertedAt(T) })
    postAgentCommand.mockImplementation(async () => { throw new Error("boom") })
    await useAgentStore.getState().undoAgent()
    expect(useAgentStore.getState().revertState).toEqual(revertedAt(T))
  })

  it("an undo moves the blocks after the boundary into the state, and a redo of everything brings them back", async () => {
    const at = (sec: number) => new Date(T + sec * 1000)
    useAgentStore.setState({
      agentStreams: {
        lead: {
          blocks: [
            { id: "u1", type: "user", content: "first", timestamp: at(0) },
            { id: "a1", type: "text", content: "r1", timestamp: at(1) },
            { id: "u2", type: "user", content: "second", timestamp: at(2) },
            { id: "a2", type: "text", content: "r2", timestamp: at(3) },
          ],
          currentBlocks: [], currentText: "", currentThinking: "", status: "idle", model: null, lastError: null,
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 },
        },
      },
    })
    postAgentCommand.mockImplementation(async () => ({
      status: "accepted", session_id: "session-1", command: "undo",
      message: { id: "u2", role: "user", content: "second", reasoning_content: null, tool_calls: null, tool_call_id: null, name: null, extra: null, created_at: at(2).toISOString(), attachments: null },
    }))
    await useAgentStore.getState().undoAgent()

    const state = useAgentStore.getState()
    expect(state.agentStreams.lead.blocks.map((b) => b.id)).toEqual(["u1", "a1"])
    expect(hiddenTail(state.revertState, "lead").map((b) => b.id)).toEqual(["u2", "a2"])
    expect(revertedCountOf(state.revertState, "lead")).toBe(1)

    postAgentCommand.mockImplementation(async () => ({ status: "accepted", session_id: "session-1", command: "redo-all" }))
    await useAgentStore.getState().redoAllAgent()
    const after = useAgentStore.getState()
    expect(after.agentStreams.lead.blocks.map((b) => b.id)).toEqual(["u1", "a1", "u2", "a2"])
    expect(after.revertState).toEqual(REVERT_LIVE)
  })

  it("an undo that lands records the boundary the server named", async () => {
    postAgentCommand.mockImplementation(async () => ({
      status: "accepted", session_id: "session-1", command: "undo", keep_files: true,
      message: { id: "m1", role: "user", content: "x", reasoning_content: null, tool_calls: null, tool_call_id: null, name: null, extra: null, created_at: new Date(T).toISOString(), attachments: null },
    }))
    await useAgentStore.getState().undoAgent()
    expect(useAgentStore.getState().revertState).toEqual(revertedAt(T, true))
  })
})
