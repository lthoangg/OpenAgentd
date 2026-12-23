import { describe, it, expect } from "bun:test";
import { readSSE } from "@/api/sse";
import { useFakeTimers } from "../fake-timers";

/** A stream that opens and then delivers nothing: the server went silent. */
function silentResponse(): { response: Response; controller: ReadableStreamDefaultController<Uint8Array> } {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  return { response: new Response(stream, { status: 200 }), controller };
}

/** Lets the reader's pending microtasks run (no timers involved). */
async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fakeResponse(text: string): Response {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(text);
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

/** Delivers ``chunks`` as separate reads, the way a network stream does. */
function chunkedResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("readSSE", () => {
  it("reassembles lines split across reads, including a long data line and CRLF", async () => {
    const big = "x".repeat(50_000);
    const wire = `event: tool_end\r\ndata: {"result":"${big}"}\r\n\r\nevent: message\ndata: {"text":"a"}\n\ndata: {"type":"done"}\n\n`;
    // Uneven slices: a boundary inside "event:", inside the long line, and on "\r|\n".
    const cuts = [3, 20, 9000, 30000, 50020, 50023, 50030, wire.length - 2];
    const chunks: string[] = [];
    let at = 0;
    for (const cut of cuts) { chunks.push(wire.slice(at, cut)); at = cut; }
    chunks.push(wire.slice(at));

    const events: Array<{ type: string; data: unknown }> = [];
    await new Promise<void>((resolve) => {
      readSSE(chunkedResponse(chunks), {
        onEvent: (type, data) => events.push({ type, data }),
        onDone: resolve,
      });
    });

    expect(events.map((e) => e.type)).toEqual(["tool_end", "message", "done"]);
    expect((events[0].data as { result: string }).result).toBe(big);
    expect((events[1].data as { text: string }).text).toBe("a");
  });

  it("reports event-handler failures as execution errors, not malformed JSON", async () => {
    const errors: Error[] = []
    const parseErrors: Error[] = []
    await new Promise<void>((resolve) => {
      readSSE(fakeResponse('data: {}\n\n'), {
        onEvent: () => { throw new Error('handler failed') },
        onParseError: (error) => parseErrors.push(error),
        onError: (error) => { errors.push(error); resolve() },
        onDone: resolve,
      })
    })
    expect(parseErrors).toHaveLength(0)
    expect(errors[0]?.message).toBe('handler failed')
  })

  it("does not carry an event name from a frame without data into the next frame", async () => {
    const events: Array<{ type: string; data: unknown }> = []
    await new Promise<void>((resolve) => {
      readSSE(fakeResponse('event: ping\n\ndata: {"type":"done"}\n\n'), {
        onEvent: (type, data) => events.push({ type, data }),
        onDone: resolve,
      })
    })
    expect(events.map((e) => e.type)).toEqual(["done"])
  })

  it("dispatches a single event with event: and data: fields", async () => {
    const events: Array<{ type: string; data: unknown }> = [];
    let done = false;

    const text = "event: message\ndata: {\"text\":\"hello\",\"agent\":\"lead\"}\n\n";
    const res = fakeResponse(text);

    await new Promise<void>((resolve) => {
      readSSE(res, {
        onEvent: (type, data) => events.push({ type, data }),
        onDone: () => { done = true; resolve(); },
      });
    });

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("message");
    expect((events[0].data as Record<string, string>).text).toBe("hello");
    expect(done).toBe(true);
  });

  it("falls back to data.type when no event: line", async () => {
    const events: Array<{ type: string; data: unknown }> = [];

    const text = "data: {\"type\":\"session\",\"session_id\":\"abc\"}\n\n";
    const res = fakeResponse(text);

    await new Promise<void>((resolve) => {
      readSSE(res, {
        onEvent: (type, data) => events.push({ type, data }),
        onDone: () => resolve(),
      });
    });

    expect(events[0].type).toBe("session");
  });

  it("dispatches multiple events from one response", async () => {
    const events: Array<{ type: string }> = [];

    const text =
      "event: thinking\ndata: {\"text\":\"hmm\"}\n\n" +
      "event: message\ndata: {\"text\":\"ok\"}\n\n";
    const res = fakeResponse(text);

    await new Promise<void>((resolve) => {
      readSSE(res, {
        onEvent: (type) => events.push({ type }),
        onDone: () => resolve(),
      });
    });

    expect(events).toHaveLength(2);
    expect(events[0].type).toBe("thinking");
    expect(events[1].type).toBe("message");
  });

  it("calls onError when response has no body", () => {
    const errors: Error[] = [];
    const res = new Response(null, { status: 200 });
    Object.defineProperty(res, "body", { get: () => null });

    readSSE(res, {
      onEvent: () => {},
      onError: (e) => errors.push(e),
    });

    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("No response body");
  });

  it("calls onParseError for invalid JSON in data line", async () => {
    const errors: Error[] = [];
    const fatalErrors: Error[] = [];

    const text =
      "event: message\ndata: not-json\n\n" +
      "event: done\ndata: {}\n\n";
    const res = fakeResponse(text);
    const events: Array<{ type: string }> = [];

    await new Promise<void>((resolve) => {
      readSSE(res, {
        onEvent: (type) => events.push({ type }),
        onParseError: (e) => errors.push(e),
        onError: (e) => fatalErrors.push(e),
        onDone: () => resolve(),
      });
    });

    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain("SSE parse error");
    expect(fatalErrors).toHaveLength(0);
    expect(events).toEqual([{ type: "done" }]);
  });

  it("ignores AbortError from cancelled streams", async () => {
    const errors: Error[] = [];
    const stream = new ReadableStream({
      start(controller) {
        controller.error(new DOMException("aborted", "AbortError"));
      },
    });

    readSSE(new Response(stream), {
      onEvent: () => {},
      onError: (e) => errors.push(e),
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(errors).toHaveLength(0);
  });

  it("ignores id: and retry: lines", async () => {
    const events: Array<{ type: string }> = [];

    const text = "id: 123\nretry: 1000\nevent: done\ndata: {}\n\n";
    const res = fakeResponse(text);

    await new Promise<void>((resolve) => {
      readSSE(res, {
        onEvent: (type) => events.push({ type }),
        onDone: () => resolve(),
      });
    });

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("done");
  });

  it("resets event type between events", async () => {
    const events: Array<{ type: string }> = [];

    const text =
      "event: thinking\ndata: {\"text\":\"t\"}\n\n" +
      "data: {\"type\":\"message\",\"text\":\"m\"}\n\n";
    const res = fakeResponse(text);

    await new Promise<void>((resolve) => {
      readSSE(res, {
        onEvent: (type) => events.push({ type }),
        onDone: () => resolve(),
      });
    });

    expect(events[0].type).toBe("thinking");
    expect(events[1].type).toBe("message");
  });
});

describe("readSSE silence", () => {
  it("reports a stream that delivered nothing for 35 s, and again while the silence continues", () => {
    const timers = useFakeTimers();
    try {
      const { response } = silentResponse();
      let silences = 0;
      readSSE(response, { onEvent: () => {}, onSilence: () => { silences += 1; } });

      timers.tick(34_999);
      expect(silences).toBe(0);
      timers.tick(1);
      expect(silences).toBe(1);
      // Still silent: the check runs again, so a stream that died quietly
      // is noticed again, not only once.
      timers.tick(35_000);
      expect(silences).toBe(2);
    } finally {
      timers.restore();
    }
  });

  it("does not report a stream that keeps delivering", async () => {
    const timers = useFakeTimers();
    try {
      const { response, controller } = silentResponse();
      let silences = 0;
      let delivered = false;
      readSSE(response, {
        onEvent: () => { delivered = true; },
        onSilence: () => { silences += 1; },
      });

      timers.tick(30_000);
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode("data: {\"type\":\"x\"}\n\n"));
      await flush();
      expect(delivered).toBe(true);

      // The byte restarted the window: 34 s more are quiet, then it reports.
      timers.tick(34_000);
      expect(silences).toBe(0);
      timers.tick(1_000);
      expect(silences).toBe(1);
    } finally {
      timers.restore();
    }
  });

  it("marks silence as proven-dead only after the stream delivered body bytes", async () => {
    const timers = useFakeTimers();
    try {
      const { response, controller } = silentResponse();
      const reported: boolean[] = [];
      readSSE(response, { onEvent: () => {}, onSilence: (delivered) => { reported.push(delivered); } });

      // Nothing but the response headers so far: a relay may drop the
      // server's pings, so this silence proves nothing.
      timers.tick(35_000);
      expect(reported).toEqual([false]);

      // One body byte (the server's ping) proves the feed carried data…
      controller.enqueue(new TextEncoder().encode(": ping\r\n\r\n"));
      await flush();
      // …and its silence later means the feed itself is gone.
      timers.tick(35_000);
      expect(reported).toEqual([false, true]);
    } finally {
      timers.restore();
    }
  });

  it("stops reporting when the stream ends", async () => {
    const timers = useFakeTimers();
    try {
      const { response, controller } = silentResponse();
      let silences = 0;
      let ended = false;
      readSSE(response, {
        onEvent: () => {},
        onSilence: () => { silences += 1; },
        onDone: () => { ended = true; },
      });

      timers.tick(10_000);
      // The server closes the stream: the check ends with it.
      controller.close();
      await flush();
      expect(ended).toBe(true);
      timers.tick(60_000);
      expect(silences).toBe(0);
    } finally {
      timers.restore();
    }
  });
});
