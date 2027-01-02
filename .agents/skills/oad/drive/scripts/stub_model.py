#!/usr/bin/env python3
"""A scripted stand-in for a model, speaking the three wire protocols the
backend uses, so a journey costs nothing and gets the same answer every run.

    stub_model.py --port 8792 --log /tmp/oad-drive/model.jsonl

| Path                     | Protocol                 | Reached through                         |
|--------------------------|--------------------------|-----------------------------------------|
| `/v1/chat/completions`   | OpenAI Chat Completions  | `local:stub` (`LOCALAI_BASE_URL`)       |
| `/v1/responses`          | OpenAI Responses         | `local:stub-responses` (opts in), or a  |
|                          |                          | model with Responses API on in Settings |
| `/v1/messages`           | Anthropic Messages       | `anthropic:stub` (`ANTHROPIC_BASE_URL`) |

Any path prefix works (`/local/v1/chat/completions`). The model list names
``stub``; under ``/local/`` (the self-hosted provider's base URL in
``drive.sh``) it also names ``stub-responses``, which the drive registry
overlay opts in to the Responses API.

What it answers is the same in every protocol, decided by the request's last
message:

- a tool result: ``Stub (<protocol>): the tool finished.``, followed on its
  own line by the first Markdown image (``![alt](path)``) the result holds,
  as a model shows a generated image in its reply
- a user message holding ``drive:shell <command>``: one ``shell`` tool call
  with that command (only when the request offers a ``shell`` tool)
- a user message holding ``drive:script <code>``: one ``script`` tool call
  that runs that code, described as ``Drive script`` (only when the request
  offers a ``script`` tool)
- a user message holding ``drive:preview <JSON arguments>``: one ``preview``
  tool call with those arguments, e.g. ``{"action": "open", "path": "a.html"}``
  (only when the request offers a ``preview`` tool)
- a user message holding ``drive:plan <JSON arguments>``: one ``plan`` tool
  call with those arguments, e.g. ``{"action": "write", "content": "# T",
  "submit": true}`` (only when the request offers ``plan``)
- a user message holding ``drive:read <JSON arguments>``: one ``read`` tool
  call with those arguments, e.g. ``{"path": "README.md"}`` (only when the
  request offers ``read``)
- a user message holding ``drive:web <JSON arguments>``: one ``web`` tool
  call with those arguments, e.g. ``{"query": "…"}`` or ``{"url": "…"}``
  (only when the request offers ``web``)
- a user message holding ``drive:patch <JSON arguments>``: one ``patch`` tool
  call with those arguments, e.g. ``{"patch_text": "*** Begin Patch\\n…"}``
  (only when the request offers ``patch``)
- a user message holding ``drive:memory <JSON arguments>``: one ``memory``
  tool call with those arguments, e.g. ``{"page": "user.md", "text": "- …"}``
  (only when the request offers ``memory``)
- a user message holding ``drive:retired <name> <JSON arguments>``: one call
  of the tool ``name`` with those arguments even though the request does not
  offer it, as an old session's history holds a call of a removed tool, e.g.
  ``drive:retired grep {"pattern": "TODO"}``
- a user message holding ``drive:team <JSON arguments>``: one ``team`` tool
  call with those arguments, e.g. ``{"message": "…"}``
  (only when the request offers ``team``). In a delegated copy's message only
  the text after its ``[You are a fork/copy of …]`` header counts, so a fork
  does not repeat its sender's directive.
- a user message holding ``drive:mcp <JSON arguments>``: one ``mcp`` tool call
  with those arguments, e.g. ``{"action": "call", "server": "openagentd-media",
  "tool": "generate_image", "arguments": {"prompt": "…"}}`` (only when the
  request offers ``mcp``)
- a user message holding ``drive:ask_human <JSON arguments>``: one ``ask_human``
  tool call with those arguments, e.g. ``{"questions": [{"question": "…",
  "header": "…"}]}`` (only when the request offers ``ask_human``)
- ``drive:shell`` followed by a JSON object passes it as the ``shell`` call's
  arguments, e.g. ``{"command": "sleep 5", "background": true, "wait": false}``
- a user message holding ``drive:limit <seconds>``: HTTP 429 with that
  ``Retry-After`` for a request whose API key starts with ``drive-limited``, the
  usual answer for any other key, so a provider with several keys moves on
  to the next one and cools the first
- a user message holding ``drive:status <4xx|5xx>``: that HTTP status for
  any key, every time (a web search provider source that fails)
- a user message holding ``drive:spent <protocol>``: once its tool has
  finished, HTTP 429 for a used-up quota on every request over that protocol
  (an account that runs out in the middle of a run); the other protocols answer
- a user message holding ``drive:think <n>``: ``n`` words of reasoning
  before each of its answers and tool calls, streamed like the reply (OpenAI
  Chat Completions only)
- a user message holding ``drive:cut <n>``: its first ``n`` streamed answers
  stop halfway, with no closing event, as when a provider or a proxy drops the
  connection; the one after them is whole
- a summary request (compaction: the last user message asks to summarise or
  update the handoff note): ``Stub summary (<protocol>): the session so far.``
  When an earlier message in the request holds ``drive:slow-summary
  <seconds>``, the answer starts that many seconds late, so a journey can act
  while "Summarizing earlier messages…" shows
- any other user message: ``Stub reply (<protocol>): <the message>``, streamed
  word by word; the first 200 characters of the message, or as many as
  ``--reply-chars`` says (a benchmark streams a long answer)
- a ``<workspace>…</workspace>`` note never counts (nor its
  ``<workspace_files>`` and ``<project_instructions>``, the
  ``<openagentd_memory>`` note, the ``<available_skills>`` and ``<agents>``
  lists, the ``<current_date>`` or the ``<attribution>`` note): the
  backend sends them as hidden notes merged into the user message after
  them, and the stub answers what the user wrote
- a request without ``stream``: the title request's own ``<message>`` text,
  cut to 40 characters, so each session is titled after its first prompt;
  ``Drive session`` for any other such request

``<protocol>`` is ``chat``, ``responses`` or ``messages``, so a transcript
shows which protocol carried the turn. Every request is appended to ``--log``
as one JSON line.

It also stands in for OpenAI Images: ``POST /v1/images/generations`` answers
``{"data": [{"b64_json": <a 1x1 PNG>}]}`` and is logged with
``"protocol": "images"``, ``"answer": ["image", <prompt>]`` (every line has an
``answer``) and the request's ``Authorization`` header, so a media plugin
pointed at the stub can be checked end to end.
"""

