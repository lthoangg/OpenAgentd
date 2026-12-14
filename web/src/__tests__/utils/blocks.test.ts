import { describe, it, expect, mock } from "bun:test";
import {
  mergeBlocks,
  appendThinking,
  appendText,
  initTool,
  addTool,
  completeTool,
  appendToolOutputInto,
  LIVE_OUTPUT_MAX_LINES,
  startCompaction,
  appendCompactionContentInto,
  endCompaction,
  countBlocksAfter,
  liveBlockTail,
} from "@/utils/blocks";
import type { ContentBlock } from "@/api/types";

// The stream writes in place (``…Into``); these copies give each case a
// fresh array and keep the original when nothing matched.
function appendToolOutput(blocks: ContentBlock[], name: string, toolCallId: string | undefined, text: string): ContentBlock[] {
  const next = [...blocks];
  return appendToolOutputInto(next, name, toolCallId, text) ? next : blocks;
}
function appendCompactionContent(blocks: ContentBlock[], text: string): ContentBlock[] {
  const next = [...blocks];
  return appendCompactionContentInto(next, text) ? next : blocks;
}

describe("countBlocksAfter", () => {
  const block = (id: string, content = id, type: ContentBlock["type"] = "text"): ContentBlock => ({ id, type, content });

  it("counts what follows the block, skipping chunks that render nothing", () => {
    const blocks = [block("a"), block("b"), block("blank", " "), block("c", "", "tool")];
    expect(countBlocksAfter(blocks, "a")).toBe(2);
    expect(countBlocksAfter(blocks, "c")).toBe(0);
  });

  it("is null once the block is gone", () => {
    expect(countBlocksAfter([block("a")], "missing")).toBeNull();
  });

  it("counts across the finalized blocks and the live tail without merging them", () => {
    const finalized = [block("a"), block("b")];
    const live = [block("blank", " "), block("c"), block("d")];
    expect(countBlocksAfter(finalized, "a", live)).toBe(3);
    expect(countBlocksAfter(finalized, "c", live)).toBe(1);
    expect(countBlocksAfter(finalized, "missing", live)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// mergeBlocks
// ---------------------------------------------------------------------------

describe("mergeBlocks", () => {
  it("reads the confirmed history once, not on every streamed update", () => {
    // A long confirmed turn: 300 tool steps since the prompt.
    const rows: ContentBlock[] = [{ id: "u1", type: "user", content: "go" }]
    for (let i = 0; i < 300; i++) rows.push({ id: `t${i}`, type: "tool", content: "", toolCallId: `c${i}`, toolDone: true })
    let reads = 0
    const blocks = new Proxy(rows, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads += 1
        return Reflect.get(target, key, receiver)
      },
    })
    liveBlockTail(blocks, [{ id: "live", type: "text", content: "Th" }])
    reads = 0
    // The next flush: the history is the same array, the live text grew.
    liveBlockTail(blocks, [{ id: "live", type: "text", content: "Thinking" }])
    expect(reads).toBeLessThan(10)
  });

  it("returns finalized blocks by reference when current blocks are empty", () => {
    const blocks: ContentBlock[] = [{ id: "b1", type: "text", content: "done" }];
    const result = mergeBlocks(blocks, []);
    expect(result).toBe(blocks);
  });

  it("returns current blocks by reference when finalized blocks are empty", () => {
    const currentBlocks: ContentBlock[] = [{ id: "c1", type: "text", content: "live" }];
    const result = mergeBlocks([], currentBlocks);
    expect(result).toBe(currentBlocks);
  });

  it("returns a merged copy when both arrays contain blocks", () => {
    const blocks: ContentBlock[] = [{ id: "b1", type: "text", content: "done" }];
    const currentBlocks: ContentBlock[] = [{ id: "c1", type: "text", content: "live" }];
    const result = mergeBlocks(blocks, currentBlocks);
    expect(result).not.toBe(blocks);
    expect(result).not.toBe(currentBlocks);
    expect(result).toEqual([...blocks, ...currentBlocks]);
  });

  it("drops a live block whose id already exists in the confirmed set instead of rendering it twice", () => {
    // Defensive net at the one place that actually renders: block ids are
    // now stable identifiers (server message id for user blocks; message-
    // or toolCall-derived for assistant sub-blocks — see parseAgentBlocks),
    // so an id collision here can only mean "same message, appears in both
    // arrays" — never a coincidence. Confirmed wins; the live duplicate is
    // dropped rather than trusting every upstream reconciliation path to
    // have already removed it.
    const blocks: ContentBlock[] = [{ id: "shared", type: "user", content: "hi" }];
    const currentBlocks: ContentBlock[] = [
      { id: "shared", type: "user", content: "hi" },
      { id: "c1", type: "text", content: "live" },
    ];
    const result = mergeBlocks(blocks, currentBlocks);
    expect(result).toEqual([
      { id: "shared", type: "user", content: "hi" },
      { id: "c1", type: "text", content: "live" },
    ]);
  });

  it("returns confirmed blocks by reference when every live block is already covered by id", () => {
    const blocks: ContentBlock[] = [{ id: "shared", type: "user", content: "hi" }];
    const currentBlocks: ContentBlock[] = [{ id: "shared", type: "user", content: "hi" }];
    const result = mergeBlocks(blocks, currentBlocks);
    expect(result).toBe(blocks);
  });

  it("keeps a live steer whose text an earlier confirmed message already used", () => {
    // A steer read mid-turn lands in currentBlocks under its server id. Matching
    // it to the confirmed transcript by text hid it for as long as the turn ran
    // whenever the session had said "continue" or "yes" before.
    const blocks: ContentBlock[] = [
      { id: "srv-1", type: "user", content: "continue" },
      { id: "a-1", type: "text", content: "working" },
    ];
    const currentBlocks: ContentBlock[] = [{ id: "srv-2", type: "user", content: "continue" }];

    expect(mergeBlocks(blocks, currentBlocks).map((b) => b.id)).toEqual(["srv-1", "a-1", "srv-2"]);
  });

  it("still drops an optimistic user bubble once its persisted row has loaded", () => {
    const blocks: ContentBlock[] = [{ id: "srv-1", type: "user", content: "hello" }];
    const currentBlocks: ContentBlock[] = [{ id: "user-1700000000000", type: "user", content: "hello" }];

    expect(mergeBlocks(blocks, currentBlocks)).toBe(blocks);
  });

  it("dedupes a tool card that is live-in-progress in currentBlocks and already reconciled into blocks", () => {
    // End-to-end of the initTool -> mergeBlocks loop: a live tool block's id
    // is its toolCallId (initTool), and parseAgentBlocks gives the same
    // toolCallId to the persisted tool block once confirmed — so the same
    // in-flight tool card never renders twice across that transition.
    const live = initTool([], "web_search", "tc-42");
    const confirmed: ContentBlock[] = [
      { id: "tc-42", type: "tool", content: "", toolName: "web_search", toolDone: true, toolCallId: "tc-42" },
    ];
    const result = mergeBlocks(confirmed, live);
    expect(result).toHaveLength(1);
    expect(result[0].toolDone).toBe(true); // the confirmed (finished) copy wins
  });

  it("keeps deduping correctly across repeated calls that reuse the same confirmed array", () => {
    // The confirmed-id set is cached on the `blocks` array identity, because
    // during streaming `blocks` is stable while `currentBlocks` grows once per
    // frame. A stale or shared cache entry here would either drop live blocks
    // or render duplicates, so exercise several frames against one array.
    const blocks: ContentBlock[] = [
      { id: "shared", type: "user", content: "hi" },
      { id: "b1", type: "text", content: "done" },
    ];

    const frame1 = mergeBlocks(blocks, [{ id: "shared", type: "user", content: "hi" }]);
    expect(frame1).toBe(blocks); // fully covered by id

    const frame2 = mergeBlocks(blocks, [
      { id: "shared", type: "user", content: "hi" },
      { id: "live-1", type: "text", content: "a" },
    ]);
    expect(frame2.map((b) => b.id)).toEqual(["shared", "b1", "live-1"]);

    const frame3 = mergeBlocks(blocks, [
      { id: "shared", type: "user", content: "hi" },
      { id: "live-1", type: "text", content: "ab" },
      { id: "live-2", type: "tool", content: "" },
    ]);
    expect(frame3.map((b) => b.id)).toEqual(["shared", "b1", "live-1", "live-2"]);
  });

  it("does not reuse a cached id set across different confirmed arrays", () => {
    const first: ContentBlock[] = [{ id: "a", type: "text", content: "1" }];
    const second: ContentBlock[] = [{ id: "b", type: "text", content: "2" }];
    const live: ContentBlock[] = [{ id: "a", type: "text", content: "1" }];

    expect(mergeBlocks(first, live)).toBe(first); // "a" is confirmed here
    // "a" is NOT confirmed in `second`, so it must survive the merge.
    expect(mergeBlocks(second, live).map((b) => b.id)).toEqual(["b", "a"]);
  });
});

// ---------------------------------------------------------------------------
// appendThinking
// ---------------------------------------------------------------------------

describe("appendThinking", () => {
  it("creates new thinking block when blocks is empty", () => {
    const result = appendThinking([], "hello");
    expect(result).toHaveLength(1);
    expect(result[0].type).toBe("thinking");
    expect(result[0].content).toBe("hello");
  });

  it("appends to last thinking block", () => {
    const blocks: ContentBlock[] = [{ id: "t1", type: "thinking", content: "hello" }];
    const result = appendThinking(blocks, " world");
    expect(result).toHaveLength(1);
    expect(result[0].content).toBe("hello world");
  });

  it("creates new block when last is text type", () => {
    const blocks: ContentBlock[] = [{ id: "t1", type: "text", content: "hello" }];
    const result = appendThinking(blocks, "thought");
    expect(result).toHaveLength(2);
    expect(result[1].type).toBe("thinking");
  });

  it("replaces instead of doubling when a reconnect replays the full accumulated thinking (reconnect replay dedup)", () => {
    // The backend resends the *entire* accumulated turn text as one chunk
    // when a client (re)attaches mid-stream (see memory_stream_store.attach).
    // A live delta is a short new fragment; a replay chunk already contains
    // everything rendered so far as a prefix. The caller signals that an
    // attach just happened via the third argument.
    const blocks: ContentBlock[] = [{ id: "t1", type: "thinking", content: "Let me check" }];
    const result = appendThinking(blocks, "Let me check the docs first", true);
    expect(result).toHaveLength(1);
    expect(result[0].content).toBe("Let me check the docs first");
  });

  it("does not double an exact-equal replay when a reconnect lands with no new tokens since disconnect", () => {
    const blocks: ContentBlock[] = [{ id: "t1", type: "thinking", content: "Checking the docs" }];
    const result = appendThinking(blocks, "Checking the docs", true);
    expect(result).toHaveLength(1);
    expect(result[0].content).toBe("Checking the docs");
  });

  it("appends a genuine delta that repeats the accumulated thinking when no attach is pending", () => {
    const blocks: ContentBlock[] = [{ id: "t1", type: "thinking", content: "Hmm" }];
    const result = appendThinking(blocks, "Hmm");
    expect(result[0].content).toBe("HmmHmm");
  });

  it("preserves existing blocks", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "text", content: "first" },
      { id: "t2", type: "thinking", content: "thought" },
    ];
    const result = appendThinking(blocks, " more");
    expect(result).toHaveLength(2);
    expect(result[1].content).toBe("thought more");
  });
});

