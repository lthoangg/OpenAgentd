/**
 * Drives the agent store's tool lifecycle through `_handleSSEEvent`, for the
 * suites that check what a finished tool refreshes (files, Git, todos,
 * schedules).
 */
import { useAgentStore } from "@/stores/useAgentStore"
import { runOf } from "@/stores/useAgentStore/run-state"
import { linkOf } from "@/stores/useAgentStore/link-state"
import { NO_FAILURES } from "@/stores/useAgentStore/failure-state"

/**
 * No session, streams, workspace or queued invalidations, then `overrides`.
 * `_workspace` is reset too: a leaked path would turn `workspace_files`
 * events into `coding_workspace` ones.
 */
export function resetToolStore(overrides: Partial<ReturnType<typeof useAgentStore.getState>> = {}) {
  useAgentStore.setState({
    agentStreams: {},
    leadName: null,
    agentNames: [],
    liveAgentNames: null,
    sidebarOpen: false,
    sessionId: null,
    sessionTitle: null,
    sessionRun: runOf(false),
    streamLink: linkOf(false),
    failureSlots: NO_FAILURES,
    _pendingMessages: [],
    _sessionGeneration: 0,
    _workspace: null,
    cacheInvalidations: [],
    ...overrides,
  })
}

/** `tool_call` then `tool_start`: the block a later `tool_end` completes. */
export function primeBlock(agent: string, toolName: string, toolCallId: string, args: Record<string, unknown>) {
  const state = useAgentStore.getState()
  state._handleSSEEvent("tool_call", { name: toolName, agent, tool_call_id: toolCallId })
  state._handleSSEEvent("tool_start", {
    name: toolName,
    agent,
    tool_call_id: toolCallId,
    arguments: JSON.stringify(args),
  })
}

/** `tool_end` for that call with `result`. */
export function endTool(agent: string, toolName: string, toolCallId: string, result: unknown) {
  useAgentStore.getState()._handleSSEEvent("tool_end", { name: toolName, agent, tool_call_id: toolCallId, result })
}