from __future__ import annotations

import argparse
import itertools
import json
import re
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

MODEL = "stub"
RESPONSES_MODEL = "stub-responses"
# A directive names the tool to call; the rest of its line is the tool's input.
DIRECTIVE = re.compile(r"drive:(shell|script|preview|plan|read|patch|memory|team|mcp|ask_human|web)\s+(.+)")
# A call of a tool the request does not offer: a removed one.
RETIRED = re.compile(r"drive:retired\s+(\w+)\s+(\{.+)")
# Directives whose input is the tool call's JSON arguments as written.
JSON_DIRECTIVES = ("preview", "plan", "read", "patch", "memory", "team", "mcp", "ask_human", "web")
# A 1x1 PNG, what the OpenAI Images stand-in returns.
PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
LIMIT = re.compile(r"drive:limit\s+(\d+)")
LIMITED_KEY = "drive-limited"
STATUS = re.compile(r"drive:status\s+([45]\d\d)")
SPENT = re.compile(r"drive:spent\s+(chat|responses|messages)")
THINK = re.compile(r"drive:think\s+(\d+)")
CUT = re.compile(r"drive:cut\s+(\d+)")
# How many streamed answers each `drive:cut` prompt has had cut.
_CUTS: dict[str, int] = {}
# The opening words of the backend's summary requests (`summary_request`,
# `summary_merge` in builtin_prompts.json).
SUMMARY_REQUEST = ("Summarise the conversation above", "Update the earlier handoff note")
SLOW_SUMMARY = re.compile(r"drive:slow-summary\s+(\d+(?:\.\d+)?)")
TITLE_MESSAGE = re.compile(r"<message>\s*(.*?)\s*</message>", re.S)
# The header a delegated copy's task starts with. A fork's task follows the
# sender's last prompt in one user message; the stub answers the task only,
# so a copied `drive:team` does not start the fork's own agent.
COPY_HEADER = re.compile(r"\[You are a (?:fork|copy) of [^\n]*\n")
# The hidden notes naming the session's workspace, holding its project's
# AGENTS.md and its memory, the installed skills and the date. They go out merged into the next user message, so
# the stub drops them and answers what the user wrote.
WORKSPACE_NOTE = re.compile(r"<(workspace|workspace_files|project_instructions|openagentd_memory|available_skills|agents|current_date|attribution)\b[^>]*>.*?</\1>\s*", re.S)
# A Markdown image in a tool result, which the reply after it repeats.
MARKDOWN_IMAGE = re.compile(r"!\[[^\]\n]*\]\([^)\s]+\)")
# How much of a user message a reply echoes (`--reply-chars`).
REPLY_CHARS = 200
# Each tool call gets its own id, so a session with several calls can read
# each result back by id (`/agent/<session>/tool-results/<id>`).
_CALLS = itertools.count(1)


