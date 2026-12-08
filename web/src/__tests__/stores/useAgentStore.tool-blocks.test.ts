import { describe, it, expect, beforeEach } from "bun:test"
import { useAgentStore } from "@/stores/useAgentStore"
import { endTool, primeBlock, resetToolStore } from "@/__tests__/helpers/stores/tool-events"

/**
 * Tool blocks at the store level, and the caches a finished call refreshes.
 *
 * The todo tool is gone, but old sessions hold ``todo_manage`` calls: they
 * render as blocks like any other tool and refresh nothing. A finished
 * ``plan`` call refreshes the session plan, ``schedule`` the scheduler.
 */

describe("useAgentStore — rendering an old session's todo_manage calls, and what a finished call refreshes", () => {
  beforeEach(() => resetToolStore({ sessionId: "sess-123" }))

  // ── tool_call rendering ──────────────────────────────────────────────────

  describe("tool_call event rendering", () => {
    it("creates a block for todo_manage tool_call (board mutations are visible)", () => {
      useAgentStore.getState()._handleSSEEvent("tool_call", {
        agent: "lead",
        name: "todo_manage",
        tool_call_id: "tc-todo-1",
      })
      const stream = useAgentStore.getState().agentStreams["lead"]
      expect(stream.currentBlocks).toHaveLength(1)
      expect(stream.currentBlocks[0].type).toBe("tool")
      expect(stream.currentBlocks[0].toolName).toBe("todo_manage")
    })

    it("creates a block for non-todo tool_call (regression guard)", () => {
      useAgentStore.getState()._handleSSEEvent("tool_call", {
        agent: "lead",
        name: "web_search",
        tool_call_id: "tc-search-1",
      })
      const stream = useAgentStore.getState().agentStreams["lead"]
      expect(stream.currentBlocks).toHaveLength(1)
      expect(stream.currentBlocks[0].type).toBe("tool")
      expect(stream.currentBlocks[0].toolName).toBe("web_search")
    })

    it("creates one block per todo_manage call", () => {
      useAgentStore.getState()._handleSSEEvent("tool_call", {
        agent: "lead",
        name: "todo_manage",
        tool_call_id: "tc-todo-1",
      })
      useAgentStore.getState()._handleSSEEvent("tool_call", {
        agent: "lead",
        name: "todo_manage",
        tool_call_id: "tc-todo-2",
      })
      const stream = useAgentStore.getState().agentStreams["lead"]
      expect(stream.currentBlocks).toHaveLength(2)
      expect(stream.currentBlocks.every((b) => b.toolName === "todo_manage")).toBe(true)
    })
  })

  // ── tool_start rendering ─────────────────────────────────────────────────

  describe("tool_start event rendering", () => {
    it("creates a block with args for todo_manage tool_start", () => {
      useAgentStore.getState()._handleSSEEvent("tool_start", {
        agent: "lead",
        name: "todo_manage",
        tool_call_id: "tc-todo-1",
        arguments: '{"actions":[{"action":"create","content":"Buy milk"}]}',
      })
      const stream = useAgentStore.getState().agentStreams["lead"]
      expect(stream.currentBlocks).toHaveLength(1)
      expect(stream.currentBlocks[0].type).toBe("tool")
      expect(stream.currentBlocks[0].toolName).toBe("todo_manage")
      expect(stream.currentBlocks[0].toolArgs).toBe(
        '{"actions":[{"action":"create","content":"Buy milk"}]}',
      )
    })

    it("renders todo_manage alongside other tools in the same turn", () => {
      useAgentStore.getState()._handleSSEEvent("tool_start", {
        agent: "lead",
        name: "todo_manage",
        tool_call_id: "tc-todo-1",
        arguments: '{"actions":[{"action":"read"}]}',
      })
      useAgentStore.getState()._handleSSEEvent("tool_start", {
        agent: "lead",
        name: "web_search",
        tool_call_id: "tc-search-1",
        arguments: '{"q":"test"}',
      })
      const stream = useAgentStore.getState().agentStreams["lead"]
      expect(stream.currentBlocks).toHaveLength(2)
      expect(stream.currentBlocks.map((b) => b.toolName)).toEqual([
        "todo_manage",
        "web_search",
      ])
    })
  })

  // ── tool_output_delta: live tool output ──────────────────────────────────

  describe("tool_output_delta event", () => {
    it("appends live output to a matching tool block", () => {
      primeBlock("lead", "shell", "tc-shell-1", { command: "echo hi" })

      useAgentStore.getState()._handleSSEEvent("tool_output_delta", {
        agent: "lead",
        name: "shell",
        tool_call_id: "tc-shell-1",
        text: "hello\n",
      })
      useAgentStore.getState()._handleSSEEvent("tool_output_delta", {
        agent: "lead",
        name: "shell",
        tool_call_id: "tc-shell-1",
        text: "world\n",
      })

      const block = useAgentStore.getState().agentStreams["lead"].currentBlocks[0]
      expect(block.toolOutput).toBe("hello\nworld\n")
    })

    it("routes todo_manage output to its live block", () => {
      primeBlock("lead", "todo_manage", "tc-todo-1", {
        actions: [{ action: "read" }],
      })
      useAgentStore.getState()._handleSSEEvent("tool_output_delta", {
        agent: "lead",
        name: "todo_manage",
        tool_call_id: "tc-todo-1",
        text: "streamed",
      })
      const block = useAgentStore.getState().agentStreams["lead"].currentBlocks[0]
      expect(block.toolOutput).toBe("streamed")
    })
  })

  // ── tool_end: block completion ───────────────────────────────────────────

  describe("tool_end event: block completion", () => {
    it("completes the todo_manage block with the board-state result", () => {
      primeBlock("lead", "todo_manage", "tc-todo-1", {
        actions: [{ action: "claim", task_id: "task_1" }],
      })
      const block = useAgentStore.getState().agentStreams["lead"].currentBlocks[0]
      expect(block.toolDone).toBe(false)

      endTool("lead", "todo_manage", "tc-todo-1", "[task_1] [in_progress] (high) claimed=lead Do the thing")

      const updatedBlock = useAgentStore.getState().agentStreams["lead"].currentBlocks[0]
      expect(updatedBlock.toolDone).toBe(true)
      expect(updatedBlock.toolResult).toBe(
        "[task_1] [in_progress] (high) claimed=lead Do the thing",
      )
    })

    it("completes non-todo tools normally (regression guard)", () => {
      primeBlock("lead", "web_search", "tc-search-1", { q: "test" })
      const block = useAgentStore.getState().agentStreams["lead"].currentBlocks[0]
      expect(block.toolDone).toBe(false)

      endTool("lead", "web_search", "tc-search-1", "search results here")

      const updatedBlock = useAgentStore.getState().agentStreams["lead"].currentBlocks[0]
      expect(updatedBlock.toolDone).toBe(true)
      expect(updatedBlock.toolResult).toBe("search results here")
    })
  })

  // ── tool_end: what a finished call refreshes ───────────────────

  describe("tool_end event: cache refreshes", () => {
    it("refreshes nothing for an old session's todo_manage call", () => {
      endTool("lead", "todo_manage", "tc-todo-1", "Todo created")
      endTool("lead", "todo", "tc-todo-2", "Todo updated")
      expect(useAgentStore.getState().cacheInvalidations).toEqual([])
    })

    it("emits NOTHING when tool_end fires with a non-todo tool (no path match)", () => {
      primeBlock("lead", "web_search", "tc-search-1", { q: "test" })
      endTool("lead", "web_search", "tc-search-1", "search results")
      expect(useAgentStore.getState().cacheInvalidations).toEqual([])
    })

    it("emits a scheduler event for schedule_task", () => {
      primeBlock("lead", "schedule_task", "tc-sched-1", { task: "daily_standup" })
      endTool("lead", "schedule_task", "tc-sched-1", "Task scheduled")
      expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "scheduler" }])
    })
  })

  // Only the `plan` tool (and a closed plan review) changes the session plan.
  describe("session plan refresh", () => {
    it("queues a plan invalidation when the plan tool finishes", () => {
      primeBlock("lead", "plan", "tc-plan-1", { action: "write", content: "# Plan" })
      endTool("lead", "plan", "tc-plan-1", "Plan saved as revision 1 (1 line) at plan.md.")
      expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "plan", sessionId: "sess-123" }])
    })

    it("refreshes only the plan when a new plan starts", () => {
      primeBlock("lead", "plan", "tc-plan-2", { action: "new", content: "# Next" })
      endTool("lead", "plan", "tc-plan-2", "Started a new plan as revision 1 (1 line) at plan.md.")
      expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "plan", sessionId: "sess-123" }])
    })

    it("does not refetch the plan when a turn ends", () => {
      useAgentStore.setState({ sessionInteractionMode: "plan" })
      useAgentStore.getState()._handleSSEEvent("done", {})
      expect(useAgentStore.getState().cacheInvalidations).toEqual([
        { kind: "session_running", sessionId: "sess-123", running: false },
      ])
    })
  })
})
