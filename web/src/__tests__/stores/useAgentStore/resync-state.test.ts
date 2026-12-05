/**
 * The stream resync machine (``stores/useAgentStore/resync-state.ts``): its
 * table, and the store refusing a second resync while one runs.
 *
 * Mocks the API client through ./async-fixture; see there for why.
 */
import { describe, it, expect, beforeEach } from "bun:test"
import { mockSessionHistory, mockTeamStream, resetAsyncStore } from "./async-fixture"
import { useAgentStore } from "@/stores/useAgentStore"
import { IllegalTransition } from "@/utils/machine"
import { RESYNC_IDLE, isResyncing, resyncMachine, type QuestionWatch } from "@/stores/useAgentStore/resync-state"
import { runOf } from "@/stores/useAgentStore/run-state"

beforeEach(resetAsyncStore)

const watch = (questionId: string): QuestionWatch => ({ questionId, timer: 0 as unknown as QuestionWatch["timer"] })

describe("stream resync machine", () => {
  it("lists exactly these moves", () => {
    expect(resyncMachine.moves()).toEqual([
      ["idle", "resync_start"],
      ["idle", "resync_end"],
      ["idle", "expect_question"],
      ["idle", "question_done"],
      ["idle", "reset"],
      ["resyncing", "resync_start"],
      ["resyncing", "resync_end"],
      ["resyncing", "expect_question"],
      ["resyncing", "question_done"],
      ["resyncing", "reset"],
    ])
  })

  it("runs one resync: idle, resyncing, idle", () => {
    const running = resyncMachine.transition(RESYNC_IDLE, { type: "resync_start", sessionId: "s1" })
    expect(running).toEqual({ kind: "resyncing", sessionId: "s1", question: null })
    expect(resyncMachine.transition(running, { type: "resync_end", sessionId: "s1" })).toEqual(RESYNC_IDLE)
  })

  it("ignores the end of a resync another session superseded", () => {
    let state = resyncMachine.transition(RESYNC_IDLE, { type: "resync_start", sessionId: "s1" })
    state = resyncMachine.transition(state, { type: "resync_start", sessionId: "s2" })
    expect(resyncMachine.transition(state, { type: "resync_end", sessionId: "s1" })).toBe(state)
    expect(resyncMachine.transition(state, { type: "resync_end", sessionId: "s2" }).kind).toBe("idle")
  })

  it("holds the question watch across a resync, and replaces it by the next one", () => {
    let state = resyncMachine.transition(RESYNC_IDLE, { type: "expect_question", watch: watch("q-1") })
    state = resyncMachine.transition(state, { type: "resync_start", sessionId: "s1" })
    expect(state).toMatchObject({ kind: "resyncing", question: { questionId: "q-1" } })
    state = resyncMachine.transition(state, { type: "expect_question", watch: watch("q-2") })
    expect(state).toMatchObject({ question: { questionId: "q-2" } })
    state = resyncMachine.transition(state, { type: "question_done" })
    expect(state).toEqual({ kind: "resyncing", sessionId: "s1", question: null })
  })

  it("refuses an event it does not know", () => {
    expect(() => resyncMachine.transition(RESYNC_IDLE, { type: "teleport" } as never)).toThrow(IllegalTransition)
  })

  it("does not start a second resync while one runs", async () => {
    let finish!: () => void
    mockSessionHistory.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ lead: { id: "l", agent_name: "lead", title: null, created_at: null, updated_at: null, sub_sessions: [], messages: [] }, members: [], has_more: false, next_cursor: null })
    }))
    useAgentStore.setState({ sessionId: "s1", _workspace: "/w", sessionRun: runOf(false), _sessionGeneration: 1 })

    const first = useAgentStore.getState().resyncStream("quiet")
    expect(isResyncing(useAgentStore.getState(), "s1")).toBe(true)
    await useAgentStore.getState().resyncStream("quiet again")
    expect(mockSessionHistory).toHaveBeenCalledTimes(1)
    expect(useAgentStore.getState()._silentStreamAttempts).toBe(1)

    finish()
    await first
    expect(useAgentStore.getState().streamResync.kind).toBe("idle")
    expect(mockTeamStream).not.toHaveBeenCalled()
  })

  it("forgets a resync and its question wait when another session opens", async () => {
    let finish!: () => void
    mockSessionHistory.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ lead: { id: "l", agent_name: "lead", title: null, created_at: null, updated_at: null, sub_sessions: [], messages: [] }, members: [], has_more: false, next_cursor: null })
    }))
    useAgentStore.setState({ sessionId: "A", _workspace: "/w", sessionRun: runOf(false), _sessionGeneration: 1 })
    const first = useAgentStore.getState().resyncStream("quiet")
    useAgentStore.getState().expectQuestion("q-1")
    expect(isResyncing(useAgentStore.getState(), "A")).toBe(true)
    expect(useAgentStore.getState().streamResync.question?.questionId).toBe("q-1")

    useAgentStore.getState().beginResolvedSession("B", { workspace: "/w" })

    expect(isResyncing(useAgentStore.getState(), "A")).toBe(false)
    expect(useAgentStore.getState().streamResync).toEqual(RESYNC_IDLE)
    finish()
    await first
    expect(useAgentStore.getState().streamResync).toEqual(RESYNC_IDLE)
    // B may resync at once.
    expect(isResyncing(useAgentStore.getState(), "B")).toBe(false)
  })

  it("ends the resync when the reload fails", async () => {
    mockSessionHistory.mockImplementationOnce(() => Promise.reject(new Error("offline")))
    useAgentStore.setState({ sessionId: "s1", _workspace: "/w", _sessionGeneration: 1 })
    await useAgentStore.getState().resyncStream("quiet").catch(() => {})
    expect(useAgentStore.getState().streamResync.kind).toBe("idle")
  })
})