def next_call_id(prefix: str = "call_drive") -> str:
    return f"{prefix}_{next(_CALLS)}"


def _text(content: Any) -> str:
    """The text of a message's content, whichever protocol wrote it."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(part.get("text", "") for part in content if isinstance(part, dict) and isinstance(part.get("text"), str))
    return ""


def last_tool_result(protocol: str, body: dict[str, Any]) -> str:
    """The text of the request's last message when it is a tool result."""
    if protocol == "responses":
        raw = body.get("input")
        items: list[Any] = raw if isinstance(raw, list) else []
        last = items[-1] if items else {}
        return last.get("output", "") if isinstance(last.get("output"), str) else _text(last.get("output"))
    messages = body.get("messages") or []
    last = messages[-1].get("content") if messages else None
    if protocol == "chat":
        return _text(last)
    parts = last if isinstance(last, list) else []
    return "".join(_text(p.get("content")) for p in parts if isinstance(p, dict) and p.get("type") == "tool_result")


def read_request(protocol: str, body: dict[str, Any]) -> tuple[bool, str, set[str]]:
    """``(ends with a tool result, last user text, offered tool names)``."""
    tools: list[Any] = body.get("tools") or []
    messages: list[Any]
    if protocol == "chat":
        messages = body.get("messages") or []
        after_tool = bool(messages) and messages[-1].get("role") == "tool"
        offered = {t.get("function", {}).get("name") for t in tools}
    elif protocol == "responses":
        messages = body.get("input") if isinstance(body.get("input"), list) else [{"role": "user", "content": body.get("input")}]
        after_tool = bool(messages) and messages[-1].get("type") == "function_call_output"
        offered = {t.get("name") for t in tools}
    else:  # messages
        messages = body.get("messages") or []
        last = messages[-1].get("content") if messages else None
        after_tool = isinstance(last, list) and any(isinstance(p, dict) and p.get("type") == "tool_result" for p in last)
        offered = {t.get("name") for t in tools}
    user = next((_text(m.get("content")) for m in reversed(messages) if m.get("role") == "user" and _text(m.get("content"))), "")
    return after_tool, user, {name for name in offered if name}


