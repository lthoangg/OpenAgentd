/**
 * The outgoing message machine (``stores/useAgentStore/outgoing-state.ts``):
 * its table, and that it settles a send's bubble by how the send ended.
 */
import { describe, it, expect } from "bun:test"
import { IllegalTransition } from "@/utils/machine"
import { beginSend, dropsBubble, outgoingMachine } from "@/stores/useAgentStore/outgoing-state"

describe("outgoing message machine", () => {
  it("lists exactly these moves", () => {
    expect(outgoingMachine.moves()).toEqual([
      ["sending", "accept"],
      ["sending", "queue"],
      ["sending", "reject"],
    ])
  })

  it("adopts the server's id on accept, and keeps its own without one", () => {
    expect(outgoingMachine.transition(beginSend("user-1"), { type: "accept", messageId: "srv-1" })).toEqual({ kind: "accepted", blockId: "srv-1" })
    expect(outgoingMachine.transition(beginSend("user-1"), { type: "accept", messageId: null })).toEqual({ kind: "accepted", blockId: "user-1" })
  })

  it("drops the bubble when queued or rejected, keeps it when accepted", () => {
    const sent = beginSend("user-1")
    expect(dropsBubble(sent)).toBe(false)
    expect(dropsBubble(outgoingMachine.transition(sent, { type: "accept" }))).toBe(false)
    expect(dropsBubble(outgoingMachine.transition(sent, { type: "queue" }))).toBe(true)
    expect(dropsBubble(outgoingMachine.transition(sent, { type: "reject" }))).toBe(true)
  })

  it("settles once: an answered send takes no second answer", () => {
    for (const event of [{ type: "accept" }, { type: "queue" }, { type: "reject" }] as const) {
      const settled = outgoingMachine.transition(beginSend("user-1"), event)
      expect(() => outgoingMachine.transition(settled, { type: "reject" })).toThrow(IllegalTransition)
      expect(outgoingMachine.can(settled, { type: "reject" })).toBe(false)
    }
  })
})
