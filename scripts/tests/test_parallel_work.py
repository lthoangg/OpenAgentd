"""``parallel_work.py`` counts what goes wrong when a lead splits work across subagents and sessions."""

from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
from pathlib import Path

_SCRIPT = Path(__file__).resolve().parents[2] / ".agents/skills/oad/debug/scripts/parallel_work.py"
_TARGET = "01a23bc2-cfa7-7672-a396-57731f1f3088"


def _db(path: Path) -> Path:
    con = sqlite3.connect(path)
    con.executescript(
        """
        create table chat_sessions (id text primary key, parent_session_id text, agent_name text, workspace text,
          sent_from_session_id text, created_at datetime);
        create table session_messages (id text primary key, session_id text, role text, kind text default 'chat',
          name text, content text, tool_calls json, tool_call_id text, extra json, created_at datetime, seq integer);
        """
    )
    for sid, parent, agent, workspace, sender in (
        ("lead", None, None, "/repo", None),
        ("w1", "lead", "worker#1", "/repo", None),
        ("w2", "lead", "worker#2", "/repo", None),
        ("e1", "lead", "explorer#1", "/repo", None),
        ("wt", None, None, "/data/worktrees/repo-1/feature", "lead"),
    ):
        con.execute("insert into chat_sessions values (?, ?, ?, ?, ?, datetime('now', '-2 hours'))", (sid, parent, agent, workspace, sender))
    seq = 0

    def add(session: str, role: str, minute: int, content: str = "", calls: list | None = None, call_id: str | None = None, kind: str = "chat", name: str | None = None, extra: dict | None = None):
        nonlocal seq
        seq += 1
        con.execute(
            "insert into session_messages values (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '-2 hours', ?), ?)",
            (f"m{seq}", session, role, kind, name, content, json.dumps(calls) if calls else None, call_id, json.dumps(extra) if extra else None, f"+{minute} minutes", seq),
        )

    def call(session: str, minute: int, tool: str, args: dict, result: str):
        nonlocal seq
        cid = f"c{seq}"
        add(session, "assistant", minute, calls=[{"id": cid, "function": {"name": tool, "arguments": json.dumps(args)}}])
        add(session, "tool", minute, content=result, call_id=cid, name=tool)

    add("lead", "user", 0, "build both")
    # One step spawns two workers and an explorer.
    seq += 1
    spawns = [
        ("s1", {"profile": "worker", "task": "Only edit a.rs. Report the files changed."}, "worker#1"),
        ("s2", {"profile": "worker", "task": "Fix b.rs."}, "worker#2"),
        ("s3", {"profile": "explorer", "task": "Run git show v1:a.rs"}, "explorer#1"),
    ]
    add("lead", "assistant", 1, calls=[{"id": cid, "function": {"name": "team", "arguments": json.dumps(args)}} for cid, args, _ in spawns])
    for cid, _, handle in spawns:
        add("lead", "tool", 1, content=f"Subagent '{handle}' dispatched. Its deliverable will arrive as a message when it finishes.", call_id=cid, name="team")
    call("lead", 2, "workspace", {"worktree": "feature", "reply": True, "message": "Build it and commit."}, f"Sent to 'feature' (/data/worktrees/repo-1/feature) — new session {_TARGET} started. Created worktree 'feature' on branch oad/feature.")
    call("lead", 3, "read", {"path": "a.rs"}, "[1-1/1]\nx")  # the explorer reads it too, while it runs
    add("lead", "user", 4, "## Goal\n- build both", kind="summary")
    call("lead", 5, "team", {"action": "list"}, "- worker#1: working for 4m 00s")
    call("lead", 5, "workspace", {"action": "list"}, "Workspaces you can message (name — path):")
    add("lead", "user", 9, "Changed a.rs. The build fails in b.rs, which is another worker's file, not from my edits.", extra={"from_agent": "worker#1"})
    add("lead", "assistant", 9, "worker#1 is done; waiting for worker#2.", extra={"usage": {"cost": {"estimated_usd": 0.25}}})

    for worker, edited in (("w1", "a.rs"), ("w2", "b.rs")):
        add(worker, "user", 1, "[Task from Lead]: go")
        call(worker, 6, "patch", {"patch_text": f"*** Begin Patch\n*** Update File: {edited}\n@@\n-a\n+b\n*** End Patch"}, "Patch applied successfully.")
        add(worker, "assistant", 8, "done")
    add("e1", "user", 1, "[Task from Lead]: go")
    call("e1", 2, "read", {"path": "a.rs"}, "[1-1/1]\nx")
    call("e1", 6, "ask_lead", {"question": "Blocked: my tools are read, grep and glob, with no shell, so I cannot run git show."}, "Lead answered: skip it")
    add("e1", "assistant", 8, "done")

    add("wt", "user", 2, "Build it and commit.", extra={"sent_from": {"session_id": "lead", "reply": True}})
    call("wt", 3, "shell", {"command": "bun install --frozen-lockfile && bun test"}, "[Succeeded]")
    con.commit()
    con.close()
    return path