def plan(protocol: str, body: dict[str, Any]) -> tuple[str, str]:
    """What to answer: ``("text", reply)``, or the tool to call and its input."""
    after_tool, user, offered = read_request(protocol, body)
    if after_tool:
        image = MARKDOWN_IMAGE.search(last_tool_result(protocol, body))
        return "text", f"Stub ({protocol}): the tool finished." + (f"\n\n{image.group(0)}" if image else "")
    if user.lstrip().startswith(SUMMARY_REQUEST):
        return "text", f"Stub summary ({protocol}): the session so far."
    headers = list(COPY_HEADER.finditer(user))
    if headers:
        user = user[headers[-1].end() :]
    user = WORKSPACE_NOTE.sub("", user)
    retired = RETIRED.search(user)
    if retired and retired.group(1) not in offered:
        return retired.group(1), retired.group(2).strip()
    directive = DIRECTIVE.search(user)
    if directive and directive.group(1) in offered:
        return directive.group(1), directive.group(2).strip()
    return "text", f"Stub reply ({protocol}): {user.strip()[:REPLY_CHARS]}"


def tool_arguments(kind: str, value: str) -> str:
    """The JSON arguments of the tool call a directive asks for."""
    if kind in JSON_DIRECTIVES or value.lstrip().startswith("{"):
        return json.dumps(json.loads(value))
    return json.dumps({"command": value} if kind == "shell" else {"description": "Drive script", "code": value})


def pieces(text: str) -> list[str]:
    words = text.split(" ")
    return [word + (" " if i < len(words) - 1 else "") for i, word in enumerate(words)]


# ── One event list per protocol ──────────────────────────────────────────────
# Each entry is (SSE event name or None, JSON payload).


def chat_events(kind: str, value: str) -> list[tuple[str | None, dict]]:
    def chunk(delta: dict, finish: str | None = None) -> dict:
        choice = {"index": 0, "delta": delta, "finish_reason": finish}
        return {"id": "stub-1", "object": "chat.completion.chunk", "created": int(time.time()), "model": MODEL, "choices": [choice]}

    events = [chunk({"role": "assistant", "content": ""})]
    if kind != "text":
        call = {"index": 0, "id": next_call_id(), "type": "function", "function": {"name": kind, "arguments": tool_arguments(kind, value)}}
        events += [chunk({"tool_calls": [call]}), chunk({}, "tool_calls")]
    else:
        events += [chunk({"content": piece}) for piece in pieces(value)]
        events.append(chunk({}, "stop"))
    usage = {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30}
    events.append({"id": "stub-1", "object": "chat.completion.chunk", "model": MODEL, "choices": [], "usage": usage})
    return [(None, event) for event in events]


def thinking_chunk(text: str) -> dict:
    choice = {"index": 0, "delta": {"reasoning_content": text}, "finish_reason": None}
    return {"id": "stub-1", "object": "chat.completion.chunk", "created": int(time.time()), "model": MODEL, "choices": [choice]}


def responses_events(kind: str, value: str) -> list[tuple[str | None, dict]]:
    events: list[dict] = [{"type": "response.created", "response": {"id": "resp_stub_1", "status": "in_progress"}}]
    if kind != "text":
        arguments = tool_arguments(kind, value)
        item = {"type": "function_call", "id": "fc_stub_1", "call_id": next_call_id(), "name": kind, "arguments": ""}
        events += [
            {"type": "response.output_item.added", "output_index": 0, "item": item},
            {"type": "response.function_call_arguments.delta", "item_id": "fc_stub_1", "output_index": 0, "delta": arguments},
            {"type": "response.function_call_arguments.done", "item_id": "fc_stub_1", "output_index": 0, "arguments": arguments},
        ]
        done = {**item, "arguments": arguments, "status": "completed"}
    else:
        item = {"type": "message", "id": "msg_stub_1", "role": "assistant", "content": []}
        events.append({"type": "response.output_item.added", "output_index": 0, "item": item})
        events += [{"type": "response.output_text.delta", "item_id": "msg_stub_1", "output_index": 0, "content_index": 0, "delta": piece} for piece in pieces(value)]
        events.append({"type": "response.output_text.done", "item_id": "msg_stub_1", "output_index": 0, "content_index": 0, "text": value})
        done = {**item, "status": "completed", "content": [{"type": "output_text", "text": value, "annotations": []}]}
    events.append({"type": "response.output_item.done", "output_index": 0, "item": done})
    usage = {"input_tokens": 10, "output_tokens": 20, "total_tokens": 30}
    events.append({"type": "response.completed", "response": {"id": "resp_stub_1", "status": "completed", "model": MODEL, "output": [done], "usage": usage}})
    return [(event["type"], event) for event in events]


