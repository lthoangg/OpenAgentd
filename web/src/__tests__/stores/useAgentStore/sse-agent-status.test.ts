/**
 * The `error` stream event.
 *
 * Mocks the API client through ./async-fixture; see there for why.
 */
import { describe, it, expect, beforeEach } from "bun:test"
import { makeStream, resetAsyncStore } from "./async-fixture"
import { useAgentStore } from "@/stores/useAgentStore"
import { runOf, isRunLive } from '@/stores/useAgentStore/run-state'

beforeEach(resetAsyncStore)

// ── _handleSSEEvent: error ────────────────────────────────────────────────────

describe("_handleSSEEvent: error", () => {
  it("sets error message on the store", () => {
    useAgentStore.getState()._handleSSEEvent("error", { message: "Something went wrong" })
    expect(useAgentStore.getState().error).toBe("Something went wrong")
  })

  it("sets isAgentWorking to false", () => {
    useAgentStore.setState({ sessionRun: runOf(true) })
    useAgentStore.getState()._handleSSEEvent("error", { message: "fail" })
    expect(isRunLive(useAgentStore.getState().sessionRun)).toBe(false)
  })

  it("does not affect agentStreams", () => {
    useAgentStore.setState({
      agentStreams: { lead: makeStream({ status: "working" as const }) },
    })
    useAgentStore.getState()._handleSSEEvent("error", { message: "fail" })
    // agentStreams untouched by error event
    expect(useAgentStore.getState().agentStreams["lead"].status).toBe("working")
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
