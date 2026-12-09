/**
 * The history load machine (``stores/useAgentStore/history-load-state.ts``):
 * its table and selectors. The store driving it is covered in
 * ``./history-slice.test.ts`` (describe "historyLoad").
 */
import { describe, it, expect } from "bun:test"
import { IllegalTransition } from "@/utils/machine"
import {
  HISTORY_LOAD_NONE,
  historyLoadMachine,
  historyUnavailable,
  isHistoryKnown,
  isHistoryLoading,
  type HistoryLoad,
} from "@/stores/useAgentStore/history-load-state"

const unavailable: HistoryLoad = { kind: "unavailable", error: "Load failed", transient: true }

describe("history load machine", () => {
  it("lists exactly these moves", () => {
    expect(historyLoadMachine.moves()).toEqual([
      ["none", "reset"],
      ["none", "created"],
      ["none", "landed"],
      ["none", "failed"],
      ["loading", "reset"],
      ["loading", "created"],
      ["loading", "landed"],
      ["loading", "failed"],
      ["loaded", "reset"],
      ["loaded", "created"],
      ["loaded", "landed"],
      ["loaded", "failed"],
      ["unavailable", "reset"],
      ["unavailable", "created"],
      ["unavailable", "landed"],
      ["unavailable", "failed"],
      ["unavailable", "retry"],
    ])
  })

  it("waits for a saved session and has nothing to wait for in a draft", () => {
    expect(historyLoadMachine.transition(HISTORY_LOAD_NONE, { type: "reset", saved: true })).toEqual({ kind: "loading" })
    expect(historyLoadMachine.transition({ kind: "loaded" }, { type: "reset", saved: false })).toEqual(HISTORY_LOAD_NONE)
  })

  it("is unavailable, not known empty, when the first page fails", () => {
    const failed = historyLoadMachine.transition({ kind: "loading" }, { type: "failed", error: "Load failed", transient: true })
    expect(failed).toEqual(unavailable)
    expect(isHistoryKnown(failed)).toBe(false)
    expect(isHistoryLoading(failed)).toBe(false)
    expect(historyUnavailable(failed)).toEqual({ error: "Load failed", transient: true })
  })

  it("keeps a loaded transcript when a later reload fails", () => {
    const loaded: HistoryLoad = { kind: "loaded" }
    expect(historyLoadMachine.transition(loaded, { type: "failed", error: "Load failed", transient: true })).toBe(loaded)
  })

  it("loads again on Retry, and a reload from elsewhere also brings it", () => {
    expect(historyLoadMachine.transition(unavailable, { type: "retry" })).toEqual({ kind: "loading" })
    expect(historyLoadMachine.transition(unavailable, { type: "landed" })).toEqual({ kind: "loaded" })
  })

  it("refuses Retry when nothing failed", () => {
    expect(() => historyLoadMachine.transition({ kind: "loading" }, { type: "retry" })).toThrow(IllegalTransition)
    expect(() => historyLoadMachine.transition({ kind: "loaded" }, { type: "retry" })).toThrow(IllegalTransition)
  })
})
