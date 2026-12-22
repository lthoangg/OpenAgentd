/**
 * The session run machine (``stores/useAgentStore/run-state.ts``): its table,
 * the moves it refuses, the snapshot verdict, and that the live stream and a
 * reload agree on how a turn with an open question stands.
 *
 * Mocks the API client through ./async-fixture; see there for why.
 */
import { describe, it, expect, beforeEach } from "bun:test"
import { makeStream, mockSessionHistory, resetAsyncStore } from "./async-fixture"
import { useAgentStore } from "@/stores/useAgentStore"
import { IllegalTransition } from "@/utils/machine"
import { openQuestion } from "@/stores/useAgentStore/question-state"
import { RUN_IDLE, canRequestStop, isAwaitingRestartOutput, isRunLive, reconcileSnapshot, runMachine, runOf, runSince, stopPhase, type SnapshotInput } from "@/stores/useAgentStore/run-state"

beforeEach(resetAsyncStore)

describe("session run machine", () => {
  it("lists exactly these moves", () => {
    expect(runMachine.moves()).toEqual([
      ["idle", "start"],
      ["idle", "report"],
      ["idle", "snapshot"],
      ["idle", "mark_turn"],
      ["idle", "restart"],
      ["idle", "end"],
      ["idle", "row_unmarked"],
      ["idle", "stop_failed"],
      ["idle", "stop_settled"],
      ["idle", "reset"],
      ["running", "start"],
      ["running", "report"],
      ["running", "snapshot"],
      ["running", "mark_turn"],
      ["running", "restart"],
      ["running", "end"],
      ["running", "row_marked"],
      ["running", "row_unmarked"],
      ["running", "stop_requested"],
      ["running", "stop_failed"],
      ["running", "stop_settled"],
      ["running", "reset"],
    ])
  })

  it("refuses to mark the sidebar row of a session that runs nothing", () => {
    expect(() => runMachine.transition(RUN_IDLE, { type: "row_marked" })).toThrow(IllegalTransition)
  })

  it("starts a turn the client began, and keeps it until no agent is live", () => {
    const started = runMachine.transition(RUN_IDLE, { type: "start" })
    expect(isRunLive(started)).toBe(true)
    expect(isRunLive(runMachine.transition(started, { type: "report", live: true }))).toBe(true)
    expect(runMachine.transition(started, { type: "report", live: false })).toEqual(RUN_IDLE)
  })

  it("forgets the row mark when the turn ends, so the next turn patches the row again", () => {
    const marked = runMachine.transition(runOf(true), { type: "row_marked" })
    expect(marked).toEqual({ kind: "running", rowMarked: true, stop: { kind: "none" }, since: null, restart: null })
    const ended = runMachine.transition(marked, { type: "end" })
    expect(runMachine.transition(ended, { type: "start" })).toEqual({ kind: "running", rowMarked: false, stop: { kind: "none" }, since: null, restart: null })
  })
})

