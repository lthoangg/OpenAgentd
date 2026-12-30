import { describe, it, expect } from "bun:test";
import { sumUsageFromMessages, parseAgentBlocks, applyOrphanToolResults, isQueuedKind, isHeldKind, isPromptMessage, turnChangedFilesOf } from "@/utils/messages";
import type { OrphanToolResult } from "@/utils/messages";
import { turnModel } from "@/utils/turns";
import type { MessageResponse } from "@/api/types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeMsg(overrides: Partial<MessageResponse> = {}): MessageResponse {
  return {
    id: "msg-" + Math.random().toString(36).slice(2),
    role: "assistant",
    content: "hello",
    reasoning_content: null,
    tool_calls: null,
    tool_call_id: null,
    name: null,
    extra: null,
    created_at: new Date().toISOString(),
    attachments: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// sumUsageFromMessages
// ---------------------------------------------------------------------------

describe("a turn's changed files (extra.changed_files)", () => {
  it("ride on the last block of the reply that carries them", () => {
    const blocks = parseAgentBlocks([
      makeMsg({
        id: "a1",
        content: "Edited.",
        tool_calls: [{ id: "c1", type: "function", function: { name: "shell", arguments: "{}" } }],
        extra: { changed_files: [{ path: "a.txt", status: "A", additions: 1, deletions: 0 }] },
      }),
    ]);
    expect(blocks.map((b) => b.turnChangedFiles)).toEqual([undefined, [{ path: "a.txt", status: "A", additions: 1, deletions: 0 }]]);
  });

  it("keeps only rows that name a file and a status", () => {
    expect(turnChangedFilesOf([{ path: "a", status: "M" }, { path: "", status: "A" }, { path: "b", status: "R" }, "c", null])).toEqual([
      { path: "a", status: "M", additions: 0, deletions: 0 },
    ]);
    expect(turnChangedFilesOf(undefined)).toBeUndefined();
    expect(turnChangedFilesOf({})).toBeUndefined();
  });
});

describe("a stopped turn (extra.interrupted)", () => {
  it("marks the last block of the reply the server marked interrupted", () => {
    const blocks = parseAgentBlocks([
      makeMsg({
        id: "a1",
        content: "Working on it",
        tool_calls: [{ id: "c1", type: "function", function: { name: "shell", arguments: "{}" } }],
        extra: { interrupted: true },
      }),
    ]);
    expect(blocks.map((b) => b.turnInterrupted)).toEqual([undefined, true]);
  });

  it("leaves a finished reply unmarked", () => {
    expect(parseAgentBlocks([makeMsg({ id: "a1", content: "Done." })]).map((b) => b.turnInterrupted)).toEqual([undefined]);
  });
});

describe("sumUsageFromMessages", () => {
  it("returns zeros when no messages", () => {
    const result = sumUsageFromMessages([]);
    expect(result).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cachedTokens: 0,
      estimatedCostUsd: 0,
    });
  });

  it("returns zeros when no assistant messages have usage", () => {
    const msgs = [makeMsg({ extra: null }), makeMsg({ role: "user" })];
    const result = sumUsageFromMessages(msgs);
    expect(result.totalTokens).toBe(0);
  });

  it("sums single assistant message with usage", () => {
    const msgs = [makeMsg({ extra: { usage: { input: 100, output: 40, cache: 10 } } })];
    const result = sumUsageFromMessages(msgs);
    expect(result.promptTokens).toBe(100);
    expect(result.completionTokens).toBe(40);
    expect(result.totalTokens).toBe(140);
    expect(result.cachedTokens).toBe(10);
  });

  it("uses last turn input for promptTokens, sums output, uses last turn cache", () => {
    // Me input = latest turn only (context window size), output = cumulative, cache = latest
    const msgs = [
      makeMsg({ extra: { usage: { input: 50, output: 20, cache: 0 } } }),
      makeMsg({ extra: { usage: { input: 80, output: 30, cache: 5 } } }),
    ];
    const result = sumUsageFromMessages(msgs);
    expect(result.promptTokens).toBe(80);      // latest turn input only
    expect(result.completionTokens).toBe(50);  // sum: 20 + 30
    expect(result.totalTokens).toBe(130);      // latest input + total output
    expect(result.cachedTokens).toBe(5);       // latest turn cache only
  });

  it("keeps an exact running sum of cost across assistant messages", () => {
    const msgs = [
      makeMsg({ extra: { usage: { input: 10, output: 5, cost: { estimated_usd: 0.0012 } } } }),
      makeMsg({ extra: { usage: { input: 20, output: 8, cost: { estimated_usd: 0.0023 } } } }),
    ];

    expect(sumUsageFromMessages(msgs).estimatedCostUsd).toBe(0.0035);
  });

  it("supports estimated_cost_usd directly on usage or extra", () => {
    const msgs = [
      makeMsg({ extra: { usage: { input: 10, output: 5, estimated_cost_usd: 0.0015 } } }),
      makeMsg({ extra: { usage: { input: 20, output: 8 }, estimated_cost_usd: 0.0025 } }),
      makeMsg({ extra: { estimated_cost_usd: 0.003 } }),
      makeMsg({ extra: { cost: { estimated_usd: 0.001 } } }),
    ];

    expect(sumUsageFromMessages(msgs).estimatedCostUsd).toBe(0.008);
  });

  it("restores the running session cost across 100 assistant messages", () => {
    const msgs = Array.from({ length: 100 }, (_, turn) => makeMsg({
      created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, turn)).toISOString(),
      extra: { usage: { input: (turn + 1) * 10, output: 5, cost: { estimated_usd: 0.0012 } } },
    }));

    expect(sumUsageFromMessages(msgs).estimatedCostUsd).toBe(0.12);
  });

  it("skips non-assistant messages", () => {
    const msgs = [
      makeMsg({ role: "user", extra: { usage: { input: 999, output: 999, cache: 0 } } }),
      makeMsg({ role: "tool", extra: { usage: { input: 999, output: 999, cache: 0 } } }),
      makeMsg({ role: "assistant", extra: { usage: { input: 10, output: 5, cache: 0 } } }),
    ];
    const result = sumUsageFromMessages(msgs);
    expect(result.promptTokens).toBe(10);
    expect(result.totalTokens).toBe(15);
  });

  it("treats missing cache field as 0", () => {
    const msgs = [makeMsg({ extra: { usage: { input: 10, output: 5 } } })];
    const result = sumUsageFromMessages(msgs);
    expect(result.cachedTokens).toBe(0);
  });

  it("skips hidden messages (not filtered here — caller responsibility)", () => {
    // sumUsageFromMessages does NOT filter any rows — it trusts the caller
    // and sums all assistant msgs
    const msgs = [makeMsg({ extra: { usage: { input: 10, output: 5, cache: 0 } } })];
    const result = sumUsageFromMessages(msgs);
    // Me still counts hidden messages — this matches DatabaseHook behaviour (all turns are stored)
    expect(result.totalTokens).toBe(15);
  });

  // ── Compaction (summary rows carry the summariser call's usage) ──────────

  it("includes the compaction cost persisted on the summary message", () => {
    const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
    const msgs = [
      makeMsg({ created_at: t(1), extra: { usage: { input: 100, output: 20, cost: { estimated_usd: 0.001 } } } }),
      makeMsg({ role: "user", kind: "summary", created_at: t(2), extra: { usage: { input: 9000, output: 50, cost: { estimated_usd: 0.0005 } } } }),
      makeMsg({ created_at: t(3), extra: { usage: { input: 200, output: 30, cache: 40, cost: { estimated_usd: 0.002 } } } }),
    ];
    const result = sumUsageFromMessages(msgs);
    // Running sum = turn A + compaction S + turn B — nothing dropped.
    expect(result.estimatedCostUsd).toBe(0.0035);
    // Output accumulates the summary's generation, matching the live meter.
    expect(result.completionTokens).toBe(100);
    // The summary's input is the PRE-compaction context — it must never
    // define the displayed context size or cache read.
    expect(result.promptTokens).toBe(200);
    expect(result.cachedTokens).toBe(40);
  });

  it("summary as newest row sets promptTokens to summary output so compaction reduction is immediately visible", () => {
    const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
    const msgs = [
      makeMsg({ created_at: t(1), extra: { usage: { input: 500, output: 20, cache: 10, cost: { estimated_usd: 0.001 } } } }),
      makeMsg({ role: "user", kind: "summary", created_at: t(2), extra: { usage: { input: 250000, output: 400, cache: 200000, cost: { estimated_usd: 0.0005 } } } }),
    ];
    const result = sumUsageFromMessages(msgs);
    expect(result.estimatedCostUsd).toBe(0.0015);
    expect(result.promptTokens).toBe(400);
    expect(result.cachedTokens).toBe(200000);
    expect(result.cachedPercent).toBe(80.0);
    expect(result.completionTokens).toBe(420);
    expect(result.totalTokens).toBe(820);
  });

  it("keeps the running sum across multiple turns and compactions", () => {
    const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
    const msgs = [
      makeMsg({ created_at: t(1), extra: { usage: { input: 100, output: 10, cost: { estimated_usd: 0.001 } } } }),
      makeMsg({ role: "user", kind: "summary", created_at: t(2), extra: { usage: { input: 5000, output: 40, cost: { estimated_usd: 0.0004 } } } }),
      makeMsg({ created_at: t(3), extra: { usage: { input: 150, output: 20, cost: { estimated_usd: 0.002 } } } }),
      makeMsg({ role: "user", kind: "summary", created_at: t(4), extra: { usage: { input: 6000, output: 50, cost: { estimated_usd: 0.0006 } } } }),
      makeMsg({ created_at: t(5), extra: { usage: { input: 200, output: 30, cost: { estimated_usd: 0.003 } } } }),
    ];
    expect(sumUsageFromMessages(msgs).estimatedCostUsd).toBe(0.007);
  });

  it("summary message without usage contributes nothing (pre-fix rows)", () => {
    const msgs = [
      makeMsg({ extra: { usage: { input: 100, output: 20, cost: { estimated_usd: 0.001 } } } }),
      makeMsg({ role: "user", kind: "summary", extra: null }),
    ];
    const result = sumUsageFromMessages(msgs);
    expect(result.estimatedCostUsd).toBe(0.001);
    expect(result.completionTokens).toBe(20);
  });
});

