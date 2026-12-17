import { describe, it, expect, beforeEach } from "bun:test"
import { useAgentStore } from "@/stores/useAgentStore"
import { endTool, primeBlock, resetToolStore } from "@/__tests__/helpers/stores/tool-events"

/**
 * Scheduler invalidation is driven by tool_end events whose tool is in
 * SCHEDULER_MUTATING_TOOLS (currently just 'schedule').
 *
 * When a scheduler-mutating tool completes, the SSE reducer pushes a
 * ``{ kind: 'scheduler' }`` event onto ``cacheInvalidations``.  The
 * React-side bridge in the coding route translates that into a
 * ``queryClient.invalidateQueries({ queryKey: scheduler.list() })``
 * call (covered by the bridge tests in
 * ``team-cache-bridge.test.tsx``).
 *
 * This test suite verifies the store-level behaviour:
 * 1. Event fires for schedule tool_end events
 * 2. Event does NOT fire for non-scheduler tools
 * 3. Workspace events are independent of scheduler events
 * 4. Multiple scheduler mutations queue multiple events
 */

describe("useAgentStore — scheduler invalidation", () => {
  beforeEach(() => resetToolStore())

  // ── Happy path: schedule invalidates scheduler.list() ────────────────

  it("emits scheduler event when tool_end fires with name: 'schedule'", () => {
    primeBlock("claude", "schedule", "tc-1", { task: "daily_standup", time: "09:00" })
    endTool("claude", "schedule", "tc-1", "Task scheduled successfully")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "scheduler" }])
  })

  it("emits scheduler event for schedule with action: 'create'", () => {
    primeBlock("claude", "schedule", "tc-2", {
      action: "create",
      task_name: "weekly_review",
      schedule: "0 9 * * 1",
    })
    endTool("claude", "schedule", "tc-2", "Created scheduled task")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "scheduler" }])
  })

  it("emits scheduler event for schedule with action: 'update'", () => {
    primeBlock("claude", "schedule", "tc-3", {
      action: "update",
      slug: "task-123",
      schedule: "0 10 * * 1",
    })
    endTool("claude", "schedule", "tc-3", "Updated scheduled task")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "scheduler" }])
  })

  it("emits scheduler event for schedule with action: 'delete'", () => {
    primeBlock("claude", "schedule", "tc-4", {
      action: "delete",
      slug: "task-456",
    })
    endTool("claude", "schedule", "tc-4", "Deleted scheduled task")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "scheduler" }])
  })

  // ── Non-scheduler tools do NOT emit ──────────────────────────────────────

  it("emits NOTHING when tool_end fires with name: 'write' (filesystem tool, no session)", () => {
    primeBlock("claude", "write", "tc-5", { path: "notes/scratch.md", content: "..." })
    endTool("claude", "write", "tc-5", "Written 12 bytes")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([])
  })

  it("emits NOTHING when tool_end fires with name: 'read'", () => {
    primeBlock("claude", "read", "tc-6", { path: "notes/file.md" })
    endTool("claude", "read", "tc-6", "file contents")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([])
  })

  it("emits NOTHING when tool_end fires with name: 'web_search'", () => {
    primeBlock("claude", "web_search", "tc-7", { query: "latest news" })
    endTool("claude", "web_search", "tc-7", "search results")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([])
  })

  it("emits NOTHING when tool_end fires with name: 'grep'", () => {
    primeBlock("claude", "grep", "tc-8", { pattern: "foo", directory: "wiki" })
    endTool("claude", "grep", "tc-8", "no matches")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([])
  })

  it("emits NOTHING when tool_end fires with name: 'ls'", () => {
    primeBlock("claude", "ls", "tc-9", { path: "wiki" })
    endTool("claude", "ls", "tc-9", "file listing")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([])
  })

  // ── Multiple mutations ───────────────────────────────────────────────────

  it("queues one event per schedule call across multiple calls", () => {
    const state = useAgentStore.getState()
    for (let i = 0; i < 3; i++) {
      const tcid = `tc-multi-${i}`
      primeBlock("claude", "schedule", tcid, { task: `task-${i}` })
      state._handleSSEEvent("tool_end", {
        name: "schedule",
        agent: "claude",
        tool_call_id: tcid,
        result: "ok",
      })
    }
    expect(useAgentStore.getState().cacheInvalidations).toEqual([
      { kind: "scheduler" },
      { kind: "scheduler" },
      { kind: "scheduler" },
    ])
  })

  it("queues one event per schedule call across different agents", () => {
    const state = useAgentStore.getState()
    for (let i = 0; i < 2; i++) {
      const agent = i === 0 ? "claude" : "gpt4"
      const tcid = `tc-agent-${i}`
      primeBlock(agent, "schedule", tcid, { task: `task-${i}` })
      state._handleSSEEvent("tool_end", {
        name: "schedule",
        agent,
        tool_call_id: tcid,
        result: "ok",
      })
    }
    expect(useAgentStore.getState().cacheInvalidations).toEqual([
      { kind: "scheduler" },
      { kind: "scheduler" },
    ])
  })

  // ── Independence of event branches ───────────────────────────────────────

  it("workspace and scheduler events are independent (patch to workspace)", () => {
    useAgentStore.setState({ sessionId: "sid-123", _workspace: "/tmp/proj" })
    primeBlock("claude", "patch", "tc-12", { patch_text: "*** Begin Patch\n*** Update File: notes/scratch.md\n@@\n-old\n+new\n*** End Patch" })
    endTool("claude", "patch", "tc-12", "Patched")
    // Workspace event only — no scheduler event
    expect(useAgentStore.getState().cacheInvalidations).toEqual([
      { kind: "coding_workspace_paths", workspace: "/tmp/proj", paths: ["notes/scratch.md"] },
    ])
  })

  it("scheduler event fires independently of memory event", () => {
    primeBlock("claude", "schedule", "tc-13", { task: "test" })
    endTool("claude", "schedule", "tc-13", "ok")
    // Scheduler event only — no memory event
    expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "scheduler" }])
  })

  // ── Tool block state is still updated ────────────────────────────────────

  it("still updates the tool block state on tool_end even when emitting scheduler event", () => {
    primeBlock("claude", "schedule", "tc-14", { task: "test" })
    endTool("claude", "schedule", "tc-14", "Task scheduled")

    const agentStream = useAgentStore.getState().agentStreams["claude"]
    expect(agentStream).toBeDefined()
    const block = agentStream.currentBlocks.find((b) => b.toolCallId === "tc-14")
    expect(block).toBeDefined()
    expect(block!.toolDone).toBe(true)
    expect(block!.toolResult).toBe("Task scheduled")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "scheduler" }])
  })

  // ── Edge cases ───────────────────────────────────────────────────────────

  it("emits scheduler event for schedule with minimal arguments", () => {
    primeBlock("claude", "schedule", "tc-15", {})
    endTool("claude", "schedule", "tc-15", "ok")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "scheduler" }])
  })

  it("emits scheduler event for schedule with complex nested arguments", () => {
    primeBlock("claude", "schedule", "tc-16", {
      action: "create",
      task: {
        name: "complex_task",
        config: {
          schedule: "0 9 * * *",
          timezone: "UTC",
          retry: { max_attempts: 3, backoff: "exponential" },
        },
      },
    })
    endTool("claude", "schedule", "tc-16", "ok")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "scheduler" }])
  })

  it("emits scheduler event for schedule with empty result string", () => {
    primeBlock("claude", "schedule", "tc-17", { task: "test" })
    endTool("claude", "schedule", "tc-17", "")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "scheduler" }])
  })

  it("emits scheduler event for schedule with undefined result", () => {
    primeBlock("claude", "schedule", "tc-18", { task: "test" })
    useAgentStore.getState()._handleSSEEvent("tool_end", {
      name: "schedule",
      agent: "claude",
      tool_call_id: "tc-18",
      // result is undefined
    })
    expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "scheduler" }])
  })

  it("emits scheduler event for schedule without tool_call_id (matches by toolName)", () => {
    const state = useAgentStore.getState()
    state._handleSSEEvent("tool_call", { name: "schedule", agent: "claude" })
    state._handleSSEEvent("tool_start", {
      name: "schedule",
      agent: "claude",
      arguments: JSON.stringify({ task: "test" }),
    })
    state._handleSSEEvent("tool_end", {
      name: "schedule",
      agent: "claude",
      result: "ok",
    })
    expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "scheduler" }])
  })

  it("emits scheduler event even if the tool block was not primed (orphan tool_end)", () => {
    endTool("claude", "schedule", "tc-orphan", "ok")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "scheduler" }])
  })

  it("emits scheduler event even if agent stream doesn't exist yet", () => {
    endTool("unknown_agent", "schedule", "tc-new", "ok")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([{ kind: "scheduler" }])
  })

  // ── Interaction with other SSE events ────────────────────────────────────

  it("scheduler event is queued after agent_status changes", () => {
    useAgentStore.setState({ sessionId: "sid-19" })
    primeBlock("claude", "schedule", "tc-19", { task: "test" })
    useAgentStore.getState()._handleSSEEvent("agent_status", {
      agent: "claude",
      status: "working",
    })
    endTool("claude", "schedule", "tc-19", "ok")
    expect(useAgentStore.getState().cacheInvalidations).toEqual([
      { kind: "session_running", sessionId: "sid-19", running: true },
      { kind: "scheduler" },
    ])
  })

  it("scheduler event is queued before done event (and survives the done)", () => {
    useAgentStore.setState({ sessionId: "sid-20" })
    primeBlock("claude", "schedule", "tc-20", { task: "test" })
    endTool("claude", "schedule", "tc-20", "ok")
    useAgentStore.getState()._handleSSEEvent("done", {})
    // Event was queued during tool_end; done() does not clear the queue
    // (only newSession() and the bridge drain do). done also queues a
    // running-flag patch so running indicators clear.
    expect(useAgentStore.getState().cacheInvalidations).toEqual([
      { kind: "scheduler" },
      { kind: "session_running", sessionId: "sid-20", running: false },
    ])
  })
})
