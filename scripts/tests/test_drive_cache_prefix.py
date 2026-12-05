"""``cache_prefix.py`` measures how much of each request extends the one before it."""

from __future__ import annotations

import importlib.util
from pathlib import Path

_SCRIPT = Path(__file__).resolve().parents[2] / ".agents/skills/oad/drive/scripts/cache_prefix.py"
_spec = importlib.util.spec_from_file_location("cache_prefix", _SCRIPT)
assert _spec and _spec.loader
cp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cp)


def chat(system: str, *turns: str, tools: list | None = None) -> dict:
    msgs = [{"role": "system", "content": system}]
    for i, t in enumerate(turns):
        msgs.append({"role": "user" if i % 2 == 0 else "assistant", "content": t})
    return {"protocol": "chat", "stream": True, "request": {"tools": tools or [], "messages": msgs}}


def test_a_conversation_that_only_appends_reuses_every_earlier_request() -> None:
    rows = cp.report([chat("sys", "hi"), chat("sys", "hi", "hello", "more")])
    assert rows == [{"conversation": "hi", "requests": 2, "min": 1.0, "mean": 1.0}]


def test_a_changed_system_prompt_loses_the_cache_from_there_on() -> None:
    rows = cp.report([chat("sys one", "hi"), chat("sys two", "hi", "hello", "more")])
    assert rows[0]["min"] < 0.5


def test_conversations_are_told_apart_by_their_first_user_message_and_titles_are_skipped() -> None:
    title = {"protocol": "chat", "stream": False, "request": {"messages": [{"role": "user", "content": "title"}]}}
    rows = cp.report([chat("sys", "lead"), chat("sys", "child"), title, chat("sys", "lead", "a", "b")])
    assert [(r["conversation"], r["requests"]) for r in rows] == [("lead", 2), ("child", 1)]
    assert rows[1]["min"] is None


def test_a_changed_tool_list_counts_as_a_change_before_the_messages() -> None:
    rows = cp.report([chat("sys", "hi", tools=[{"name": "a"}]), chat("sys", "hi", "x", "y", tools=[{"name": "b"}])])
    assert rows[0]["min"] < 0.5


def test_responses_and_messages_requests_put_the_system_prompt_before_the_messages() -> None:
    r1 = {"protocol": "responses", "stream": True, "request": {"instructions": "S", "input": [{"role": "user", "content": "q"}]}}
    r2 = {"protocol": "responses", "stream": True, "request": {"instructions": "S", "input": [{"role": "user", "content": "q"}, {"role": "assistant", "content": "a"}]}}
    assert cp.report([r1, r2])[0]["min"] == 1.0
    m1 = {"protocol": "messages", "stream": True, "request": {"system": "S1", "messages": [{"role": "user", "content": "q"}]}}
    m2 = {"protocol": "messages", "stream": True, "request": {"system": "S2", "messages": [{"role": "user", "content": "q"}]}}
    assert cp.report([m1, m2])[0]["min"] < 1.0