def _line(out: str, start: str) -> str:
    return next(line.strip() for line in out.splitlines() if line.strip().startswith(start))


def test_it_counts_each_way_parallel_work_goes_wrong(tmp_path):
    db = _db(tmp_path / "a.db")

    out = subprocess.run([sys.executable, str(_SCRIPT), "--db", str(db), "--days", "1"], capture_output=True, text=True, check=True).stdout

    assert "leads 1, subagents 3, messages to other workspaces 1, sessions they started 1" in out
    assert "steps that spawn: 1; two or more at once 1 (100%)" in out
    assert "worker briefs 2: say what to report 1, say whose files are whose 1" in out
    # worker#1 ran beside worker#2 and its report names the other's file.
    assert _line(out, "reports from workers that ran side by side").split(";")[0].endswith(" 1")
    assert _line(out, "reports from workers that ran side by side").endswith("1 (100%)")
    assert "pairs of workers running at once: 1 in 1 leads; patching the same file meanwhile: 0 pairs" in out
    assert "the profile lacked a tool the task needed: 1; the brief had unfilled placeholders: 0" in out
    assert "taken while a subagent worked: 1; while a reply from another workspace was owed: 1" in out
    assert "team list calls 1, within 6 steps of a summary 1; old workspace list calls 1, within 6 steps 1" in out
    assert "files the lead read while a read-only agent ran: 1; that a running read-only agent read too: 1 (100%)" in out
    assert "list calls (team or old workspace) while a reply was owed: 2" in out
    assert "turns a report started that could only wait for the rest: 1, $0.25" in out
    assert "installed dependencies or ran a cold build: 1 (100%)" in out
    assert "first messages 1, naming commits 1; follow-ups 0, status pings 0" in out


_CHILD = "0123456789abcdef0123456789abcdef"
_CHILD_DASHED = "01234567-89ab-cdef-0123-456789abcdef"


