import { describe, it, expect, beforeEach } from "bun:test"
import { useAgentStore } from "@/stores/useAgentStore"
import { endTool, primeBlock, resetToolStore } from "@/__tests__/helpers/stores/tool-events"

/**
 * Tool blocks at the store level, and the caches a finished call refreshes.
 *
 * A tool the web does not know (a plugin's, or one the backend dropped that
 * old sessions hold) renders as a block like any other and refreshes
 * nothing. A finished ``plan`` call refreshes the session plan,
 * ``schedule`` the scheduler.
 */

describe("useAgentStore — tool blocks of known and unknown tools, and what a finished call refreshes", () => {
  beforeEach(() => resetToolStore({ sessionId: "sess-123" }))

  // ── tool_call rendering ──────────────────────────────────────────────────

  describe("tool_call event rendering", () => {
    it("creates a block for an unknown tool's tool_call", () => {
      useAgentStore.getState()._handleSSEEvent("tool_call", {
        agent: "lead",
        name: "plugin_tool",
        tool_call_id: "tc-plugin-1",
      })
      const stream = useAgentStore.getState().agentStreams["lead"]
      expect(stream.currentBlocks).toHaveLength(1)
      expect(stream.currentBlocks[0].type).toBe("tool")
      expect(stream.currentBlocks[0].toolName).toBe("plugin_tool")
    })

    it("creates a block for a built-in tool's tool_call", () => {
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

    it("creates one block per call", () => {
      useAgentStore.getState()._handleSSEEvent("tool_call", {
        agent: "lead",
        name: "plugin_tool",
        tool_call_id: "tc-plugin-1",
      })
      useAgentStore.getState()._handleSSEEvent("tool_call", {
        agent: "lead",
        name: "plugin_tool",
        tool_call_id: "tc-plugin-2",
      })
      const stream = useAgentStore.getState().agentStreams["lead"]
      expect(stream.currentBlocks).toHaveLength(2)
      expect(stream.currentBlocks.every((b) => b.toolName === "plugin_tool")).toBe(true)
    })
  })

  // ── tool_start rendering ─────────────────────────────────────────────────

  describe("tool_start event rendering", () => {
    it("creates a block with args for an unknown tool's tool_start", () => {
      useAgentStore.getState()._handleSSEEvent("tool_start", {
        agent: "lead",
        name: "plugin_tool",
        tool_call_id: "tc-plugin-1",
        arguments: '{"input":"Buy milk"}',
      })
      const stream = useAgentStore.getState().agentStreams["lead"]
      expect(stream.currentBlocks).toHaveLength(1)
      expect(stream.currentBlocks[0].type).toBe("tool")
      expect(stream.currentBlocks[0].toolName).toBe("plugin_tool")
      expect(stream.currentBlocks[0].toolArgs).toBe('{"input":"Buy milk"}')
    })

    it("renders an unknown tool alongside built-in ones in the same turn", () => {
      useAgentStore.getState()._handleSSEEvent("tool_start", {
        agent: "lead",
        name: "plugin_tool",
        tool_call_id: "tc-plugin-1",
        arguments: '{"input":"x"}',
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
        "plugin_tool",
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

    it("routes an unknown tool's output to its live block", () => {
      primeBlock("lead", "plugin_tool", "tc-plugin-1", {
        input: "x",
      })
      useAgentStore.getState()._handleSSEEvent("tool_output_delta", {
        agent: "lead",
        name: "plugin_tool",
        tool_call_id: "tc-plugin-1",
        text: "streamed",
      })
      const block = useAgentStore.getState().agentStreams["lead"].currentBlocks[0]
      expect(block.toolOutput).toBe("streamed")
    })
  })

  // ── tool_end: block completion ───────────────────────────────────────────

  describe("tool_end event: block completion", () => {
    it("completes an unknown tool's block with its result", () => {
      primeBlock("lead", "plugin_tool", "tc-plugin-1", {
        input: "x",
      })
      const block = useAgentStore.getState().agentStreams["lead"].currentBlocks[0]
      expect(block.toolDone).toBe(false)

      endTool("lead", "plugin_tool", "tc-plugin-1", "Made 1 thing")

      const updatedBlock = useAgentStore.getState().agentStreams["lead"].currentBlocks[0]
      expect(updatedBlock.toolDone).toBe(true)
      expect(updatedBlock.toolResult).toBe(
        "Made 1 thing",
      )
    })

    it("completes built-in tools the same way", () => {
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
    it("refreshes nothing for an unknown tool's call", () => {
      endTool("lead", "plugin_tool", "tc-plugin-1", "Done")
      expect(useAgentStore.getState().cacheInvalidations).toEqual([])
    })

    it("emits nothing for a built-in tool that changes no cache", () => {
      primeBlock("lead", "web_search", "tc-search-1", { q: "test" })
      endTool("lead", "web_search", "tc-search-1", "search results")
      expect(useAgentStore.getState().cacheInvalidations).toEqual([])
    })

    it("emits a scheduler event for schedule", () => {
      primeBlock("lead", "schedule", "tc-sched-1", { task: "daily_standup" })
      endTool("lead", "schedule", "tc-sched-1", "Task scheduled")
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