describe("session run machine: since and restart", () => {
  it("knows no turn start until one is marked, and a mark moves or clears it", () => {
    const started = runMachine.transition(RUN_IDLE, { type: "start" })
    expect(runSince(started)).toBeNull()
    const marked = runMachine.transition(started, { type: "mark_turn", at: 1_000 })
    expect(runSince(marked)).toBe(1_000)
    expect(runSince(runMachine.transition(marked, { type: "mark_turn", at: 2_000 }))).toBe(2_000)
    expect(runSince(runMachine.transition(marked, { type: "mark_turn", at: null }))).toBeNull()
  })

  it("keeps the turn start across a report, a snapshot and a start that find the turn live", () => {
    let run = runOf(true, 500)
    run = runMachine.transition(run, { type: "report", live: true })
    run = runMachine.transition(run, { type: "snapshot", live: true })
    run = runMachine.transition(run, { type: "start" })
    expect(runSince(run)).toBe(500)
  })

  it("loses the turn start with the run", () => {
    const ended = runMachine.transition(runOf(true, 500), { type: "report", live: false })
    expect(ended).toEqual(RUN_IDLE)
    expect(runSince(runMachine.transition(ended, { type: "start" }))).toBeNull()
  })

  it("lets a frame or a rollback with no run live mark nothing", () => {
    expect(runMachine.transition(RUN_IDLE, { type: "mark_turn", at: 1 })).toBe(RUN_IDLE)
    expect(runMachine.transition(RUN_IDLE, { type: "restart", atBlocks: 2 })).toBe(RUN_IDLE)
  })

  it("marks the turn at its first frame of text, clears it at done, and lets a frame with no run live leave the run idle", () => {
    useAgentStore.setState({ leadName: "lead", agentStreams: { lead: makeStream({ status: "working" }) as never }, sessionRun: runOf(true) })
    expect(runSince(useAgentStore.getState().sessionRun)).toBeNull()
    useAgentStore.getState()._handleSSEEvent("message", { agent: "lead", text: "hi" })
    expect(runSince(useAgentStore.getState().sessionRun)).not.toBeNull()
    useAgentStore.getState()._handleSSEEvent("done", {})
    expect(useAgentStore.getState().sessionRun).toEqual(RUN_IDLE)

    useAgentStore.getState()._handleSSEEvent("message", { agent: "lead", text: "late" })
    expect(useAgentStore.getState().sessionRun).toEqual(RUN_IDLE)
  })

  it("keeps a lead waiting on an answer live after done, with no turn running", () => {
    useAgentStore.setState({ leadName: "lead", agentStreams: { lead: makeStream({ status: "waiting_input" }) as never }, sessionRun: runOf(true, 100) })
    useAgentStore.getState()._handleSSEEvent("question_asked", {
      question_id: "q-1",
      session_id: "s1",
      tool_call_id: "call-1",
      questions: [{ question: "Which one?", header: "Pick", options: [] }],
    })
    useAgentStore.getState()._handleSSEEvent("done", {})
    expect(isRunLive(useAgentStore.getState().sessionRun)).toBe(true)
    expect(runSince(useAgentStore.getState().sessionRun)).toBeNull()
  })

  it("derives the restart dots from the mark, the lead's status and its live blocks", () => {
    const lead = (status: "working" | "waiting_input", blocks: number) => ({
      leadName: "lead",
      agentStreams: { lead: makeStream({ status, currentBlocks: Array.from({ length: blocks }, (_, i) => ({ id: `b${i}`, type: "text", content: "x" })) }) as never },
    })
    const restarted = runMachine.transition(runOf(true), { type: "restart", atBlocks: 2 })
    expect(isAwaitingRestartOutput({ sessionRun: restarted, ...lead("working", 2) })).toBe(true)
    expect(isAwaitingRestartOutput({ sessionRun: restarted, ...lead("working", 3) })).toBe(false)
    expect(isAwaitingRestartOutput({ sessionRun: restarted, ...lead("waiting_input", 2) })).toBe(false)
    expect(isAwaitingRestartOutput({ sessionRun: runOf(true), ...lead("working", 0) })).toBe(false)
    expect(isAwaitingRestartOutput({ sessionRun: runMachine.transition(restarted, { type: "end" }), ...lead("working", 2) })).toBe(false)
  })
})

describe("session run machine: stop", () => {
  it("goes none, interrupting, then back to none when the turn still runs", () => {
    let run = runMachine.transition(runOf(true), { type: "stop_requested" })
    expect(stopPhase(run)).toBe("interrupting")
    expect(canRequestStop(run)).toBe(false)
    run = runMachine.transition(run, { type: "stop_settled" })
    expect(stopPhase(run)).toBe("none")
    expect(canRequestStop(run)).toBe(true)
  })

  it("keeps interrupting on a second request", () => {
    const interrupting = runMachine.transition(runOf(true), { type: "stop_requested" })
    expect(runMachine.transition(interrupting, { type: "stop_requested" })).toBe(interrupting)
  })

  it("keeps the failure until another stop or a new turn", () => {
    const failed = runMachine.transition(runOf(true), { type: "stop_failed", message: "offline" })
    expect(failed).toMatchObject({ kind: "running", stop: { kind: "failed", message: "offline" } })
    expect(canRequestStop(failed)).toBe(true)
    expect(stopPhase(runMachine.transition(failed, { type: "start" }))).toBe("none")
    expect(stopPhase(runMachine.transition(failed, { type: "stop_requested" }))).toBe("interrupting")
  })

  it("keeps the stop phase across a row mark and a live report", () => {
    let run = runMachine.transition(runOf(true), { type: "stop_requested" })
    run = runMachine.transition(run, { type: "row_marked" })
    run = runMachine.transition(run, { type: "report", live: true })
    expect(run).toMatchObject({ rowMarked: true, stop: { kind: "interrupting" } })
  })

  it("ends with the turn: the interrupt is done once nothing runs", () => {
    const interrupting = runMachine.transition(runOf(true), { type: "stop_requested" })
    const idle = runMachine.transition(interrupting, { type: "snapshot", live: false })
    expect(idle).toEqual(RUN_IDLE)
    expect(canRequestStop(idle)).toBe(false)
    expect(runMachine.transition(idle, { type: "stop_failed", message: "late" })).toBe(idle)
  })

  it("refuses a stop request when nothing runs", () => {
    expect(runMachine.can(RUN_IDLE, { type: "stop_requested" })).toBe(false)
    expect(() => runMachine.transition(RUN_IDLE, { type: "stop_requested" })).toThrow(IllegalTransition)
  })
})

