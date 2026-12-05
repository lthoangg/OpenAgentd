/**
 * The attach replay machine (``stores/useAgentStore/replay-state.ts``): its
 * table, and the store driving it through a real attach.
 *
 * Mocks the API client through ./async-fixture; see there for why.
 */
import { describe, it, expect, beforeEach } from "bun:test"
import { mockTeamStream, resetAsyncStore } from "./async-fixture"
import { useAgentStore } from "@/stores/useAgentStore"
import { IllegalTransition } from "@/utils/machine"
import { REPLAY_SETTLED, inReplayWindow, mayReplayText, replayMachine } from "@/stores/useAgentStore/replay-state"

beforeEach(resetAsyncStore)

describe("stream replay machine", () => {
  it("lists exactly these moves", () => {
    expect(replayMachine.moves()).toEqual([
      ["settled", "attach"],
      ["settled", "content_frame"],
      ["settled", "text_chunk"],
      ["settled", "reset"],
      ["replaying", "attach"],
      ["replaying", "content_frame"],
      ["replaying", "text_chunk"],
      ["replaying", "reset"],
    ])
  })

  it("opens a window at attach and closes it at the first content frame", () => {
    const attached = replayMachine.transition(REPLAY_SETTLED, { type: "attach" })
    expect(inReplayWindow(attached)).toBe(true)
    const after = replayMachine.transition(attached, { type: "content_frame" })
    expect(inReplayWindow(after)).toBe(false)
    expect(replayMachine.transition(after, { type: "content_frame" })).toBe(after)
  })

  it("lets only the first text chunk of each kind per agent be a snapshot", () => {
    let replay = replayMachine.transition(REPLAY_SETTLED, { type: "attach" })
    expect(mayReplayText(replay, "lead", "message")).toBe(true)
    replay = replayMachine.transition(replay, { type: "text_chunk", agent: "lead", text: "message" })
    expect(mayReplayText(replay, "lead", "message")).toBe(false)
    expect(mayReplayText(replay, "lead", "thinking")).toBe(true)
    expect(mayReplayText(replay, "worker", "message")).toBe(true)
    // Spending a chunk twice changes nothing.
    expect(replayMachine.transition(replay, { type: "text_chunk", agent: "lead", text: "message" })).toBe(replay)
  })

  it("re-arms everything on the next attach", () => {
    let replay = replayMachine.transition(REPLAY_SETTLED, { type: "attach" })
    replay = replayMachine.transition(replay, { type: "text_chunk", agent: "lead", text: "message" })
    replay = replayMachine.transition(replay, { type: "content_frame" })
    replay = replayMachine.transition(replay, { type: "attach" })
    expect(inReplayWindow(replay)).toBe(true)
    expect(mayReplayText(replay, "lead", "message")).toBe(true)
  })

  it("is no replay without an attach: text appends", () => {
    expect(mayReplayText(REPLAY_SETTLED, "lead", "message")).toBe(false)
    expect(inReplayWindow(REPLAY_SETTLED)).toBe(false)
  })

  it("refuses an event it does not know", () => {
    expect(() => replayMachine.transition(REPLAY_SETTLED, { type: "teleport" } as never)).toThrow(IllegalTransition)
  })

  it("starts settled again when another session opens", () => {
    useAgentStore.setState({ sessionId: "s1" })
    useAgentStore.getState().connectStream()
    expect(inReplayWindow(useAgentStore.getState().streamReplay)).toBe(true)

    useAgentStore.getState().beginResolvedSession("s2", { workspace: "/w" })

    expect(useAgentStore.getState().streamReplay).toEqual(REPLAY_SETTLED)
  })

  it("is armed by connectStream, spent by the first chunk, and closed by the first content frame", () => {
    useAgentStore.setState({ sessionId: "s1" })
    useAgentStore.getState().connectStream()
    expect(inReplayWindow(useAgentStore.getState().streamReplay)).toBe(true)

    const emit = mockTeamStream.mock.calls[0][1].onEvent
    emit("message", { agent: "lead", text: "Hello" })
    useAgentStore.getState()._handleSSEEvent("tool_call", { agent: "lead", name: "bash", tool_call_id: "t1" })

    expect(inReplayWindow(useAgentStore.getState().streamReplay)).toBe(false)
    expect(mayReplayText(useAgentStore.getState().streamReplay, "lead", "thinking")).toBe(true)
  })
})
