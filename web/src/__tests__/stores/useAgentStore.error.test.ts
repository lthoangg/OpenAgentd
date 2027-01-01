import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { agentStream } from "../helpers/agent-stream";
import type { Toast } from "@/stores/useToastStore";
import { inferErrorTitle, useAgentStore } from "@/stores/useAgentStore";
import { useToastStore } from "@/stores/useToastStore";
import { runOf, isRunLive } from '@/stores/useAgentStore/run-state'
import { linkOf } from '@/stores/useAgentStore/link-state'
import { NO_FAILURES, failureOf, failuresWith } from '@/stores/useAgentStore/failure-state'

const INITIAL_TEAM_STATE = {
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
  _abortController: null,
  _reconnectTimer: null as ReturnType<typeof setTimeout> | null,
  _sessionGeneration: 0,
  cacheInvalidations: [],
};

const realPush = useToastStore.getState().push;
const realDismiss = useToastStore.getState().dismiss;

beforeEach(() => {
  useAgentStore.setState(INITIAL_TEAM_STATE);
  useToastStore.setState({ toasts: [], push: realPush, dismiss: realDismiss });
});

afterEach(() => {
  // Wipe any toasts added by the subscriber during the test so they don't
  // leak into subsequent test files that also check useToastStore.
  useToastStore.setState({ toasts: [], push: realPush, dismiss: realDismiss });
});

describe("_handleSSEEvent: done", () => {
  it("keeps one retry notice while a call keeps retrying", () => {
    useAgentStore.setState({ agentStreams: { lead: agentStream({ status: "working" }) } });
    const retry = (attempt: number) =>
      useAgentStore.getState()._handleSSEEvent("provider_status", {
        agent: "lead",
        status: "retrying",
        attempt,
        max_attempts: null,
        delay_seconds: 4,
        error_type: "RemoteProtocolError",
      });
    retry(1);
    retry(2);
    retry(3);

    const blocks = useAgentStore.getState().agentStreams.lead.currentBlocks;
    expect(blocks).toHaveLength(1);
    expect(blocks[0].extra?.attempt).toBe(3);
  });

  it("preserves error status", () => {
    useAgentStore.setState({
      sessionRun: runOf(true),
      agentStreams: {
        lead: agentStream({ status: "error" }),
      },
    });

    useAgentStore.getState()._handleSSEEvent("done", {});

    expect(useAgentStore.getState().agentStreams.lead.status).toBe("error");
  });

  it("resets working streams to idle", () => {
    useAgentStore.setState({
      sessionRun: runOf(true),
      agentStreams: {
        lead: agentStream({ status: "working" }),
      },
    });

    useAgentStore.getState()._handleSSEEvent("done", {});

    expect(useAgentStore.getState().agentStreams.lead.status).toBe("idle");
  });

  it("keeps idle streams idle", () => {
    useAgentStore.setState({
      sessionRun: runOf(true),
      agentStreams: {
        lead: agentStream({ status: "idle" }),
      },
    });

    useAgentStore.getState()._handleSSEEvent("done", {});

    expect(useAgentStore.getState().agentStreams.lead.status).toBe("idle");
  });
});

