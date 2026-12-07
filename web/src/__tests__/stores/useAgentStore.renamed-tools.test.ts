import { describe, it, expect, beforeEach } from "bun:test"
import { useAgentStore } from "@/stores/useAgentStore"
import { endTool, primeBlock, resetToolStore } from "@/__tests__/helpers/stores/tool-events"

describe("useAgentStore — renamed tools refresh what they changed", () => {
  beforeEach(() => resetToolStore())

  // The backend renamed schedule_task → schedule, todo_manage → todo and
  // delegate → team; live turns now stream the new names.
  for (const [name, kind] of [["schedule", "scheduler"], ["todo", "todos"], ["team", "team"]] as const) {
    it(`emits a ${kind} event when ${name} completes`, () => {
      useAgentStore.setState({ sessionId: "s-1" })
      primeBlock("lead", name, `tc-${name}`, { action: "list" })
      endTool("lead", name, `tc-${name}`, "ok")
      const events = useAgentStore.getState().cacheInvalidations
      expect(events.some((e) => e.kind === kind)).toBe(true)
    })
  }
})
