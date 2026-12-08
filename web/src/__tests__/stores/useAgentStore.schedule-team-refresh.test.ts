import { describe, it, expect, beforeEach } from "bun:test"
import { useAgentStore } from "@/stores/useAgentStore"
import { endTool, primeBlock, resetToolStore } from "@/__tests__/helpers/stores/tool-events"

describe("useAgentStore — a finished schedule or team call refreshes what it changed", () => {
  beforeEach(() => resetToolStore())

  for (const [name, kind] of [["schedule", "scheduler"], ["team", "team"]] as const) {
    it(`emits a ${kind} event when ${name} completes`, () => {
      useAgentStore.setState({ sessionId: "s-1" })
      primeBlock("lead", name, `tc-${name}`, { action: "list" })
      endTool("lead", name, `tc-${name}`, "ok")
      const events = useAgentStore.getState().cacheInvalidations
      expect(events.some((e) => e.kind === kind)).toBe(true)
    })
  }
})