describe("team error toast subscriber", () => {
  function makePush() {
    // mock() only accepts AnyFunction; cast to the typed signature for setState
    return mock(() => "t-1") as unknown as (t: Omit<Toast, "id">, durationMs?: number | null) => string;
  }

  it("pushes an error toast when error changes from null to a string", () => {
    const push = makePush();
    useToastStore.setState({ ...useToastStore.getState(), push });

    useAgentStore.setState({ failureSlots: NO_FAILURES });
    useAgentStore.setState({ failureSlots: failuresWith('stream', "boom") });

    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith({
      tone: "error",
      title: "The agent stopped",
      description: "boom",
    });
  });

  it("does not push a toast when the same error is set twice", () => {
    const push = makePush();
    useToastStore.setState({ ...useToastStore.getState(), push });

    useAgentStore.setState({ failureSlots: NO_FAILURES });
    useAgentStore.setState({ failureSlots: failuresWith('stream', "boom") });
    useAgentStore.setState({ failureSlots: failuresWith('stream', "boom") });

    expect(push).toHaveBeenCalledTimes(1);
  });

  it("does not push a toast when error is cleared", () => {
    const push = makePush();
    useToastStore.setState({ ...useToastStore.getState(), push });

    useAgentStore.setState({ failureSlots: NO_FAILURES });
    useAgentStore.setState({ failureSlots: failuresWith('stream', "boom") });
    useAgentStore.setState({ failureSlots: NO_FAILURES });

    expect(push).toHaveBeenCalledTimes(1);
  });

  it("pushes structured error toast with custom title for non-provider errors", () => {
    const push = makePush();
    useToastStore.setState({ ...useToastStore.getState(), push });

    useAgentStore.setState({ failureSlots: NO_FAILURES });
    useAgentStore.setState({
      failureSlots: failuresWith('stream', {
        title: "Tool Execution Failed",
        message: "Command execution timed out after 60s",
        category: "system",
        code: "tool_execution_failed",
      }),
    });

    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith({
      tone: "error",
      title: "Tool Execution Failed",
      description: "Command execution timed out after 60s",
    });
  });

  it("skips floating toasts for provider errors so they stay in-transcript", () => {
    const push = makePush();
    useToastStore.setState({ ...useToastStore.getState(), push });

    useAgentStore.setState({ failureSlots: NO_FAILURES });
    useAgentStore.setState({
      failureSlots: failuresWith('stream', {
        title: "Rate Limit Exceeded",
        message: "429 Too Many Requests from Anthropic API",
        category: "provider",
        code: "provider_rate_limit",
      }),
    });

    expect(push).not.toHaveBeenCalled();
  });

  it("says to stop the agent before an undo or redo, and offers Stop", async () => {
    const push = makePush();
    useToastStore.setState({ ...useToastStore.getState(), push });
    useAgentStore.setState({ sessionId: "s-1", sessionRun: runOf(true) });

    await useAgentStore.getState().undoAgent();
    await useAgentStore.getState().redoAgent();

    expect(push).toHaveBeenCalledWith({
      tone: "error",
      title: "Stop the agent first, then undo",
      action: { label: "Stop", onAction: expect.any(Function) },
    });
    expect(push).toHaveBeenCalledWith({
      tone: "error",
      title: "Stop the agent first, then redo",
      action: { label: "Stop", onAction: expect.any(Function) },
    });
  });

  it("shows one line when the reason would only repeat the title", () => {
    const push = makePush();
    useToastStore.setState({ ...useToastStore.getState(), push });

    useAgentStore.setState({ failureSlots: failuresWith('queue', { title: "Couldn't take it back", message: "Couldn't take it back" }) });

    expect(push).toHaveBeenCalledWith({ tone: "error", title: "Couldn't take it back" });
  });

  it("raises no toast for a message that did not go out: the message box says it", () => {
    const push = makePush();
    useToastStore.setState({ ...useToastStore.getState(), push });
    useAgentStore.setState({ failureSlots: NO_FAILURES });

    useAgentStore.setState({ failureSlots: failuresWith('send', { title: "Couldn't send the message", message: "Failed to fetch" }) });

    expect(push).not.toHaveBeenCalled();
  });
});

describe("inferErrorTitle", () => {
  it("titles the two categories that can arrive without a title", () => {
    expect(inferErrorTitle("something", "provider")).toBe("Provider error");
    expect(inferErrorTitle("something", "network")).toBe("Network error");
  });

  it("infers title from message contents", () => {
    expect(inferErrorTitle("Rate limit hit")).toBe("Rate limit exceeded");
    expect(inferErrorTitle("Invalid API key provided")).toBe("Provider authentication failed");
    expect(inferErrorTitle("Failed to fetch stream")).toBe("Can't reach the server");
    expect(inferErrorTitle("Failed to compact session")).toBe("Couldn't summarize earlier messages");
    expect(inferErrorTitle("boom")).toBe("The agent stopped");
  });
});

