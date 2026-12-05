/**
 * The mode-switch machine (``stores/useAgentStore/mode-switch-state.ts``):
 * its table, and the store applying only the newest reply.
 */
import { beforeEach, describe, expect, it, mock } from "bun:test"
import { IllegalTransition } from "@/utils/machine"
import {
  MODE_SETTLED,
  isModeSwitching,
  modeSwitchMachine,
} from "@/stores/useAgentStore/mode-switch-state"
import { runOf } from "@/stores/useAgentStore/run-state"
import { NO_FAILURES, failureOf } from '@/stores/useAgentStore/failure-state'

const updateSessionInteractionMode = mock(async (..._args: unknown[]): Promise<unknown> => ({}))
mock.module("@/api/client", () => ({
  cancelQueuedMessage: mock(async () => {}),
  postAgentChat: mock(async () => ({})),
  postAgentCommand: mock(async () => ({})),
  updateSessionInteractionMode,
  updateSessionRunSettings: mock(async () => { throw new Error("not used") }),
  sessionHistory: mock(async () => { throw new Error("not used") }),
  sessionHistorySince: mock(async () => { throw new Error("not used") }),
  agentStatus: mock(async () => { throw new Error("not used") }),
  agentStream: mock(() => {}),
}))
const { useAgentStore } = await import("@/stores/useAgentStore")

describe("mode switch machine", () => {
  it("lists exactly these moves", () => {
    expect(modeSwitchMachine.moves()).toEqual([
      ["settled", "request"],
      ["settled", "reply"],
      ["settled", "fail"],
      ["settled", "reset"],
      ["switching", "request"],
      ["switching", "reply"],
      ["switching", "fail"],
      ["switching", "reset"],
    ])
  })

  it("a reply for the newest request settles; an older one changes nothing", () => {
    const first = modeSwitchMachine.transition(MODE_SETTLED, { type: "request", mode: "plan" })
    const second = modeSwitchMachine.transition(first, { type: "request", mode: "code" })
    expect(second).toEqual({ kind: "switching", seq: 2, mode: "code" })
    expect(modeSwitchMachine.transition(second, { type: "reply", seq: 1 })).toBe(second)
    expect(modeSwitchMachine.transition(second, { type: "fail", seq: 1 })).toBe(second)
    expect(modeSwitchMachine.transition(second, { type: "reply", seq: 2 })).toEqual({ kind: "settled", seq: 2 })
  })

  it("a reply that arrives after a reset is stale", () => {
    const switching = modeSwitchMachine.transition(MODE_SETTLED, { type: "request", mode: "plan" })
    const reset = modeSwitchMachine.transition(switching, { type: "reset" })
    expect(isModeSwitching(reset)).toBe(false)
    expect(modeSwitchMachine.transition(reset, { type: "reply", seq: 1 })).toBe(reset)
    expect(modeSwitchMachine.transition(reset, { type: "fail", seq: 1 })).toBe(reset)
  })

  it("refuses an event it does not know", () => {
    expect(() => modeSwitchMachine.transition(MODE_SETTLED, { type: "teleport" } as never)).toThrow(IllegalTransition)
  })
})

describe("setSessionInteractionMode", () => {
  beforeEach(() => {
    updateSessionInteractionMode.mockReset()
    useAgentStore.setState({
      sessionId: "session-1",
      sessionInteractionMode: "code",
      sessionPendingInteractionMode: null,
      sessionRun: runOf(false),
      modeSwitch: MODE_SETTLED,
      failureSlots: NO_FAILURES,
    })
  })

  it("is switching from the request until the reply", async () => {
    let reply!: (value: unknown) => void
    updateSessionInteractionMode.mockImplementation(() => new Promise((resolve) => { reply = resolve }))
    const switching = useAgentStore.getState().setSessionInteractionMode("plan")
    expect(isModeSwitching(useAgentStore.getState().modeSwitch)).toBe(true)
    reply({ id: "session-1", interaction_mode: "plan", running: false })
    expect(await switching).toBe(true)
    expect(isModeSwitching(useAgentStore.getState().modeSwitch)).toBe(false)
    expect(useAgentStore.getState().sessionInteractionMode).toBe("plan")
  })

  it("applies only the newest response when an older one arrives last", async () => {
    const replies: Array<(value: unknown) => void> = []
    updateSessionInteractionMode.mockImplementation(() => new Promise((resolve) => { replies.push(resolve) }))
    const a = useAgentStore.getState().setSessionInteractionMode("plan")
    // A ``interaction_mode`` frame lands the first switch before its reply, then the user switches back.
    useAgentStore.setState({ sessionInteractionMode: "plan" })
    const b = useAgentStore.getState().setSessionInteractionMode("code")
    expect(replies.length).toBe(2)
    replies[1]({ id: "session-1", interaction_mode: "code", running: false })
    await b
    replies[0]({ id: "session-1", interaction_mode: "plan", running: false })
    await a
    expect(useAgentStore.getState().sessionInteractionMode).toBe("code")
    expect(isModeSwitching(useAgentStore.getState().modeSwitch)).toBe(false)
  })

  it("an older failure does not report over a newer switch", async () => {
    const calls: Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> = []
    updateSessionInteractionMode.mockImplementation(() => new Promise((resolve, reject) => { calls.push({ resolve, reject }) }))
    const a = useAgentStore.getState().setSessionInteractionMode("plan")
    useAgentStore.setState({ sessionInteractionMode: "plan" })
    const b = useAgentStore.getState().setSessionInteractionMode("code")
    calls[0].reject(new Error("old failure"))
    expect(await a).toBe(false)
    expect(failureOf(useAgentStore.getState(), 'mode')).toBeNull()
    expect(isModeSwitching(useAgentStore.getState().modeSwitch)).toBe(true)
    calls[1].resolve({ id: "session-1", interaction_mode: "code", running: false })
    await b
  })

  it("leaving the session drops the reply and clears the busy state", async () => {
    let reply!: (value: unknown) => void
    updateSessionInteractionMode.mockImplementation(() => new Promise((resolve) => { reply = resolve }))
    const switching = useAgentStore.getState().setSessionInteractionMode("plan")
    useAgentStore.getState().newSession()
    expect(isModeSwitching(useAgentStore.getState().modeSwitch)).toBe(false)
    reply({ id: "session-1", interaction_mode: "plan", running: false })
    await switching
    expect(useAgentStore.getState().sessionInteractionMode).toBe("code")
  })
})