// ---------------------------------------------------------------------------
// appendText
// ---------------------------------------------------------------------------

describe("appendText", () => {
  it("creates new text block when empty", () => {
    const result = appendText([], "hello");
    expect(result).toHaveLength(1);
    expect(result[0].type).toBe("text");
    expect(result[0].content).toBe("hello");
  });

  it("appends to last text block", () => {
    const blocks: ContentBlock[] = [{ id: "t1", type: "text", content: "hello" }];
    const result = appendText(blocks, " world");
    expect(result).toHaveLength(1);
    expect(result[0].content).toBe("hello world");
  });

  it("creates new text block when last is thinking", () => {
    const blocks: ContentBlock[] = [{ id: "t1", type: "thinking", content: "hmm" }];
    const result = appendText(blocks, "answer");
    expect(result).toHaveLength(2);
    expect(result[1].type).toBe("text");
  });

  it("creates new text block when last is tool", () => {
    const blocks: ContentBlock[] = [{ id: "t1", type: "tool", content: "", toolName: "search", toolDone: false }];
    const result = appendText(blocks, "result");
    expect(result).toHaveLength(2);
    expect(result[1].type).toBe("text");
  });

  it("replaces instead of doubling when a reconnect replays the full accumulated text (reconnect replay dedup)", () => {
    // Same protocol behavior as the thinking accumulator: a reconnect mid-turn
    // resends the whole text so far as one MessageEvent. Blindly appending it
    // (as a live delta would) doubles everything already rendered — this is
    // the "duplicate messages during streaming, fixed by reload" report.
    const blocks: ContentBlock[] = [{ id: "t1", type: "text", content: "The answer is" }];
    const result = appendText(blocks, "The answer is 42.", true);
    expect(result).toHaveLength(1);
    expect(result[0].content).toBe("The answer is 42.");
  });

  it("still appends a short live delta that happens to not extend the last block", () => {
    const blocks: ContentBlock[] = [{ id: "t1", type: "text", content: "Hello" }];
    const result = appendText(blocks, " world");
    expect(result[0].content).toBe("Hello world");
  });

  it("does not double an exact-equal replay when a reconnect lands with no new tokens since disconnect", () => {
    // A fast reconnect blip can land before the model emits its next token —
    // the replayed snapshot is then byte-for-byte identical to what the
    // client already rendered, not longer. A strict length > check still
    // doubles this case; the fix must treat equal-and-matching as a replay too.
    const blocks: ContentBlock[] = [{ id: "t1", type: "text", content: "Hello there" }];
    const result = appendText(blocks, "Hello there", true);
    expect(result).toHaveLength(1);
    expect(result[0].content).toBe("Hello there");
  });

  // A prefix match is ambiguous: it means "replay" only when an attach just
  // happened. Outside that window these are genuine deltas, and treating them
  // as replays silently swallowed real tokens — a `---` rule streamed as three
  // `-` chunks rendered as `-`, and `**bold**` lost a marker.
  it("appends genuine deltas that repeat the accumulated text when no attach is pending", () => {
    const cases: Array<[string, string, string]> = [
      ["*", "*", "**"],
      ["\n", "\n", "\n\n"],
      ["  ", "  ", "    "],
      ["ha", "ha", "haha"],
      ["-", "- ", "-- "],
      ["a", "ab", "aab"],
    ];
    for (const [existing, delta, expected] of cases) {
      const blocks: ContentBlock[] = [{ id: "t1", type: "text", content: existing }];
      expect(appendText(blocks, delta)[0].content).toBe(expected);
    }
  });

  it("builds a markdown horizontal rule from three single-dash deltas", () => {
    let blocks = appendText([], "-");
    blocks = appendText(blocks, "-");
    blocks = appendText(blocks, "-");
    expect(blocks[0].content).toBe("---");
  });
});