describe("_handleSSEEvent structured error handling", () => {
  it("parses structured error events into store state", () => {
    useAgentStore.setState({ failureSlots: NO_FAILURES, sessionRun: runOf(true) });

    useAgentStore.getState()._handleSSEEvent("error", {
      title: "Provider Connection Failed",
      message: "anthropic connection timed out",
      category: "network",
      code: "provider_connection_failed",
    });

    const err = failureOf(useAgentStore.getState(), 'stream');
    expect(typeof err).toBe("object");
    expect(err).toEqual({
      title: "Provider Connection Failed",
      message: "anthropic connection timed out",
      category: "network",
      code: "provider_connection_failed",
      agent: undefined,
    });
    expect(isRunLive(useAgentStore.getState().sessionRun)).toBe(false);
  });

  it("keeps the hosted model's reset time on the error block, from the error event and from the status", () => {
    for (const [event, data] of [
      ["error", { title: "Hosted model", message: "allowance used up", category: "provider", code: "usage_limit_reached", resets_at: 1797783068 }],
      ["agent_status", { agent: "lead", status: "error", metadata: { title: "Hosted model", message: "allowance used up", category: "provider", code: "usage_limit_reached", resets_at: 1797783068 } }],
    ] as const) {
      useAgentStore.setState({ failureSlots: NO_FAILURES, leadName: "lead", agentStreams: { lead: agentStream({ status: "working" }) } });
      useAgentStore.getState()._handleSSEEvent(event, { ...data });
      const stream = useAgentStore.getState().agentStreams.lead;
      const block = [...stream.blocks, ...stream.currentBlocks].find((b) => b.type === "provider_status");
      expect(block?.extra).toMatchObject({ code: "usage_limit_reached", resets_at: 1797783068 });
    }
  });

  it("surfaces agent_status error into store error state when not set", () => {
    useAgentStore.setState({ failureSlots: NO_FAILURES });

    useAgentStore.getState()._handleSSEEvent("agent_status", {
      agent: "executor#1",
      status: "error",
      metadata: {
        title: "Tool Execution Failed",
        message: "Shell command timed out after 60s",
        category: "tool",
        code: "tool_execution_failed",
      },
    });

    const err = failureOf(useAgentStore.getState(), 'stream');
    expect(typeof err).toBe("object");
    expect(err).toEqual({
      title: "Tool Execution Failed",
      message: "Shell command timed out after 60s",
      category: "tool",
      code: "tool_execution_failed",
      agent: "executor#1",
    });
  });

  it("appends provider error blocks directly to blocks and preserves them", () => {
    useAgentStore.setState({
      leadName: "lead",
      agentStreams: {
        lead: {
          blocks: [],
          currentBlocks: [],
          status: "working",
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 },
          model: null,
          lastError: null,
          currentText: "",
          currentThinking: "",
        },
      },
    });

    useAgentStore.getState()._handleSSEEvent("error", {
      title: "Rate Limit Exceeded",
      message: "429 Too Many Requests",
      category: "provider",
      code: "provider_rate_limit",
    });

    const leadStream = useAgentStore.getState().agentStreams["lead"];
    expect(leadStream.blocks.length).toBe(1);
    expect(leadStream.blocks[0].type).toBe("provider_status");
    expect(leadStream.blocks[0].extra?.title).toBe("Rate Limit Exceeded");

    // Firing done or clearing currentBlocks does not erase the committed error block
    useAgentStore.getState()._handleSSEEvent("done", {});
    expect(useAgentStore.getState().agentStreams["lead"].blocks.length).toBe(1);
  });

  it("surfaces agent_status quota error into provider_status error block and lastError", () => {
    useAgentStore.setState({
      leadName: "code",
      agentStreams: {
        code: {
          blocks: [],
          currentBlocks: [],
          status: "working",
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 },
          model: null,
          lastError: null,
          currentText: "",
          currentThinking: "",
        },
      },
    });

    const quotaMsg = "The configured LLM provider quota is exhausted. Reset in 26d 6h, which exceeds the maximum auto-wait of 1d.";
    useAgentStore.getState()._handleSSEEvent("agent_status", {
      agent: "code",
      status: "error",
      message: quotaMsg,
      title: "Rate Limit Exceeded",
      code: "provider_rate_limit",
      category: "provider",
    });

    const codeStream = useAgentStore.getState().agentStreams["code"];
    expect(codeStream.status).toBe("error");
    expect(codeStream.lastError).toBe(quotaMsg);
    expect(codeStream.blocks.length).toBe(1);
    expect(codeStream.blocks[0].type).toBe("provider_status");
    expect(codeStream.blocks[0].content).toBe(quotaMsg);
    expect(codeStream.blocks[0].extra?.status).toBe("error");
    expect(codeStream.blocks[0].extra?.title).toBe("Rate Limit Exceeded");
  });

  it("keeps an error's details on its block, whichever event brings it first", () => {
    const stream = () => ({
      blocks: [],
      currentBlocks: [],
      status: "working" as const,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 },
      model: null,
      lastError: null,
      currentText: "",
      currentThinking: "",
    });
    const failure = {
      title: "openai:gpt-5 is unavailable",
      message: "It answered with an error 5 times in a row (HTTP 503).",
      category: "provider",
      code: "provider_unavailable",
      details: "Server error '503 Service Unavailable' for url 'https://api.openai.com/v1/responses'",
    };

    useAgentStore.setState({ leadName: "code", agentStreams: { code: stream() } });
    useAgentStore.getState()._handleSSEEvent("error", failure);
    expect(useAgentStore.getState().agentStreams["code"].blocks[0].extra?.details).toBe(failure.details);

    useAgentStore.setState({ failureSlots: NO_FAILURES, leadName: "code", agentStreams: { code: stream() } });
    useAgentStore.getState()._handleSSEEvent("agent_status", { agent: "code", status: "error", metadata: failure });
    expect(useAgentStore.getState().agentStreams["code"].blocks[0].extra?.details).toBe(failure.details);
  });

  it("puts the error a turn ended on after the retries that led to it", () => {
    // The events of a turn whose provider answered 503 until the retries ran
    // out, as the server sends them.
    const failure = {
      agent: "code",
      title: "router9:test-model is unavailable",
      message: "It answered with an error 5 times in a row (HTTP 503). Your messages and the files changed so far are kept.",
      code: "provider_unavailable",
      category: "provider",
    };
    const call = { agent: "code", model: "router9:test-model", max_attempts: 5, error_type: "HTTPStatusError", status_code: 503, message: null };
    useAgentStore.setState({ leadName: "code", sessionRun: runOf(true), agentStreams: { code: agentStream({ status: "working" }) } });
    const send = useAgentStore.getState()._handleSSEEvent;

    send("provider_status", { ...call, status: "retrying", attempt: 2, delay_seconds: 2.6 });
    send("provider_status", { ...call, status: "retrying", attempt: 3, delay_seconds: 7.3 });
    send("provider_status", { ...call, status: "exhausted", attempt: null, delay_seconds: null });
    send("agent_status", { ...failure, status: "error" });
    send("error", failure);
    send("done", {});

    const stream = useAgentStore.getState().agentStreams["code"];
    expect(stream.currentBlocks).toEqual([]);
    expect(stream.blocks.map((b) => b.extra?.status)).toEqual(["retrying", "exhausted", "error"]);
  });
});
