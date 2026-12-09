/**
 * The page lifecycle machine (``lib/page/page-life-state.ts``): its table.
 * The store and the window events driving it are covered in
 * ``stores/useAgentStore/page-unload.test.ts``.
 */
import { describe, it, expect } from "bun:test"
import { PAGE_LIVE, pageLifeMachine } from "@/lib/page/page-life-state"

describe("page lifecycle machine", () => {
  it("lists exactly these moves", () => {
    expect(pageLifeMachine.moves()).toEqual([
      ["live", "leave"],
      ["live", "restore"],
      ["live", "shown"],
      ["leaving", "leave"],
      ["leaving", "restore"],
      ["leaving", "shown"],
    ])
  })

  it("leaves on pagehide and is live again when restored or shown", () => {
    const leaving = pageLifeMachine.transition(PAGE_LIVE, { type: "leave" })
    expect(leaving.kind).toBe("leaving")
    expect(pageLifeMachine.transition(leaving, { type: "leave" })).toBe(leaving)
    expect(pageLifeMachine.transition(leaving, { type: "restore" })).toEqual(PAGE_LIVE)
    expect(pageLifeMachine.transition(leaving, { type: "shown" })).toEqual(PAGE_LIVE)
  })

  it("stays live when a live page is shown or restored", () => {
    expect(pageLifeMachine.transition(PAGE_LIVE, { type: "shown" })).toBe(PAGE_LIVE)
    expect(pageLifeMachine.transition(PAGE_LIVE, { type: "restore" })).toBe(PAGE_LIVE)
  })
})