describe("reconcileSnapshot", () => {
  const base: SnapshotInput = {
    leadRunning: false,
    awaitingAnswer: false,
    approvalOpen: false,
    leadKeepsLive: false,
    believedRunning: false,
    leadStatus: "idle",
  }

  it("takes the page's word when the client holds nothing newer", () => {
    expect(reconcileSnapshot({ ...base, leadRunning: true })).toEqual({
      run: { type: "snapshot", live: true },
      leadStatus: "working",
      row: "running",
    })
  })

  it("keeps a turn with an open question live and the lead waiting, even when the stream forgot the turn", () => {
    expect(reconcileSnapshot({ ...base, awaitingAnswer: true })).toEqual({
      run: { type: "snapshot", live: true },
      leadStatus: "waiting_input",
      row: null,
    })
  })

  it("leaves the row alone while an approval waits: the turn runs and the lead works on", () => {
    expect(reconcileSnapshot({ ...base, leadRunning: true, approvalOpen: true })).toEqual({
      run: { type: "snapshot", live: true },
      leadStatus: "working",
      row: null,
    })
  })

  it("clears the row of a turn the client took for running when the page says it ended", () => {
    expect(reconcileSnapshot({ ...base, believedRunning: true }).row).toBe("stopped")
  })

  it("leaves newer live content alone, except to show the lead working when both sides say it runs", () => {
    const live = { ...base, leadKeepsLive: true, leadRunning: true }
    expect(reconcileSnapshot({ ...live, believedRunning: true })).toEqual({ run: null, leadStatus: "working", row: "running" })
    // The client saw the turn end (a `done` during the fetch): the live frames win.
    expect(reconcileSnapshot({ ...live, believedRunning: false })).toEqual({ run: null, leadStatus: null, row: "running" })
    // A lead that failed or parked since the page was read is newer than the page.
    expect(reconcileSnapshot({ ...live, believedRunning: true, leadStatus: "error" }).leadStatus).toBeNull()
  })
})

describe("done with a question still open", () => {
  const question = {
    question_id: "q-1",
    session_id: "session-a",
    tool_call_id: "call-1",
    questions: [{ question: "Which one?", header: "Pick", options: [{ label: "A" }, { label: "B" }] }],
  }

  function stateOf() {
    const s = useAgentStore.getState()
    return { lead: s.agentStreams.lead?.status, live: isRunLive(s.sessionRun), question: openQuestion(s)?.id ?? null }
  }

  it("keeps the lead waiting for the answer and the turn live", () => {
    useAgentStore.setState({ sessionId: "session-a", leadName: "lead", agentStreams: { lead: makeStream({ status: "working" as const }) } })
    const send = useAgentStore.getState()._handleSSEEvent
    send("agent_status", { agent: "lead", status: "working" })
    send("question_asked", question)
    send("agent_status", { agent: "lead", status: "waiting_input" })
    useAgentStore.getState()._drainCacheInvalidations()

    send("done", {})

    expect(stateOf()).toEqual({ lead: "waiting_input", live: true, question: "q-1" })
    // The sidebar row keeps its needs-input mark: no "stopped running" patch.
    expect(useAgentStore.getState()._drainCacheInvalidations()).not.toContainEqual({ kind: "session_running", sessionId: "session-a", running: false })
  })

  for (const running of [true, false]) {
    it(`reads the same after a reload (server running=${running})`, async () => {
      mockSessionHistory.mockImplementation(() =>
        Promise.resolve({
          lead: { id: "session-a", agent_name: "lead", title: null, created_at: null, updated_at: null, sub_sessions: [], messages: [], running },
          members: [],
          has_more: false,
          next_cursor: null,
          pending_question: { id: question.question_id, session_id: question.session_id, tool_call_id: question.tool_call_id, questions: question.questions },
        }),
      )

      await useAgentStore.getState().loadSession("session-a")

      expect(stateOf()).toEqual({ lead: "waiting_input", live: true, question: "q-1" })
    })
  }
})