def messages_events(kind: str, value: str) -> list[tuple[str | None, dict]]:
    message = {"id": "msg_stub_1", "type": "message", "role": "assistant", "model": MODEL, "content": [], "stop_reason": None, "usage": {"input_tokens": 10, "output_tokens": 0}}
    events: list[dict] = [{"type": "message_start", "message": message}]
    if kind != "text":
        block = {"type": "tool_use", "id": next_call_id("toolu_drive"), "name": kind, "input": {}}
        deltas = [{"type": "input_json_delta", "partial_json": tool_arguments(kind, value)}]
        stop = "tool_use"
    else:
        block = {"type": "text", "text": ""}
        deltas = [{"type": "text_delta", "text": piece} for piece in pieces(value)]
        stop = "end_turn"
    events.append({"type": "content_block_start", "index": 0, "content_block": block})
    events += [{"type": "content_block_delta", "index": 0, "delta": delta} for delta in deltas]
    events += [
        {"type": "content_block_stop", "index": 0},
        {"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 20}},
        {"type": "message_stop"},
    ]
    return [(event["type"], event) for event in events]


def whole_reply(protocol: str, body: dict[str, Any]) -> dict:
    """The answer to a request that does not stream."""
    asked = TITLE_MESSAGE.search(read_request(protocol, body)[1])
    title = " ".join(asked.group(1).split())[:40] if asked else "Drive session"
    if protocol == "chat":
        choice = {"index": 0, "message": {"role": "assistant", "content": title}, "finish_reason": "stop"}
        return {"id": "stub-1", "object": "chat.completion", "model": MODEL, "choices": [choice], "usage": {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12}}
    if protocol == "responses":
        item = {"type": "message", "id": "msg_stub_1", "role": "assistant", "status": "completed", "content": [{"type": "output_text", "text": title, "annotations": []}]}
        return {"id": "resp_stub_1", "object": "response", "status": "completed", "model": MODEL, "output": [item], "usage": {"input_tokens": 10, "output_tokens": 2, "total_tokens": 12}}
    return {"id": "msg_stub_1", "type": "message", "role": "assistant", "model": MODEL, "content": [{"type": "text", "text": title}], "stop_reason": "end_turn", "usage": {"input_tokens": 10, "output_tokens": 2}}


PROTOCOLS = {
    "/chat/completions": ("chat", chat_events),
    "/responses": ("responses", responses_events),
    "/messages": ("messages", messages_events),
}


class Handler(BaseHTTPRequestHandler):
    log_path: Path | None = None

    def log_message(self, format: str, *args: object) -> None:  # keep stdout for the caller's own log
        return

    def _json(self, payload: dict, status: int = 200) -> None:
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:  # noqa: N802 (http.server's name)
        path = self.path.split("?", 1)[0].rstrip("/")
        if path.endswith("/api/tags"):
            self._json({"models": [{"name": MODEL, "model": MODEL}]})
        elif path.endswith("/models"):
            names = [MODEL, RESPONSES_MODEL] if path.startswith("/local/") else [MODEL]
            self._json({"object": "list", "data": [{"id": n, "object": "model", "type": "model", "display_name": n} for n in names]})
        else:
            self._json({"status": "ok"})

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length") or 0)
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            body = {}
        path = self.path.split("?", 1)[0].rstrip("/")
        if path.endswith("/images/generations"):
            if self.log_path:
                with self.log_path.open("a", encoding="utf-8") as log:
                    entry = {"ts": time.time(), "protocol": "images", "answer": ["image", str(body.get("prompt", ""))], "authorization": self.headers.get("Authorization"), "request": body}
                    log.write(json.dumps(entry) + "\n")
            self._json({"created": int(time.time()), "data": [{"b64_json": PNG_1X1}]})
            return
        match = next((entry for suffix, entry in PROTOCOLS.items() if path.endswith(suffix)), None)
        if match is None:
            self._json({"error": {"message": f"the stub does not speak {path}"}}, 404)
            return
        protocol, events_for = match
        after_tool, last, _ = read_request(protocol, body)
        forced = STATUS.search(last)
        spent = SPENT.search(last)
        if after_tool and spent and spent.group(1) == protocol:
            if self.log_path:
                with self.log_path.open("a", encoding="utf-8") as log:
                    log.write(json.dumps({"ts": time.time(), "protocol": protocol, "stream": bool(body.get("stream")), "answer": ["spent", protocol], "request": body}) + "\n")
            self._json({"type": "error", "error": {"type": "insufficient_quota", "code": "insufficient_quota", "message": "Drive stub: this account has no usage left."}}, 429)
            return
        if forced:
            if self.log_path:
                with self.log_path.open("a", encoding="utf-8") as log:
                    log.write(json.dumps({"ts": time.time(), "protocol": protocol, "stream": bool(body.get("stream")), "answer": ["status", forced.group(1)], "request": body}) + "\n")
            self._json({"type": "error", "error": {"type": "drive_status", "message": f"Drive stub: HTTP {forced.group(1)} on request."}}, int(forced.group(1)))
            return
        limit = LIMIT.search(last)
        key = (self.headers.get("Authorization") or "").removeprefix("Bearer ").strip() or (self.headers.get("x-api-key") or "")
        limited = bool(limit) and key.startswith(LIMITED_KEY)
        kind, value = ("limit", limit.group(1)) if limited and limit else plan(protocol, body)
        if self.log_path:
            with self.log_path.open("a", encoding="utf-8") as log:
                log.write(json.dumps({"ts": time.time(), "protocol": protocol, "stream": bool(body.get("stream")), "answer": [kind, value], "request": body}) + "\n")
        if kind == "limit":
            data = json.dumps({"error": {"type": "rate_limit_error", "message": "Drive stub: this key is rate-limited."}}).encode()
            self.send_response(429)
            self.send_header("Content-Type", "application/json")
            self.send_header("Retry-After", value)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if not body.get("stream"):
            self._json(whole_reply(protocol, body))
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        slow = SLOW_SUMMARY.search(json.dumps(body))
        if slow and value.startswith("Stub summary ("):
            time.sleep(float(slow.group(1)))
        events = events_for(kind, value)
        think = THINK.search(last)
        if think and protocol == "chat":
            events[1:1] = [(None, thinking_chunk(f"thought{i} ")) for i in range(int(think.group(1)))]
        cut = CUT.search(last)
        if cut and _CUTS.get(last, 0) < int(cut.group(1)):
            _CUTS[last] = _CUTS.get(last, 0) + 1
            events = events[: len(events) // 2]
        try:
            for name, event in events:
                prefix = f"event: {name}\n" if name else ""
                self.wfile.write(f"{prefix}data: {json.dumps(event)}\n\n".encode())
                self.wfile.flush()
                time.sleep(0.02)  # the UI should see a stream, not one block
            if protocol != "messages":
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass


def main_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--log", type=Path, help="append one JSON line per request")
    parser.add_argument("--reply-chars", type=int, default=REPLY_CHARS, help="how much of a message a reply echoes (default: 200)")
    return parser.parse_args(argv)


def main() -> int:
    global REPLY_CHARS
    args = main_args()
    Handler.log_path = args.log
    REPLY_CHARS = args.reply_chars
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