def _new_db(path: Path) -> Path:
    """v3.67+: ``team`` spawns one session here and one in a new worktree; ``task`` and ``workspace`` are gone."""
    con = sqlite3.connect(path)
    con.executescript(
        """
        create table chat_sessions (id text primary key, parent_session_id text, agent_name text, workspace text,
          sent_from_session_id text, created_at datetime);
        create table session_messages (id text primary key, session_id text, role text, kind text default 'chat',
          name text, content text, tool_calls json, tool_call_id text, extra json, created_at datetime, seq integer);
        """
    )
    for sid, parent, agent, workspace in (
        ("lead", None, None, "/repo"),
        ("w1", "lead", "worker#1", "/repo"),
        (_CHILD, "lead", "code#1", "/data/worktrees/repo-1/newfeat"),
    ):
        con.execute("insert into chat_sessions values (?, ?, ?, ?, null, datetime('now', '-2 hours'))", (sid, parent, agent, workspace))
    seq = 0

    def add(session, role, minute, content="", calls=None, call_id=None, name=None, extra=None):
        nonlocal seq
        seq += 1
        con.execute(
            "insert into session_messages values (?, ?, ?, 'chat', ?, ?, ?, ?, ?, datetime('now', '-2 hours', ?), ?)",
            (f"m{seq}", session, role, name, content, json.dumps(calls) if calls else None, call_id, json.dumps(extra) if extra else None, f"+{minute} minutes", seq),
        )

    def call(session, minute, tool, args, result):
        cid = f"c{seq}"
        add(session, "assistant", minute, calls=[{"id": cid, "function": {"name": tool, "arguments": json.dumps(args)}}])
        add(session, "tool", minute, content=result, call_id=cid, name=tool)

    add("lead", "user", 0, "go")
    call("lead", 1, "team", {"profile": "worker", "message": "Only edit a.rs. Report the files changed."}, "worker#1 started in 'repo' (/repo), session 0aaaaaaa-0000-0000-0000-000000000001.")
    call("lead", 2, "team", {"profile": "code", "worktree": "newfeat", "message": "Build it and commit."}, f"code#1 started in 'newfeat' (/data/worktrees/repo-1/newfeat), session {_CHILD_DASHED}. Created worktree 'newfeat' on branch oad/newfeat.")
    call("lead", 3, "team", {"target": "code#1", "message": "status?"}, f"Message delivered to code#1 (session {_CHILD_DASHED}).")
    call("lead", 4, "team", {"action": "list"}, "- worker#1: working")
    call("lead", 5, "team", {"profile": "code", "workspace": "other", "message": "x"}, "Error: workspace 'other' not found")
    add("lead", "user", 9, "done", extra={"from_agent": "code#1", "reply_from": {"session_id": _CHILD_DASHED, "handle": "code#1", "status": "completed"}})
    add("w1", "user", 1, "[Task from Lead]: go")
    add("w1", "assistant", 3, "done")
    add(_CHILD, "user", 2, "Build it and commit.")
    call(_CHILD, 3, "shell", {"command": "cargo build"}, "[Succeeded]")
    con.commit()
    con.close()
    return path


def test_it_reads_the_merged_team_tool(tmp_path):
    db = _new_db(tmp_path / "n.db")

    out = subprocess.run([sys.executable, str(_SCRIPT), "--db", str(db), "--days", "1"], capture_output=True, text=True, check=True).stdout

    # Subagents are same-workspace children; the worktree child is a receiver and its spawn, the failed spawn and the follow-up are sends.
    assert "leads 1, subagents 1, messages to other workspaces 3, sessions they started 1" in out
    assert "--- team (5 calls, 1 failed) ---" in out
    assert "spawn (other workspace) 2" in out and "send 1" in out and "list 1" in out
    assert "spawned: worker 1" in out
    assert "worker briefs 1: say what to report 1, say whose files are whose 1" in out
    assert "--- other workspaces: team with workspace/worktree, old workspace tool (3 sends, 1 failed) ---" in out
    assert "first messages 2, naming commits 1; follow-ups 1, status pings 1" in out
    assert "team list calls 1, within 6 steps of a summary 0; old workspace list calls 0, within 6 steps 0" in out
    assert "list calls (team or old workspace) while a reply was owed: 1" in out
    assert "--- 5. Worktrees (1 sessions started in one) ---" in out
    assert "installed dependencies or ran a cold build: 1 (100%)" in out