// ---------------------------------------------------------------------------
// parseAgentBlocks — basic coverage
// ---------------------------------------------------------------------------

describe("parseAgentBlocks", () => {
  it("returns empty array for empty input", () => {
    expect(parseAgentBlocks([])).toEqual([]);
  });

  it("converts user message to type:user block", () => {
    const msgs = [makeMsg({ role: "user", content: "hello team" })];
    const blocks = parseAgentBlocks(msgs);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("user");
    expect(blocks[0].content).toBe("hello team");
  });

  it("preserves user message model metadata while normalising routing fields", () => {
    const msgs = [makeMsg({
      role: "user",
      content: "hello team",
      extra: {
        routing: { from_agents: ["planner#1"] },
        model: "openrouter:anthropic/claude-sonnet-4.5",
        thinking_level: "medium",
      },
    })];
    const blocks = parseAgentBlocks(msgs);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].extra?.from_agent).toBe("planner#1");
    expect(blocks[0].extra?.model).toBe("openrouter:anthropic/claude-sonnet-4.5");
    expect(blocks[0].extra?.thinking_level).toBe("medium");
  });

  it("does not invent model metadata for legacy user messages", () => {
    const msgs = [makeMsg({ role: "user", content: "legacy", extra: null })];
    const blocks = parseAgentBlocks(msgs);
    expect(blocks[0].extra).toBeUndefined();
  });

  it("converts assistant message to text block", () => {
    const msgs = [makeMsg({ role: "assistant", content: "here is my answer" })];
    const blocks = parseAgentBlocks(msgs);
    const textBlock = blocks.find((b) => b.type === "text");
    expect(textBlock).toBeDefined();
    expect(textBlock?.content).toBe("here is my answer");
  });

  it("keeps the account that answered a saved reply, with text or only a tool call", () => {
    const extra = { model: "openai:gpt-5", credential_label: "Work" };
    const call = { id: "c1", type: "function" as const, function: { name: "shell", arguments: "{}" } };
    for (const msg of [makeMsg({ role: "assistant", content: "a", extra }), makeMsg({ role: "assistant", content: null, tool_calls: [call], extra })]) {
      expect(parseAgentBlocks([msg])[0].extra).toEqual(extra);
    }
  });

  it("keeps the thinking level an assistant row ran with beside its model", () => {
    const [withLevel, withoutLevel] = [
      makeMsg({ role: "assistant", content: "a", extra: { model: "openai:gpt-5", thinking_level: "high" } }),
      makeMsg({ role: "assistant", content: "b", extra: { model: "openai:gpt-5" } }),
    ].map((msg) => parseAgentBlocks([msg])[0]);
    expect(withLevel.extra).toEqual({ model: "openai:gpt-5", thinking_level: "high" });
    expect(withoutLevel.extra).toEqual({ model: "openai:gpt-5" });
  });

  it("names the model on a reply that has no text, so its prompt still shows it", () => {
    const blocks = parseAgentBlocks([makeMsg({
      role: "assistant",
      content: "",
      reasoning_content: "let me ask",
      tool_calls: [{ id: "call-1", type: "function", function: { name: "ask_human", arguments: "{}" } }],
      extra: { model: "openai:gpt-5", thinking_level: "high" },
    })]);
    expect(blocks.map((b) => b.type)).toEqual(["thinking", "tool"]);
    expect(turnModel(blocks)).toEqual({ model: "openai:gpt-5", thinkingLevel: "high" });
  });

  it("carries a message's output tokens and cost on exactly one of its blocks", () => {
    const blocks = parseAgentBlocks([makeMsg({
      role: "assistant",
      content: "answer",
      reasoning_content: "thinking",
      tool_calls: [{ id: "tc-u", type: "function", function: { name: "read", arguments: "{}" } }],
      extra: { usage: { input: 900, output: 120, cost: { estimated_usd: 0.012 } } },
    })]);
    const withUsage = blocks.filter((b) => b.usage);
    expect(withUsage).toHaveLength(1);
    expect(withUsage[0].type).toBe("text");
    expect(withUsage[0].usage).toEqual({ outputTokens: 120, costUsd: 0.012, inputTokens: 900 });
  });

  it("puts usage on the first block when a message has no prose", () => {
    const blocks = parseAgentBlocks([makeMsg({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "tc-v", type: "function", function: { name: "read", arguments: "{}" } }],
      extra: { usage: { output: 40 } },
    })]);
    expect(blocks[0].usage).toEqual({ outputTokens: 40, costUsd: 0 });
  });

  it("derives text/thinking/tool block ids from the message id instead of a random one, so re-parsing the same message is idempotent", () => {
    // A random id per parse (generateBlockId()) meant the *same* persisted
    // message produced a *different* block id on every loadSession()/
    // reconcileTurnTail() call — no stable identity for React keys or for
    // mergeBlocks' defensive id-based dedup to key off. Deriving from the
    // message's own (stable, server-issued) id fixes that for free.
    const msg = makeMsg({
      id: "msg-fixed-1",
      role: "assistant",
      content: "the answer",
      reasoning_content: "thinking it through",
      tool_calls: [{ id: "tc-1", type: "function", function: { name: "web_search", arguments: "{}" } }],
    });

    const first = parseAgentBlocks([msg]);
    const second = parseAgentBlocks([msg]);

    expect(first.map((b) => b.id)).toEqual(second.map((b) => b.id));
    // text/thinking ids trace back to the message; the tool id reuses the
    // tool call's own (already stable) id rather than the message id.
    const byType = (t: string) => first.find((b) => b.type === t);
    expect(byType("text")?.id).toContain("msg-fixed-1");
    expect(byType("thinking")?.id).toContain("msg-fixed-1");
    expect(byType("tool")?.id).toBe("tc-1");
    // thinking / text / tool blocks from the same message get distinct ids.
    expect(new Set(first.map((b) => b.id)).size).toBe(first.length);
  });

  it("uses the tool call's own id as the tool block id (already the stable toolCallId used for matching elsewhere)", () => {
    const msg = makeMsg({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "tc-abc", type: "function", function: { name: "web_search", arguments: "{}" } }],
    });
    const blocks = parseAgentBlocks([msg]);
    const toolBlock = blocks.find((b) => b.type === "tool");
    expect(toolBlock?.id).toBe("tc-abc");
  });

  it("converts reasoning_content to thinking block", () => {
    const msgs = [makeMsg({ role: "assistant", reasoning_content: "let me think", content: null })];
    const blocks = parseAgentBlocks(msgs);
    expect(blocks[0].type).toBe("thinking");
    expect(blocks[0].content).toBe("let me think");
  });

  it("renders summary messages as compaction divider blocks (legacy prefix stripped)", () => {
    const msgs = [makeMsg({
      kind: "summary",
      role: "assistant",
      content: "[Summary of earlier conversation]\nthe gist",
    })];
    const blocks = parseAgentBlocks(msgs);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("compaction");
    expect(blocks[0].extra?.state).toBe("compacted");
    // Legacy DB rows (pre-2026-05) carried this prefix — still stripped on read.
    expect(blocks[0].content).toBe("the gist");
  });

  it("renders new-style summary rows verbatim (no prefix in DB)", () => {
    const msgs = [makeMsg({
      kind: "summary",
      role: "user",
      content: "## Goal\nDo the thing.\n\n## Progress\nDone.",
    })];
    const blocks = parseAgentBlocks(msgs);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("compaction");
    expect(blocks[0].extra?.state).toBe("compacted");
    expect(blocks[0].content).toBe("## Goal\nDo the thing.\n\n## Progress\nDone.");
  });

  it("summary with null content produces empty compaction block", () => {
    const msgs = [makeMsg({ kind: "summary", role: "user", content: null as unknown as string })];
    const blocks = parseAgentBlocks(msgs);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("compaction");
    expect(blocks[0].content).toBe(""); // msg.content || '' → ""
  });

  it("keeps a forced (/compact or idle) summary marked forced", () => {
    const [forced] = parseAgentBlocks([makeMsg({ kind: "summary", role: "user", content: "s", extra: { forced: true } })]);
    const [auto] = parseAgentBlocks([makeMsg({ kind: "summary", role: "user", content: "s" })]);
    expect(forced.extra).toEqual({ state: "compacted", forced: true });
    expect(auto.extra).toEqual({ state: "compacted" });
  });

  it("two summary messages produce two compaction blocks in chronological order", () => {
    const t1 = new Date(Date.now() - 10000).toISOString();
    const t2 = new Date().toISOString();
    const msgs = [
      makeMsg({ kind: "summary", role: "user", content: "first summary", created_at: t1 }),
      makeMsg({ kind: "summary", role: "user", content: "second summary", created_at: t2 }),
    ];
    const blocks = parseAgentBlocks(msgs);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].type).toBe("compaction");
    expect(blocks[0].content).toBe("first summary");
    expect(blocks[1].type).toBe("compaction");
    expect(blocks[1].content).toBe("second summary");
  });

  it("summary message interleaved between user and assistant keeps position", () => {
    const base = Date.now();
    const msgs = [
      makeMsg({ role: "user", content: "question", created_at: new Date(base).toISOString() }),
      makeMsg({ kind: "summary", role: "user", content: "compacted here", created_at: new Date(base + 1).toISOString() }),
      makeMsg({ role: "assistant", content: "answer", created_at: new Date(base + 2).toISOString() }),
    ];
    const blocks = parseAgentBlocks(msgs);
    expect(blocks).toHaveLength(3);
    expect(blocks[0].type).toBe("user");
    expect(blocks[1].type).toBe("compaction");
    expect(blocks[1].content).toBe("compacted here");
    expect(blocks[2].type).toBe("text");
  });

  it("shows older messages (user sees full history)", () => {
    const msgs = [makeMsg({ role: "assistant", content: "old message" })];
    expect(parseAgentBlocks(msgs)).toHaveLength(1);
  });

  it("links tool_call to tool result via tool_call_id and restores persisted duration", () => {
    const t = new Date().toISOString();
    const msgs = [
      makeMsg({
        role: "assistant",
        content: null,
        tool_calls: [{ id: "tc1", type: "function", function: { name: "search", arguments: '{"q":"x"}' } }],
        created_at: t,
      }),
      makeMsg({
        role: "tool",
        content: "result data",
        tool_call_id: "tc1",
        extra: { duration_ms: 321 },
        created_at: t,
      }),
    ];
    const blocks = parseAgentBlocks(msgs);
    const toolBlock = blocks.find((b) => b.type === "tool");
    expect(toolBlock).toBeDefined();
    expect(toolBlock?.toolDone).toBe(true);
    expect(toolBlock?.toolResult).toBe("result data");
    // Persisted messages use server duration for both display and metric fields
    expect(toolBlock?.durationMs).toBe(321);
    expect(toolBlock?.serverDurationMs).toBe(321);
  });

  it("keeps the permission gate's mark on the tool block", () => {
    const t = new Date().toISOString();
    const blocks = parseAgentBlocks([
      makeMsg({ role: "assistant", content: null, tool_calls: [{ id: "tc1", type: "function", function: { name: "shell", arguments: "{}" } }], created_at: t }),
      makeMsg({ role: "tool", content: "Error: Denied", tool_call_id: "tc1", extra: { duration_ms: 1, permission: "denied_rule" } as unknown as MessageResponse["extra"], created_at: t }),
    ]);
    expect(blocks.find((b) => b.type === "tool")?.extra?.permission).toBe("denied_rule");
  });

  it("does not restore invalid tool durations", () => {
    const t = new Date().toISOString();
    const msgs = [
      makeMsg({
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "tc1", type: "function", function: { name: "search", arguments: "{}" } },
          { id: "tc2", type: "function", function: { name: "read", arguments: "{}" } },
          { id: "tc3", type: "function", function: { name: "write", arguments: "{}" } },
        ],
        created_at: t,
      }),
      makeMsg({ role: "tool", content: "string", tool_call_id: "tc1", extra: { duration_ms: "321" } as unknown as MessageResponse["extra"], created_at: t }),
      makeMsg({ role: "tool", content: "missing", tool_call_id: "tc2", extra: {}, created_at: t }),
      makeMsg({ role: "tool", content: "null", tool_call_id: "tc3", extra: null, created_at: t }),
    ];

    const blocks = parseAgentBlocks(msgs).filter((b) => b.type === "tool");

    expect(blocks).toHaveLength(3);
    for (const block of blocks) {
      expect(block.toolDone).toBe(true);
      expect(block.durationMs).toBeUndefined();
    }
  });

  it("sorts messages by created_at asc", () => {
    const earlier = new Date(Date.now() - 10000).toISOString();
    const later = new Date().toISOString();
    const msgs = [
      makeMsg({ role: "user", content: "second", created_at: later }),
      makeMsg({ role: "user", content: "first", created_at: earlier }),
    ];
    const blocks = parseAgentBlocks(msgs);
    expect(blocks[0].content).toBe("first");
    expect(blocks[1].content).toBe("second");
  });
});