// ---------------------------------------------------------------------------
// initTool
// ---------------------------------------------------------------------------

describe("initTool", () => {
  it("adds pending tool block with realtime start timestamp", () => {
    const before = Date.now();
    const result = initTool([], "web_search", "tc1");
    const after = Date.now();
    expect(result).toHaveLength(1);
    expect(result[0].type).toBe("tool");
    expect(result[0].toolName).toBe("web_search");
    expect(result[0].toolDone).toBe(false);
    expect(result[0].toolCallId).toBe("tc1");
    expect(result[0].toolArgs).toBeUndefined();
    expect(result[0].startedAt).toBeGreaterThanOrEqual(before);
    expect(result[0].startedAt).toBeLessThanOrEqual(after);
    // Block id reuses the toolCallId directly — parseAgentBlocks gives the
    // eventual persisted tool block the same id, so mergeBlocks' render-
    // boundary dedup can actually catch a live/confirmed duplicate for tools.
    expect(result[0].id).toBe("tc1");
  });

  it("falls back to a generated id when no toolCallId is provided", () => {
    const result = initTool([], "read_file");
    expect(result[0].id).toBeTruthy();
    expect(result[0].toolCallId).toBeUndefined();
  });

  it("appends to existing blocks", () => {
    const blocks: ContentBlock[] = [{ id: "t1", type: "text", content: "hi" }];
    const result = initTool(blocks, "read_file");
    expect(result).toHaveLength(2);
  });

  it("skips duplicate — same toolCallId already exists (reconnect replay dedup)", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "web_search", toolDone: false, toolCallId: "tc1" },
    ];
    const result = initTool(blocks, "web_search", "tc1");
    expect(result).toHaveLength(1); // no duplicate added
    expect(result).toBe(blocks);    // initTool returns original array ref unchanged
  });

  it("adds new block when toolCallId differs", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "web_search", toolDone: false, toolCallId: "tc1" },
    ];
    const result = initTool(blocks, "web_search", "tc2");
    expect(result).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// addTool
