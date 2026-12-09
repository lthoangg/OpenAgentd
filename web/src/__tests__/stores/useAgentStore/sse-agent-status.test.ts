/**
 * The `error` stream event.
 *
 * Mocks the API client through ./async-fixture; see there for why.
 */
import { describe, it, expect, beforeEach } from "bun:test"
import { makeStream, resetAsyncStore } from "./async-fixture"
import { useAgentStore } from "@/stores/useAgentStore"
import { runOf, isRunLive, isLeadWorking } from '@/stores/useAgentStore/run-state'
import { failureOf } from '@/stores/useAgentStore/failure-state'

beforeEach(resetAsyncStore)

// ── _handleSSEEvent: error ────────────────────────────────────────────────────

describe("_handleSSEEvent: error", () => {
  it("sets error message on the store", () => {
    useAgentStore.getState()._handleSSEEvent("error", { message: "Something went wrong" })
    expect(failureOf(useAgentStore.getState(), 'stream')).toBe("Something went wrong")
  })

  it("sets isAgentWorking to false", () => {
    useAgentStore.setState({ sessionRun: runOf(true) })
    useAgentStore.getState()._handleSSEEvent("error", { message: "fail" })
    expect(isRunLive(useAgentStore.getState().sessionRun)).toBe(false)
  })

  it("leaves the streams alone when no lead is known", () => {
    useAgentStore.setState({
      agentStreams: { lead: makeStream({ status: "working" as const }) },
    })
    useAgentStore.getState()._handleSSEEvent("error", { message: "fail" })
    expect(useAgentStore.getState().agentStreams["lead"].status).toBe("working")
  })

  // The run ends with the error; a lead that still read ``working`` made the
  // next send steer a turn that was over.
  it("ends the lead's working status in the same move as the run", () => {
    useAgentStore.setState({
      leadName: "lead",
      sessionRun: runOf(true),
      agentStreams: { lead: makeStream({ status: "working" as const }) },
    })

    useAgentStore.getState()._handleSSEEvent("error", { message: "fail" })

    const s = useAgentStore.getState()
    expect(isRunLive(s.sessionRun)).toBe(false)
    expect(s.agentStreams.lead.status).toBe("error")
    expect(isLeadWorking(s)).toBe(false)
  })

  it("leaves an idle lead idle", () => {
    useAgentStore.setState({
      leadName: "lead",
      sessionRun: runOf(true),
      agentStreams: { lead: makeStream({ status: "idle" as const }) },
    })
    useAgentStore.getState()._handleSSEEvent("error", { message: "fail" })
    expect(useAgentStore.getState().agentStreams.lead.status).toBe("idle")
  })
})

describe("isLeadWorking", () => {
  const lead = (status: "working" | "idle" | "waiting_input") => ({ lead: makeStream({ status }) })

  it("needs both a live run and a lead the server reports working", () => {
    const state = (live: boolean, status: "working" | "idle" | "waiting_input") =>
      ({ leadName: "lead", sessionRun: runOf(live), agentStreams: lead(status) }) as Parameters<typeof isLeadWorking>[0]
    expect(isLeadWorking(state(true, "working"))).toBe(true)
    expect(isLeadWorking(state(false, "working"))).toBe(false)
    expect(isLeadWorking(state(true, "idle"))).toBe(false)
    expect(isLeadWorking(state(true, "waiting_input"))).toBe(false)
  })

  it("reads the default lead before the store knows its name", () => {
    const s = { leadName: null, sessionRun: runOf(true), agentStreams: { openagentd: makeStream({ status: "working" as const }) } } as Parameters<typeof isLeadWorking>[0]
    expect(isLeadWorking(s)).toBe(true)
  })
})

describe("_handleSSEEvent: agent_status with a state this client does not know", () => {
  // An older server may still send waiting_lead: it must not crash or move the run.
  it("leaves the stream and the run as they were", () => {
    useAgentStore.setState({ leadName: "scout", sessionRun: runOf(true), agentStreams: { scout: makeStream({ status: "working" as const }) } })
    useAgentStore.getState()._handleSSEEvent("agent_status", { agent: "scout", status: "waiting_lead" })
    expect(useAgentStore.getState().agentStreams["scout"].status).toBe("working")
    expect(isRunLive(useAgentStore.getState().sessionRun)).toBe(true)
  })

  it("still reads a session suspended on a question as waiting_input", () => {
    useAgentStore.setState({ leadName: "scout", sessionRun: runOf(true), agentStreams: { scout: makeStream({ status: "working" as const }) } })
    useAgentStore.getState()._handleSSEEvent("agent_status", { agent: "scout", status: "waiting_input" })
    expect(useAgentStore.getState().agentStreams["scout"].status).toBe("waiting_input")
  })
})

// An agent's error belongs to its error status: a later failure must not
// show the message of an earlier one.
describe("an agent's error and its status", () => {
  it("says the error the turn stopped on, not one from an earlier turn", () => {
    useAgentStore.setState({ leadName: "lead", agentStreams: { lead: makeStream({ status: "idle" as const }) } })
    const send = useAgentStore.getState()._handleSSEEvent
    send("agent_status", { agent: "lead", status: "error", metadata: { message: "first failure" } })
    send("agent_status", { agent: "lead", status: "working" })
    send("agent_status", { agent: "lead", status: "idle" })
    expect(useAgentStore.getState().agentStreams.lead.lastError).toBeNull()

    useAgentStore.setState({ sessionRun: runOf(true) })
    send("agent_status", { agent: "lead", status: "working" })
    send("error", { message: "second failure" })

    const lead = useAgentStore.getState().agentStreams.lead
    expect(lead.status).toBe("error")
    expect(lead.lastError).toBe("second failure")
  })
})
