/**
 * The history paging machine (``stores/useAgentStore/history-paging-state.ts``):
 * its table, and which answers it lets land. The store driving it is covered
 * in ``./history-slice.test.ts``.
 */
import { describe, it, expect } from "bun:test"
import { IllegalTransition } from "@/utils/machine"
import {
  HISTORY_PAGING_START,
  canRequestOlder,
  hasOlderHistory,
  historyPagingMachine,
  isCurrentPage,
  isLoadingOlder,
  type HistoryPaging,
} from "@/stores/useAgentStore/history-paging-state"

const at = (cursor: string | null, epoch = 1): HistoryPaging => ({ kind: "idle", cursor, epoch })

describe("history paging machine", () => {
  it("lists exactly these moves", () => {
    expect(historyPagingMachine.moves()).toEqual([
      ["idle", "reset"],
      ["idle", "installed"],
      ["idle", "request"],
      ["idle", "landed"],
      ["idle", "failed"],
      ["loading", "reset"],
      ["loading", "installed"],
      ["loading", "landed"],
      ["loading", "failed"],
    ])
  })

  it("loads from the cursor and moves to the next one when the page lands", () => {
    const loading = historyPagingMachine.transition(at("c1"), { type: "request" })
    expect(loading).toEqual({ kind: "loading", cursor: "c1", epoch: 1 })
    expect(isLoadingOlder(loading)).toBe(true)
    expect(canRequestOlder(loading)).toBe(false)
    const landed = historyPagingMachine.transition(loading, { type: "landed", epoch: 1, from: "c1", cursor: "c2" })
    expect(landed).toEqual(at("c2"))
    expect(hasOlderHistory(historyPagingMachine.transition(landed, { type: "request" }))).toBe(true)
  })

  it("keeps the cursor when the page fails, so it can be asked for again", () => {
    const loading = historyPagingMachine.transition(at("c1"), { type: "request" })
    expect(historyPagingMachine.transition(loading, { type: "failed", epoch: 1, from: "c1" })).toEqual(at("c1"))
  })

  it("asks for nothing once the oldest row is loaded", () => {
    expect(canRequestOlder(at(null))).toBe(false)
    expect(historyPagingMachine.transition(at(null), { type: "request" })).toEqual(at(null))
  })

  it("drops an answer after a switch to another session", () => {
    const loading = historyPagingMachine.transition(at("a1"), { type: "request" })
    const reset = historyPagingMachine.transition(loading, { type: "reset" })
    const otherSession = historyPagingMachine.transition(reset, { type: "installed", cursor: "a1" })
    expect(isCurrentPage(otherSession, 1, "a1")).toBe(false)
    expect(historyPagingMachine.transition(otherSession, { type: "landed", epoch: 1, from: "a1", cursor: "a0" })).toBe(otherSession)
  })

  it("drops an answer after a reload installed the first page again, even while a new page loads", () => {
    const loading = historyPagingMachine.transition(at("c1"), { type: "request" })
    const reloaded = historyPagingMachine.transition(loading, { type: "installed", cursor: "c1" })
    const again = historyPagingMachine.transition(reloaded, { type: "request" })
    expect(again).toEqual({ kind: "loading", cursor: "c1", epoch: 2 })
    expect(historyPagingMachine.transition(again, { type: "landed", epoch: 1, from: "c1", cursor: "c0" })).toBe(again)
    expect(historyPagingMachine.transition(again, { type: "failed", epoch: 1, from: "c1" })).toBe(again)
  })

  it("refuses a second request while one is on its way", () => {
    const loading = historyPagingMachine.transition({ ...HISTORY_PAGING_START, cursor: "c1" }, { type: "request" })
    expect(() => historyPagingMachine.transition(loading, { type: "request" })).toThrow(IllegalTransition)
  })
})