// ---------------------------------------------------------------------------

describe("addTool", () => {
  it("fills args on matching block by toolCallId", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "web_search", toolArgs: undefined, toolDone: false, toolCallId: "tc1" },
    ];
    const result = addTool(blocks, "web_search", '{"q":"test"}', "tc1");
    expect(result[0].toolArgs).toBe('{"q":"test"}');
    expect(result[0].toolDone).toBe(false);
  });

  it("skips args update if block already has args (reconnect replay dedup)", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "web_search", toolArgs: '{"q":"original"}', toolDone: false, toolCallId: "tc1" },
    ];
    const result = addTool(blocks, "web_search", '{"q":"replay"}', "tc1");
    expect(result[0].toolArgs).toBe('{"q":"original"}'); // Me keep original
    expect(result).toHaveLength(1); // no duplicate added
  });

  it("fills args on matching block by name when no toolCallId", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "web_search", toolArgs: undefined, toolDone: false },
    ];
    const result = addTool(blocks, "web_search", '{"q":"test"}');
    expect(result[0].toolArgs).toBe('{"q":"test"}');
  });

  it("creates new block as fallback when no match found", () => {
    const result = addTool([], "web_search", '{"q":"x"}', "tc-missing");
    expect(result).toHaveLength(1);
    expect(result[0].toolArgs).toBe('{"q":"x"}');
  });

  it("matches last incomplete block by name in LIFO order", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "web_search", toolArgs: undefined, toolDone: false, toolCallId: "tc-first" },
      { id: "t2", type: "tool", content: "", toolName: "web_search", toolArgs: undefined, toolDone: false, toolCallId: "tc-second" },
    ];
    const result = addTool(blocks, "web_search", '{"q":"x"}', "tc-second");
    // Only tc-second gets args
    expect(result[0].toolArgs).toBeUndefined();
    expect(result[1].toolArgs).toBe('{"q":"x"}');
  });
});

