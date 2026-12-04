/**
 * Session-stream events no other suite sends: what each one leaves in the
 * store, read through the store's own `_handleSSEEvent`.
 */
import { describe, it, expect, beforeEach } from "bun:test"
import { useAgentStore } from "@/stores/useAgentStore"
import { runOf, isRunLive } from '@/stores/useAgentStore/run-state'
import { NO_FAILURES } from '@/stores/useAgentStore/failure-state'

beforeEach(() => {
  useAgentStore.setState({
    agentStreams: {},
    leadName: null,
    agentNames: [],
    sessionId: "sid-1",
    sessionRun: runOf(true),
    failureSlots: NO_FAILURES,
    setupRequired: null,
    sessionInteractionMode: "code",
    sessionPendingInteractionMode: "plan",
    cacheInvalidations: [],
  })
})

describe("interaction_mode", () => {
  it("adopts a queued switch once it lands and clears the pending marker", () => {
    useAgentStore.getState()._handleSSEEvent("interaction_mode", { interaction_mode: "plan" })
    const s = useAgentStore.getState()
    expect(s.sessionInteractionMode).toBe("plan")
    expect(s.sessionPendingInteractionMode).toBeNull()
  })

  it("ignores a mode it does not know", () => {
    useAgentStore.getState()._handleSSEEvent("interaction_mode", { interaction_mode: "review" })
    const s = useAgentStore.getState()
    expect(s.sessionInteractionMode).toBe("code")
    expect(s.sessionPendingInteractionMode).toBe("plan")
  })
})

describe("agent_not_configured", () => {
  it("fails the agent, stops work, and asks for setup", () => {
    useAgentStore.getState()._handleSSEEvent("agent_not_configured", {
      agent: "lead",
      message: "No model is set",
      action: { type: "open_settings", tab: "models" },
    })
    const s = useAgentStore.getState()
    expect(s.agentStreams.lead.status).toBe("error")
    expect(s.agentStreams.lead.lastError).toBe("No model is set")
    expect(s.agentNames).toEqual(["lead"])
    expect(isRunLive(s.sessionRun)).toBe(false)
    expect(s.setupRequired).toEqual({
      agent: "lead",
      message: "No model is set",
      action: { type: "open_settings", tab: "models" },
    })
  })

  it("asks for setup with no action when the event names none", () => {
    useAgentStore.getState()._handleSSEEvent("agent_not_configured", { agent: "lead", message: "No model" })
    expect(useAgentStore.getState().setupRequired?.action).toEqual({})
  })
})

describe("the retired subagent events", () => {
  it("are ignored: no cache refresh is asked for", () => {
    useAgentStore.getState()._handleSSEEvent("subagent_spawned", { lead_session_id: "lead-9" })
    useAgentStore.getState()._handleSSEEvent("subagent_status", { lead_session_id: "lead-9" })
    expect(useAgentStore.getState().cacheInvalidations).toEqual([])
  })
})
