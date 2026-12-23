import { describe, it, expect, beforeEach } from "bun:test"
import { useAgentStore } from "@/stores/useAgentStore"
import { resetToolStore } from "@/__tests__/helpers/stores/tool-events"

/**
 * A reply cut midway is asked for again. ``reply_reset`` says how much the cut
 * attempt had sent, so the transcript keeps the new attempt only.
 */

const event = (type: string, data: Record<string, unknown>) =>
  useAgentStore.getState()._handleSSEEvent(type, { agent: "lead", ...data })
const reset = (data: Record<string, unknown>) =>
  event("reply_reset", { text_chars: 0, thinking_chars: 0, tool_call_ids: [], ...data })
const shown = () =>
  useAgentStore.getState().agentStreams.lead.currentBlocks.map((b) => [b.type, b.toolCallId ?? b.content])

describe("useAgentStore — reply_reset (a cut reply is retried)", () => {
  beforeEach(() => resetToolStore({ sessionId: "s1", leadName: "lead", agentNames: ["lead"] }))

  it("shows only the new attempt, under the retry notice", () => {
    event("thinking", { text: "hm" })
    event("message", { text: "par🙂" })
    event("message", { text: "tial" })
    event("provider_status", { status: "retrying", error_type: "StreamCut" })
    reset({ text_chars: 9, thinking_chars: 2 })
    event("message", { text: "whole" })
    expect(shown()).toEqual([["provider_status", ""], ["text", "whole"]])
  })

  it("drops a call the cut attempt had begun, and keeps the ones that ran", () => {
    event("tool_call", { name: "read", tool_call_id: "ran" })
    event("tool_start", { name: "read", tool_call_id: "ran", arguments: "{}" })
    event("message", { text: "partial" })
    event("tool_call", { name: "read", tool_call_id: "begun" })
    reset({ text_chars: 7, tool_call_ids: ["ran", "begun"] })
    expect(shown()).toEqual([["tool", "ran"]])
  })

  it("keeps text an earlier reply of the turn left in the same block", () => {
    event("message", { text: "Earlier. " })
    event("message", { text: "partial" })
    reset({ text_chars: 7 })
    event("message", { text: "whole" })
    expect(shown()).toEqual([["text", "Earlier. whole"]])
  })

  it("never reaches past the user's message, however much it is told to drop", () => {
    event("message", { text: "Before." })
    useAgentStore.setState((s) => {
      s.agentStreams.lead.currentBlocks.push({ id: "u1", type: "user", content: "and?" })
    })
    event("message", { text: "partial" })
    reset({ text_chars: 500 })
    expect(shown()).toEqual([["text", "Before."], ["user", "and?"]])
  })
})