def _agent_db(path: Path) -> Path:
    """v3.67+: no profiles. Every new agent is ``agent#N``; the calls carry only a message."""
    con = sqlite3.connect(path)
    con.executescript(
        """
        create table chat_sessions (id text primary key, parent_session_id text, agent_name text, workspace text,
          sent_from_session_id text, created_at datetime);
        create table session_messages (id text primary key, session_id text, role text, kind text default 'chat',
          name text, content text, tool_calls json, tool_call_id text, extra json, created_at datetime, seq integer);
        """
    )
    for sid, parent, agent in (("lead", None, None), ("a1", "lead", "agent#1"), ("a2", "lead", "agent#2"), ("a3", "lead", "agent#3")):
        con.execute("insert into chat_sessions values (?, ?, ?, '/repo', null, datetime('now', '-2 hours'))", (sid, parent, agent))
    seq = 0

    def add(session, role, minute, content="", calls=None, call_id=None, name=None, extra=None):
        nonlocal seq
        seq += 1
        con.execute(
            "insert into session_messages values (?, ?, ?, 'chat', ?, ?, ?, ?, ?, datetime('now', '-2 hours', ?), ?)",
            (f"m{seq}", session, role, name, content, json.dumps(calls) if calls else None, call_id, json.dumps(extra) if extra else None, f"+{minute} minutes", seq),
        )

    add("lead", "user", 0, "go")
    spawns = [
        ("s1", {"message": "Only edit a.rs. Report the files changed."}, "agent#1"),
        ("s2", {"message": "Fix b.rs."}, "agent#2"),
        ("s3", {"message": "Run git show v1:a.rs", "fork": False}, "agent#3"),
    ]
    add("lead", "assistant", 1, calls=[{"id": cid, "function": {"name": "team", "arguments": json.dumps(args)}} for cid, args, _ in spawns])
    for cid, _, handle in spawns:
        add("lead", "tool", 1, content=f"{handle} started in 'repo' (/repo), session 0aaaaaaa-0000-0000-0000-00000000000{handle[-1]}.", call_id=cid, name="team")
    cid = "r1"
    add("lead", "assistant", 3, calls=[{"id": cid, "function": {"name": "read", "arguments": json.dumps({"path": "a.rs"})}}])
    add("lead", "tool", 3, content="[1-1/1]\nx", call_id=cid, name="read")
    add("lead", "user", 9, "Changed a.rs. The build fails in b.rs, which is another agent's file.", extra={"from_agent": "agent#1"})
    for agent, edited in (("a1", "a.rs"), ("a2", "b.rs")):
        add(agent, "user", 1, "go")
        cid = f"p-{agent}"
        patch = f"*** Begin Patch\n*** Update File: {edited}\n@@\n-a\n+b\n*** End Patch"
        add(agent, "assistant", 6, calls=[{"id": cid, "function": {"name": "patch", "arguments": json.dumps({"patch_text": patch})}}])
        add(agent, "tool", 6, content="Patch applied successfully.", call_id=cid, name="patch")
        add(agent, "assistant", 8, "done")
    add("a3", "user", 1, "go")
    add("a3", "assistant", 2, calls=[{"id": "r3", "function": {"name": "read", "arguments": json.dumps({"path": "a.rs"})}}])
    add("a3", "tool", 2, content="[1-1/1]\nx", call_id="r3", name="read")
    add("a3", "assistant", 8, "done")
    con.commit()
    con.close()
    return path


def test_it_tells_workers_from_readers_by_what_agent_handles_did(tmp_path):
    db = _agent_db(tmp_path / "g.db")

    out = subprocess.run([sys.executable, str(_SCRIPT), "--db", str(db), "--days", "1"], capture_output=True, text=True, check=True).stdout

    assert "leads 1, subagents 3, messages to other workspaces 0, sessions they started 0" in out
    assert "spawned: agent 3" in out
    # agent#1 and agent#2 patched files, so they are workers; agent#3 only read.
    assert "worker briefs 2: say what to report 1, say whose files are whose 1" in out
    assert _line(out, "reports from workers that ran side by side").endswith("1 (100%)")
    assert "pairs of workers running at once: 1 in 1 leads; patching the same file meanwhile: 0 pairs" in out
    assert "files the lead read while a read-only agent ran: 1; that a running read-only agent read too: 1 (100%)" in out