// ---------------------------------------------------------------------------
// completeTool
// ---------------------------------------------------------------------------

describe("completeTool", () => {
  it("marks tool done by toolCallId and stores duration", () => {
    const startedAt = 1000;
    const completedAt = 1456;
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "web_search", toolDone: false, toolCallId: "tc1", startedAt },
    ];
    const result = completeTool(blocks, "web_search", "tc1", "results", 500, undefined, completedAt);
    expect(result[0].toolDone).toBe(true);
    expect(result[0].toolResult).toBe("results");
    // durationMs is client elapsed (completedAt - startedAt), not the server value
    expect(result[0].durationMs).toBe(456);
    // server execution time stored separately
    expect(result[0].serverDurationMs).toBe(500);
  });

  it("falls back to serverDurationMs for durationMs when startedAt is absent", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "web_search", toolDone: false, toolCallId: "tc1" },
    ];
    const result = completeTool(blocks, "web_search", "tc1", "results", 456);
    expect(result[0].toolDone).toBe(true);
    expect(result[0].serverDurationMs).toBe(456);
    // No startedAt → durationMs falls back to existing block.durationMs (undefined here)
    expect(result[0].durationMs).toBeUndefined();
  });

  it("falls back to name when toolCallId not matched", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "web_search", toolDone: false, toolCallId: "other-id" },
    ];
    const result = completeTool(blocks, "web_search", undefined, "ok");
    expect(result[0].toolDone).toBe(true);
  });

  it("handles parallel calls — marks correct one by toolCallId", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "web_search", toolDone: false, toolCallId: "tc-A" },
      { id: "t2", type: "tool", content: "", toolName: "web_search", toolDone: false, toolCallId: "tc-B" },
    ];
    const result = completeTool(blocks, "web_search", "tc-A", "result-A");
    expect(result[0].toolDone).toBe(true);
    expect(result[0].toolResult).toBe("result-A");
    expect(result[1].toolDone).toBe(false);
  });

  it("returns blocks unchanged when no match", () => {
    const blocks: ContentBlock[] = [{ id: "t1", type: "text", content: "hi" }];
    const result = completeTool(blocks, "web_search", "tc1", "ok");
    expect(result).toEqual(blocks);
  });

  it("skips if block already done (reconnect replay dedup)", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "web_search", toolDone: true, toolResult: "original", toolCallId: "tc1" },
    ];
    const result = completeTool(blocks, "web_search", "tc1", "replay");
    expect(result[0].toolResult).toBe("original"); // Me keep original, not overwrite
    expect(result).toHaveLength(1); // no duplicate added
  });
});

// ---------------------------------------------------------------------------
// appendToolOutput
// ---------------------------------------------------------------------------