// ---------------------------------------------------------------------------
// parseAgentBlocks — a tool the web does not know (a plugin's, a dropped one)
// ---------------------------------------------------------------------------

describe("parseAgentBlocks — unknown tools", () => {
  it("includes an unknown tool's calls in blocks", () => {
    const msgs = [makeMsg({
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "tc1", type: "function", function: { name: "plugin_tool", arguments: '{"input":"x"}' } },
      ],
    })];
    const blocks = parseAgentBlocks(msgs);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("tool");
    expect(blocks[0].toolName).toBe("plugin_tool");
  });

  it("includes an unknown tool alongside built-in ones", () => {
    const msgs = [makeMsg({
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "tc1", type: "function", function: { name: "plugin_tool", arguments: '{"input":"x"}' } },
        { id: "tc2", type: "function", function: { name: "web_search", arguments: '{"q":"test"}' } },
      ],
    })];
    const blocks = parseAgentBlocks(msgs);
    expect(blocks).toHaveLength(2);
    expect(blocks.map((b) => b.toolName)).toEqual(["plugin_tool", "web_search"]);
  });

  it("links the result onto the unknown tool's block", () => {
    const t = new Date().toISOString();
    const msgs = [
      makeMsg({
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "tc1", type: "function", function: { name: "plugin_tool", arguments: '{}' } },
        ],
        created_at: t,
      }),
      makeMsg({
        role: "tool",
        content: "Made 1 thing",
        tool_call_id: "tc1",
        created_at: t,
      }),
    ];
    const blocks = parseAgentBlocks(msgs);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].toolDone).toBe(true);
    expect(blocks[0].toolResult).toBe("Made 1 thing");
  });
});

