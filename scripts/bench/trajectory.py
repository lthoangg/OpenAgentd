"""An ATIF trajectory from an ``agentd run --json`` log.

ATIF is Harbor's Agent Trajectory Interchange Format, which a benchmark
submission can ask for with every solved trial. This module
builds the trajectory as plain dicts, so it needs no Harbor; the adapter
checks them against Harbor's models when it writes the file.

The log holds one ``{"event": ..., "data": ...}`` object per line. One model
call streams ``thinking`` and ``message`` text deltas and one ``tool_call``
per call it makes, then a ``usage`` event; the tools then run (``tool_start``
with the arguments, ``tool_output_delta`` text, ``tool_end``). Each model
call becomes one agent step. A ``harness_note`` line (the hidden time and
final-check notes the run gave its agent) becomes a system step, marked in
its ``extra``, at the place it came. The live feed leaves out a described shell
call's command and most tools' results (``result_omitted``), so a step has
the description for the first and the streamed output for the second.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

SCHEMA_VERSION = "ATIF-v1.7"


class _Call:
    """One model call: a step, still open for the results of its tools."""

    def __init__(self, agent: str) -> None:
        self.agent = agent
        self.model: str | None = None
        self.reasoning = ""
        self.text = ""
        self.calls: dict[str, dict[str, Any]] = {}
        self.results: dict[str, dict[str, Any]] = {}
        self.metrics: dict[str, Any] | None = None
        self.used = False  # its usage event has come
        self.started = False  # one of its tools has started

    def empty(self) -> bool:
        return not (self.reasoning or self.text or self.calls or self.metrics)

    def step(self, step_id: int) -> dict[str, Any]:
        step: dict[str, Any] = {"step_id": step_id, "source": "agent", "message": self.text}
        if self.model:
            step["model_name"] = self.model
        if self.reasoning:
            step["reasoning_content"] = self.reasoning
        if self.calls:
            step["tool_calls"] = list(self.calls.values())
        if self.results:
            step["observation"] = {"results": [self.results[i] for i in self.calls if i in self.results]}
        if self.metrics:
            step["metrics"] = self.metrics
            step["llm_call_count"] = 1
        step["extra"] = {"agent": self.agent}
        return step


class _Note:
    """A note the run gave its agent, which the user never sees (``harness_note``)."""

    def __init__(self, kind: str, text: str) -> None:
        self.kind = kind
        self.text = text

    def empty(self) -> bool:
        return False

    def step(self, step_id: int) -> dict[str, Any]:
        return {"step_id": step_id, "source": "system", "message": self.text, "extra": {"harness_note": self.kind}}


def _events(path: Path):
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            record = json.loads(line)
        except ValueError:
            continue
        data = record.get("data") if isinstance(record, dict) else None
        if isinstance(data, dict) and isinstance(record.get("event"), str):
            yield record["event"], data


def _arguments(raw: Any) -> dict[str, Any]:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            return {"arguments": raw}
    if isinstance(raw, dict):
        return raw
    return {} if raw is None else {"arguments": raw}


def convert(path: Path, *, instruction: str | None, agent_version: str | None, model_name: str | None, session_id: str | None) -> dict[str, Any] | None:
    """The trajectory of the run logged in ``path``, or ``None`` when the
    model produced nothing.

    ``instruction`` is the first, user step; the log does not hold it.
    """
    calls: list[_Call | _Note] = []
    open_call: dict[str, _Call] = {}  # agent -> the call whose events are streaming
    by_tool: dict[str, _Call] = {}  # tool_call_id -> its call
    output: dict[str, str] = {}
    error: str | None = None
    totals = {"prompt": 0, "completion": 0, "cached": 0, "cost": None}

    def current(agent: str, *, fresh_after_tools: bool = True) -> _Call:
        call = open_call.get(agent)
        if call is None or call.used or (fresh_after_tools and call.started):
            call = open_call[agent] = _Call(agent)
            calls.append(call)
        return call

    for event, data in _events(path):
        agent = str(data.get("agent") or "agent")
        model = (data.get("metadata") or {}).get("model") if isinstance(data.get("metadata"), dict) else None
        tool_id = data.get("tool_call_id")
        if event in ("thinking", "message"):
            call = current(agent)
            call.model = call.model or model
            if event == "thinking":
                call.reasoning += str(data.get("text") or "")
            else:
                call.text += str(data.get("text") or "")
        elif event == "tool_call" and tool_id:
            call = current(agent)
            call.model = call.model or model
            call.calls.setdefault(tool_id, {"tool_call_id": tool_id, "function_name": str(data.get("name") or ""), "arguments": {}})
            by_tool[tool_id] = call
        elif event == "tool_start" and tool_id:
            call = by_tool.get(tool_id)
            if call is None:
                call = current(agent, fresh_after_tools=False)
                call.calls[tool_id] = {"tool_call_id": tool_id, "function_name": str(data.get("name") or ""), "arguments": {}}
                by_tool[tool_id] = call
            call.calls[tool_id]["arguments"] = _arguments(data.get("arguments"))
            call.started = True
        elif event == "tool_output_delta" and tool_id:
            output[tool_id] = output.get(tool_id, "") + str(data.get("text") or "")
        elif event == "tool_end" and tool_id and tool_id in by_tool:
            meta = data.get("metadata") if isinstance(data.get("metadata"), dict) else {}
            result: dict[str, Any] = {"source_call_id": tool_id}
            if isinstance(data.get("result"), str):
                result["content"] = data["result"]
            elif tool_id in output:
                result["content"] = output[tool_id]
            extra = {k: meta[k] for k in ("result_omitted", "result_bytes") if k in meta and "content" not in result}
            if extra:
                result["extra"] = extra
            by_tool[tool_id].results[tool_id] = result
        elif event == "usage":
            meta = data.get("metadata") if isinstance(data.get("metadata"), dict) else {}
            if meta.get("turn_total"):
                continue
            who = str(meta.get("agent") or agent)
            call = open_call.get(who)
            if call is None or call.used:
                call = _Call(who)
                calls.append(call)
                open_call[who] = call
            call.used = True
            call.model = call.model or meta.get("model")
            prompt, completion = data.get("prompt_tokens") or 0, data.get("completion_tokens") or 0
            cached = data.get("cached_tokens")
            call.metrics = {"prompt_tokens": prompt, "completion_tokens": completion}
            if cached is not None:
                call.metrics["cached_tokens"] = cached
            cost = data.get("estimated_cost_usd")
            if isinstance(cost, (int, float)):
                call.metrics["cost_usd"] = cost
                totals["cost"] = (totals["cost"] or 0.0) + cost
            if data.get("thoughts_tokens") is not None:
                call.metrics["extra"] = {"thoughts_tokens": data["thoughts_tokens"]}
            totals["prompt"] += prompt
            totals["completion"] += completion
            totals["cached"] += cached or 0
        elif event == "harness_note":
            calls.append(_Note(str(data.get("kind") or "note"), str(data.get("text") or "")))
        elif event == "session":
            session_id = session_id or data.get("session_id")
        elif event == "error":
            error = str(data.get("title") or data.get("code") or data.get("message") or "error")

    steps: list[dict[str, Any]] = []
    if instruction:
        steps.append({"step_id": 1, "source": "user", "message": instruction})
    for call in calls:
        if not call.empty():
            steps.append(call.step(len(steps) + 1))
    if not any(s["source"] == "agent" for s in steps):
        return None

    final: dict[str, Any] = {
        "total_prompt_tokens": totals["prompt"],
        "total_completion_tokens": totals["completion"],
        "total_cached_tokens": totals["cached"],
        "total_steps": len(steps),
    }
    if totals["cost"] is not None:
        final["total_cost_usd"] = totals["cost"]
    agent_info: dict[str, Any] = {"name": "openagentd", "version": agent_version or "unknown"}
    if model_name:
        agent_info["model_name"] = model_name
    out: dict[str, Any] = {"schema_version": SCHEMA_VERSION, "agent": agent_info, "steps": steps, "final_metrics": final}
    if session_id:
        out["session_id"] = session_id
    if error:
        out["notes"] = f"The run ended with an error: {error}"
    return out