describe("appendToolOutput", () => {
  it("appends output to matching tool block", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "shell", toolDone: false, toolCallId: "tc1", toolOutput: "hello" },
    ];
    const result = appendToolOutput(blocks, "shell", "tc1", " world");
    expect(result[0].toolOutput).toBe("hello world");
  });

  it("truncates live tool output to recent lines when it gets too large", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "shell", toolDone: false, toolCallId: "tc1", toolOutput: "" },
    ];
    // Generate more than the retained live-output line budget.
    const count = LIVE_OUTPUT_MAX_LINES + 50;
    const lines = Array.from({ length: count }, (_, i) => `line ${i}`).join("\n");
    const result = appendToolOutput(blocks, "shell", "tc1", lines);

    const output = result[0].toolOutput || "";
    expect(output).toContain("... [truncated live output] ...");
    const outputLines = output.split("\n");
    // Should be 1 header line + LIVE_OUTPUT_MAX_LINES lines of output
    expect(outputLines.length).toBe(LIVE_OUTPUT_MAX_LINES + 1);
    expect(outputLines[1]).toBe(`line ${count - LIVE_OUTPUT_MAX_LINES}`);
    expect(outputLines[LIVE_OUTPUT_MAX_LINES]).toBe(`line ${count - 1}`);
  });

  it("does not truncate when exactly at the retained-line boundary", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "shell", toolDone: false, toolCallId: "tc1", toolOutput: "" },
    ];
    // N lines (N-1 newlines) — must NOT trigger truncation.
    const lines = Array.from({ length: LIVE_OUTPUT_MAX_LINES }, (_, i) => `line ${i}`).join("\n");
    const result = appendToolOutput(blocks, "shell", "tc1", lines);
    expect(result[0].toolOutput).toBe(lines);
    expect(result[0].toolOutput).not.toContain("truncated");
  });

  it("truncates at one line over the boundary", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "shell", toolDone: false, toolCallId: "tc1", toolOutput: "" },
    ];
    const lines = Array.from({ length: LIVE_OUTPUT_MAX_LINES + 1 }, (_, i) => `line ${i}`).join("\n");
    const result = appendToolOutput(blocks, "shell", "tc1", lines);
    const output = result[0].toolOutput || "";
    expect(output).toContain("... [truncated live output] ...");
    const outputLines = output.split("\n");
    expect(outputLines.length).toBe(LIVE_OUTPUT_MAX_LINES + 1); // header + retained lines
    expect(outputLines[1]).toBe("line 1");
    expect(outputLines[LIVE_OUTPUT_MAX_LINES]).toBe(`line ${LIVE_OUTPUT_MAX_LINES}`);
  });

  it("handles output with no newlines at all", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "shell", toolDone: false, toolCallId: "tc1", toolOutput: "" },
    ];
    const result = appendToolOutput(blocks, "shell", "tc1", "single line, no newline");
    expect(result[0].toolOutput).toBe("single line, no newline");
  });

  it("truncates by byte length even when line count is under the limit", () => {
    const blocks: ContentBlock[] = [
      { id: "t1", type: "tool", content: "", toolName: "shell", toolDone: false, toolCallId: "tc1", toolOutput: "" },
    ];
    // A single line far exceeding max chars — line-count check doesn't
    // fire (only 1 line), but the byte-length truncation must still apply.
    const longLine = "x".repeat(120_000);
    const result = appendToolOutput(blocks, "shell", "tc1", longLine);
    const output = result[0].toolOutput || "";
    expect(output).toContain("... [truncated live output] ...");
    expect(output.length).toBeLessThan(120_000);
    expect(output.endsWith("x")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// compaction lifecycle
// ---------------------------------------------------------------------------

describe("startCompaction", () => {
  it("appends a fresh compacting block", () => {
    const result = startCompaction([]);
    expect(result).toHaveLength(1);
    expect(result[0].type).toBe("compaction");
    expect(result[0].extra?.state).toBe("compacting");
  });

  it("appends when there are prior non-compaction blocks but no previous compaction", () => {
    // lastCompactionIndex === -1 with non-empty blocks → same append-to-tail path
    const blocks: ContentBlock[] = [
      { id: "t1", type: "text", content: "before" },
      { id: "t2", type: "text", content: "more" },
    ];
    const result = startCompaction(blocks);
    expect(result).toHaveLength(3);
    expect(result[2].type).toBe("compaction");
    expect(result[2].extra?.state).toBe("compacting");
    expect(result[0].id).toBe("t1");
    expect(result[1].id).toBe("t2");
  });

  it("is idempotent when the trailing block is already compacting (replay)", () => {
    const blocks: ContentBlock[] = [
      { id: "c1", type: "compaction", content: "half", extra: { state: "compacting" } },
    ];
    const result = startCompaction(blocks);
    expect(result).toBe(blocks); // same reference, no mutation
  });

  it("still appends if the trailing compaction block already finished", () => {
    const blocks: ContentBlock[] = [
      { id: "c1", type: "compaction", content: "done", extra: { state: "compacted" } },
    ];
    const result = startCompaction(blocks);
    expect(result).toHaveLength(2);
    expect(result[1].extra?.state).toBe("compacting");
  });

  // ── ordering: compaction inserted BEFORE live content blocks ─────────────
  // When summarization fires mid-turn the store holds finalized blocks that
  // already include some streaming content after the previous compaction
  // boundary.  startCompaction must insert the new marker right after the
  // last compaction block, NOT after those live blocks.

  it("appends a new compacting block after content since the previous compaction", () => {
    const blocks: ContentBlock[] = [
      { id: "c1", type: "compaction", content: "old summary", extra: { state: "compacted" } },
      { id: "t1", type: "text", content: "later A" },
      { id: "t2", type: "text", content: "later B" },
    ];
    const result = startCompaction(blocks);
    expect(result).toHaveLength(4);
    expect(result.slice(0, 3).map((block) => block.id)).toEqual(["c1", "t1", "t2"]);
    expect(result[3].type).toBe("compaction");
    expect(result[3].extra?.state).toBe("compacting");
  });

  it("is idempotent on replay even when live blocks follow the compacting marker", () => {
    // [compacting, live-text]  — reconnect re-emits start; must not duplicate
    const blocks: ContentBlock[] = [
      { id: "c1", type: "compaction", content: "half", extra: { state: "compacting" } },
      { id: "t1", type: "text", content: "live" },
    ];
    const result = startCompaction(blocks);
    expect(result).toBe(blocks);
    expect(result).toHaveLength(2);
  });
});

describe("appendCompactionContent", () => {
  it("appends streaming text to the trailing compacting block", () => {
    const blocks: ContentBlock[] = [
      { id: "c1", type: "compaction", content: "Hello ", extra: { state: "compacting" } },
    ];
    const result = appendCompactionContent(blocks, "world");
    expect(result[0].content).toBe("Hello world");
  });

  it("drops the chunk when no compacting block exists", () => {
    const blocks: ContentBlock[] = [{ id: "t1", type: "text", content: "x" }];
    const result = appendCompactionContent(blocks, "ignored");
    expect(result).toBe(blocks);
  });

  it("does not touch a compacted (done) block", () => {
    const blocks: ContentBlock[] = [
      { id: "c1", type: "compaction", content: "done", extra: { state: "compacted" } },
    ];
    const result = appendCompactionContent(blocks, " more");
    expect(result[0].content).toBe("done");
  });

  it("targets the last compacting block when multiple compaction blocks exist", () => {
    // First is compacted (old summary), second is the in-flight one
    const blocks: ContentBlock[] = [
      { id: "c1", type: "compaction", content: "old", extra: { state: "compacted" } },
      { id: "c2", type: "compaction", content: "new ", extra: { state: "compacting" } },
    ];
    const result = appendCompactionContent(blocks, "delta");
    expect(result[0].content).toBe("old");   // untouched
    expect(result[1].content).toBe("new delta"); // updated
  });

  // ── ordering: compacting block is NOT the last block ─────────────────────
  // After startCompaction inserts the marker before live content, subsequent
  // summarization_content deltas must still find and update it even though
  // live text blocks sit after it in the array.

  it("updates the compacting block even when live text blocks follow it", () => {
    const blocks: ContentBlock[] = [
      { id: "c1", type: "compaction", content: "so far ", extra: { state: "compacting" } },
      { id: "t1", type: "text", content: "live response" },
    ];
    const result = appendCompactionContent(blocks, "more");
    expect(result[0].content).toBe("so far more"); // compaction block updated
    expect(result[1].content).toBe("live response"); // live block untouched
    expect(result[1].id).toBe("t1");
  });

  it("preserves block order — only the compacting block changes", () => {
    const blocks: ContentBlock[] = [
      { id: "u1", type: "user", content: "question" },
      { id: "c1", type: "compaction", content: "A", extra: { state: "compacting" } },
      { id: "t1", type: "text", content: "streaming" },
    ];
    const result = appendCompactionContent(blocks, "B");
    expect(result.map((b) => b.id)).toEqual(["u1", "c1", "t1"]);
    expect(result[1].content).toBe("AB");
    expect(result[0].content).toBe("question");
    expect(result[2].content).toBe("streaming");
  });
});

describe("endCompaction", () => {
  it("keeps a forced compaction forced from start to end", () => {
    const started = startCompaction([], true);
    expect(started[0].extra).toEqual({ state: "compacting", forced: true });
    expect(endCompaction(started, "s", false)[0].extra).toEqual({ state: "compacted", forced: true });
    // Reconnect after start was missed: the end frame carries the mark.
    expect(endCompaction([], "s", false, true)[0].extra).toEqual({ state: "compacted", forced: true });
    expect(endCompaction(startCompaction([]), "s", false)[0].extra).toEqual({ state: "compacted" });
  });

  it("flips the trailing compacting block to compacted and overwrites content", () => {
    const blocks: ContentBlock[] = [
      { id: "c1", type: "compaction", content: "partial", extra: { state: "compacting" } },
    ];
    const result = endCompaction(blocks, "final summary", false);
    expect(result[0].extra?.state).toBe("compacted");
    expect(result[0].content).toBe("final summary");
    expect(result[0].extra?.error).toBeUndefined();
  });

  it("sets error flag on failure", () => {
    const blocks: ContentBlock[] = [
      { id: "c1", type: "compaction", content: "", extra: { state: "compacting" } },
    ];
    const result = endCompaction(blocks, "", true);
    expect(result[0].extra?.state).toBe("compacted");
    expect(result[0].extra?.error).toBe(true);
  });

  it("synthesizes a completed block when no in-flight one exists", () => {
    const result = endCompaction([], "summary", false);
    expect(result).toHaveLength(1);
    expect(result[0].type).toBe("compaction");
    expect(result[0].extra?.state).toBe("compacted");
    expect(result[0].content).toBe("summary");
  });

  it("keeps existing content when summary is empty", () => {
    const blocks: ContentBlock[] = [
      { id: "c1", type: "compaction", content: "streamed", extra: { state: "compacting" } },
    ];
    const result = endCompaction(blocks, "", false);
    expect(result[0].content).toBe("streamed");
  });

  // ── ordering: compacting block is NOT the last block ─────────────────────
  // endCompaction must flip the right block and leave live blocks in place.

  it("flips the compacting block even when live text blocks follow it", () => {
    const blocks: ContentBlock[] = [
      { id: "c1", type: "compaction", content: "streamed summary", extra: { state: "compacting" } },
      { id: "t1", type: "text", content: "live response" },
    ];
    const result = endCompaction(blocks, "final summary", false);
    expect(result).toHaveLength(2);
    expect(result[0].extra?.state).toBe("compacted");
    expect(result[0].content).toBe("final summary");
    expect(result[1].id).toBe("t1"); // live block position unchanged
    expect(result[1].content).toBe("live response");
  });

  it("preserves full block order after end", () => {
    const blocks: ContentBlock[] = [
      { id: "u1", type: "user", content: "question" },
      { id: "c1", type: "compaction", content: "partial", extra: { state: "compacting" } },
      { id: "t1", type: "text", content: "streaming" },
      { id: "t2", type: "text", content: "more" },
    ];
    const result = endCompaction(blocks, "done", false);
    expect(result.map((b) => b.id)).toEqual(["u1", "c1", "t1", "t2"]);
    expect(result[1].extra?.state).toBe("compacted");
    expect(result[1].content).toBe("done");
  });

  it("targets the last compacting block when a previous compacted block also exists", () => {
    const blocks: ContentBlock[] = [
      { id: "c1", type: "compaction", content: "old summary", extra: { state: "compacted" } },
      { id: "c2", type: "compaction", content: "partial", extra: { state: "compacting" } },
    ];
    const result = endCompaction(blocks, "final", false);
    expect(result[0].content).toBe("old summary");   // untouched
    expect(result[0].extra?.state).toBe("compacted");
    expect(result[1].content).toBe("final");          // updated
    expect(result[1].extra?.state).toBe("compacted");
  });

  it("error flag set even when live blocks follow the compacting block", () => {
    const blocks: ContentBlock[] = [
      { id: "c1", type: "compaction", content: "partial", extra: { state: "compacting" } },
      { id: "t1", type: "text", content: "live" },
    ];
    const result = endCompaction(blocks, "", true);
    expect(result[0].extra?.state).toBe("compacted");
    expect(result[0].extra?.error).toBe(true);
    expect(result[1].id).toBe("t1"); // live block untouched
  });
});

describe("liveBlockTail safety net", () => {
  const user = (id: string, content: string): ContentBlock => ({ id, type: "user", content });
  const text = (id: string, content: string): ContentBlock => ({ id, type: "text", content });
  const tool = (id: string, toolCallId: string): ContentBlock => ({ id, type: "tool", content: "", toolName: "shell", toolCallId });

  it("drops a live copy of a step this turn already confirmed under another id", () => {
    const blocks = [user("u1", "go"), text("block-a", "The third command printed three."), tool("t3", "call-3")];
    const live = [text("block-b", "The third command printed three."), tool("t3-live", "call-3"), text("block-c", "Next step coming.")];

    expect(liveBlockTail(blocks, live).map((b) => b.id)).toEqual(["block-c"]);
  });

  it("keeps a reply that repeats one from an earlier turn", () => {
    const blocks = [user("u1", "go"), text("a1", "All tests passed, nothing to fix."), user("u2", "again")];
    const live = [text("a2", "All tests passed, nothing to fix.")];

    expect(liveBlockTail(blocks, live).map((b) => b.id)).toEqual(["a2"]);
  });

  it("keeps short repeated text such as a one-word answer", () => {
    const blocks = [user("u1", "go"), text("a1", "Done.")];
    const live = [text("a2", "Done.")];

    expect(liveBlockTail(blocks, live).map((b) => b.id)).toEqual(["a2"]);
  });

  it("warns once per dropped duplicate", () => {
    const warn = mock(() => {});
    const original = console.warn;
    console.warn = warn;
    try {
      const blocks = [user("u1", "go"), tool("t9", "call-9")];
      const live = [tool("t9-live", "call-9")];
      liveBlockTail(blocks, live);
      liveBlockTail(blocks, live);
    } finally {
      console.warn = original;
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe("transcript_duplicate_block");
  });
});