// ---------------------------------------------------------------------------
// Orphaned tool results — call/result pairs split across a fetch boundary
// ---------------------------------------------------------------------------

describe("orphaned tool results", () => {
  it("collects a tool result whose assistant row is outside the batch", () => {
    const orphans: Record<string, OrphanToolResult> = {};
    const blocks = parseAgentBlocks(
      [
        makeMsg({
          role: "tool",
          tool_call_id: "call-1",
          content: "result text",
          extra: { duration_ms: 42 },
          created_at: "2026-01-01T00:00:01Z",
        }),
      ],
      orphans,
    );
    expect(blocks).toHaveLength(0);
    expect(orphans["call-1"]).toMatchObject({ content: "result text", serverDurationMs: 42 });
  });

  it("does not collect results that matched a card in the same batch", () => {
    const orphans: Record<string, OrphanToolResult> = {};
    const blocks = parseAgentBlocks(
      [
        makeMsg({
          role: "assistant",
          content: "",
          tool_calls: [
            { id: "call-1", type: "function", function: { name: "shell", arguments: "{}" } },
          ],
          created_at: "2026-01-01T00:00:00Z",
        }),
        makeMsg({
          role: "tool",
          tool_call_id: "call-1",
          content: "attached",
          created_at: "2026-01-01T00:00:01Z",
        }),
      ],
      orphans,
    );
    const tool = blocks.find((b) => b.type === "tool");
    expect(tool?.toolDone).toBe(true);
    expect(tool?.toolResult).toBe("attached");
    expect(Object.keys(orphans)).toHaveLength(0);
  });

  it("applyOrphanToolResults completes a matching incomplete card and consumes the orphan", () => {
    const blocks = parseAgentBlocks([
      makeMsg({
        role: "assistant",
        content: "",
        tool_calls: [
          { id: "call-1", type: "function", function: { name: "shell", arguments: "{}" } },
        ],
        created_at: "2026-01-01T00:00:00Z",
      }),
    ]);
    const orphans: Record<string, OrphanToolResult> = {
      "call-1": { content: "res", serverDurationMs: 42 },
    };

    const applied = applyOrphanToolResults(blocks, orphans);

    const tool = applied.find((b) => b.type === "tool");
    expect(tool?.toolDone).toBe(true);
    expect(tool?.toolResult).toBe("res");
    expect(tool?.serverDurationMs).toBe(42);
    expect(tool?.durationMs).toBe(42);
    expect(orphans["call-1"]).toBeUndefined();
  });

  it("applyOrphanToolResults leaves done cards and unrelated orphans alone", () => {
    const blocks = parseAgentBlocks([
      makeMsg({
        role: "assistant",
        content: "",
        tool_calls: [
          { id: "call-done", type: "function", function: { name: "shell", arguments: "{}" } },
        ],
        created_at: "2026-01-01T00:00:00Z",
      }),
      makeMsg({
        role: "tool",
        tool_call_id: "call-done",
        content: "already finished",
        created_at: "2026-01-01T00:00:01Z",
      }),
    ]);
    const orphans: Record<string, OrphanToolResult> = {
      "call-done": { content: "stale overwrite" },
      "call-elsewhere": { content: "still waiting" },
    };

    const applied = applyOrphanToolResults(blocks, orphans);

    const tool = applied.find((b) => b.type === "tool");
    expect(tool?.toolResult).toBe("already finished");
    // Consumed nothing: the done card keeps its result, the unrelated orphan stays.
    expect(orphans["call-done"]).toBeDefined();
    expect(orphans["call-elsewhere"]).toBeDefined();
  });
});

describe('queued kinds', () => {
  it('reads the queue from the row kind alone', () => {
    expect(isQueuedKind('queued')).toBe(true)
    expect(isQueuedKind('queued_held')).toBe(true)
    expect(isQueuedKind('queued_passive')).toBe(true)
    for (const kind of ['chat', 'summary', 'note', 'reverted', null, undefined]) expect(isQueuedKind(kind)).toBe(false)
    expect(isHeldKind('queued_held')).toBe(true)
    expect(isHeldKind('queued')).toBe(false)
  })

  it('keeps a queued or held row out of the transcript until it is promoted', () => {
    const row = (kind: string) => ({ id: kind, role: 'user', kind, content: 'later', created_at: '2026-01-01T00:00:00Z' }) as never
    for (const kind of ['queued', 'queued_held', 'queued_passive']) {
      expect(isPromptMessage(row(kind))).toBe(false)
      expect(parseAgentBlocks([row(kind)])).toEqual([])
    }
    expect(isPromptMessage(row('chat'))).toBe(true)
  })
})
