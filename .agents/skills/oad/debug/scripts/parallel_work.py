#!/usr/bin/env python3
"""How leads split work across child sessions (``team``) and where it goes wrong.

Usage:
    python3 .agents/skills/oad/debug/scripts/parallel_work.py [--days 30] [--db PATH]

A lead is a session with a ``team`` or ``workspace`` tool result in the window.
Its subagents are its child sessions in the same workspace; a receiver is a
session in another workspace or worktree. From v3.67.0 ``team`` does both jobs
(``workspace`` and ``ask_lead`` are gone): a send without ``target`` spawns, and
with ``workspace`` or ``worktree`` (or a child that runs elsewhere) it counts as
the old ``workspace`` send; a send with a ``target`` in such a session is a
follow-up. Older rows still read: ``task``, ``Subagent '…' dispatched``,
``workspace`` sends, ``ask_lead`` and receivers via ``sent_from_session_id``.
Reads ``session_messages`` and ``chat_sessions`` read-only (``mode=ro``). The
sample lines it prints are the start of an ``ask_lead`` question or an error,
never file content.

Traps:

1. **A subagent's span is its first to its last message.** One that got a
   follow-up hours later spans the gap, so "ran side by side" over-counts a
   little for subagents that were sent a second task.
2. **"Names another agent's work" matches phrases** in a worker's report
   ("another worker", "not from my edits", "unrelated failure"). It counts
   mentions, not wasted steps; compare parallel workers against solo ones
   instead of reading the number alone.
3. **Session ids come in two forms**: 32 hex characters in the tables, dashed
   in ``extra`` and in tool results. Only like is compared with like here.
4. **A report or a reply closes what is outstanding; a stop does too.** A
   subagent that failed without a message stays "outstanding" until the end of
   the session, which over-counts the summaries taken while one worked.
5. **Only the first 700 characters of a result are loaded**, enough to tell a
   failed call from a good one, not to read it.
6. **The ``ask_lead`` section and the ``workspace list`` counter only see
   pre-v3.67 data**; ``team list`` counts every list call, old or new.
7. **"Worker" and "explorer" are read from behaviour for new agents.** Profiles
   are gone in v3.67.0 and every new agent is ``agent#N``: one that patched a
   file counts as a worker, one that did not as a read-only agent, whatever it
   was asked. Older ``worker#N`` and ``explorer#N`` keep their profile's word.
   A call's ``profile`` and ``model`` are ignored now and read only from old rows.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
from collections import Counter, defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path

CANDIDATES = [
    Path(os.environ.get("OPENAGENTD_DATA_DIR", "~/.local/share/openagentd")).expanduser() / "openagentd.db",
    Path(".openagentd/dev/data/openagentd.db"),
]
PATCHED = re.compile(r"^\*\*\* (?:Update|Add|Delete) File: (.+)$", re.M)
FAILED = re.compile(r"\s*(Error|Patch failed|Failed|Invalid)")
DISPATCHED = re.compile(r"Subagent '([^']+)' dispatched")
STARTED = re.compile(r"(\S+#\d+) started in '[^']*' \(([^)]*)\)")
DELIVERED_ELSEWHERE = re.compile(r"Message delivered to \S+ \(session ")
SESSION = re.compile(r"session ([0-9a-f-]{36})")
OTHERS_WORK = re.compile(
    r"(?i)(another|other|a different|parallel|concurrent)\s+(worker|agent|session|subagent)s?"
    r"|not (caused by|from|part of) (my|this) (change|task|work)|outside my (scope|files|task)"
    r"|pre-existing (failure|error|break)|unrelated (failure|error|test|break|compile)"
)
MISSING_TOOL = re.compile(r"(?i)\bno shell\b|my tools are|have no \w+ tool")
UNFILLED = re.compile(r"(?i)placeholder|never (filled|substituted)")
REPORT_FORMAT = re.compile(r"(?i)report|return|reply with|answer format|deliverable")
PEERS = re.compile(r"(?i)do not (edit|touch|modify)|don.t (edit|touch|modify)|only (edit|touch|change|modify)|you own|your files|other (agent|worker)s?|in parallel")
COLD_START = re.compile(r"(bun|npm|pnpm) (install|i)\b|cargo (build|check|test|nextest)")
STATUS_PING = re.compile(r"(?i)^(status|any update|are you|how far|progress)\b|status\?")
INTEGRATION = re.compile(r"git (-C \S+ )?(merge|cherry-pick|rebase)")


@dataclass
class Row:
    role: str
    kind: str
    calls: list[tuple[str, str, dict]]  # (call id, tool, arguments)
    call_id: str | None
    text: str
    at: float
    from_agent: str | None
    reply_session: str | None
    cost: float
    asked_reply: bool


@dataclass
class Sub:
    """One subagent: when it ran, what it patched and read, what it asked."""

    handle: str
    start: float
    end: float
    patches: dict[str, list[tuple[float, bool]]] = field(default_factory=lambda: defaultdict(list))
    reads: set[str] = field(default_factory=set)
    questions: list[str] = field(default_factory=list)

    @property
    def profile(self) -> str:
        return re.sub(r"#\d+$", "", self.handle)

    @property
    def role(self) -> str:
        """``worker`` edits, ``explorer`` only reads, anything else is ``other``.

        Before v3.67.0 the profile in the handle said which (``worker#1``,
        ``explorer#1``). Since then every new agent is ``agent#N``, a copy of
        its sender, so what it did says which: one that patched a file is a
        ``worker``, one that never did is an ``explorer`` (a read-only job).
        """
        if self.profile in ("worker", "explorer"):
            return self.profile
        if self.profile == "agent":
            return "worker" if self.patches else "explorer"
        return "other"

    def overlaps(self, other: "Sub") -> bool:
        return self.start < other.end and other.start < self.end


def pct(n: int, d: int) -> str:
    return f"{100 * n / d:.0f}%" if d else "0%"


def median(values: Sequence[float]) -> float:
    ordered = sorted(values)
    return ordered[len(ordered) // 2] if ordered else 0.0


def action_of(args: dict) -> str:
    """A ``team`` send without a target spawns; the old ``spawn`` action still reads."""
    action = args.get("action") or "send"
    return "spawn" if action == "send" and not args.get("target") else action


def norm(session_id: str) -> str:
    """Session ids are 32 hex in the tables, dashed in results and ``extra``."""
    return session_id.replace("-", "")


def shape(error: str) -> str:
    """An error with its names and paths taken out, so equal causes group."""
    return re.sub(r"'[^']*'", "'…'", re.sub(r"/\S+", "/…", error[:110]))


def chunks(ids: list[str], size: int = 500):
    for i in range(0, len(ids), size):
        yield ids[i : i + size]


def rows_of(con: sqlite3.Connection, ids: list[str], since: str) -> dict[str, list[Row]]:
    out: dict[str, list[Row]] = defaultdict(list)
    for part in chunks(ids):
        marks = ",".join("?" * len(part))
        query = (
            "select session_id, role, kind, tool_calls, tool_call_id,"
            " substr(content, 1, case when json_extract(extra, '$.from_agent') is null then 700 else 40000 end),"
            " julianday(created_at) * 86400.0, json_extract(extra, '$.from_agent'), json_extract(extra, '$.reply_from.session_id'),"
            " json_extract(extra, '$.usage.cost.estimated_usd'), json_extract(extra, '$.sent_from.reply')"
            f" from session_messages where session_id in ({marks}) and created_at > datetime('now', ?) order by session_id, seq, id"
        )
        for sid, role, kind, tool_calls, call_id, text, at, from_agent, reply_session, cost, asked in con.execute(query, (*part, since)):
            calls = []
            try:
                parsed = json.loads(tool_calls) if tool_calls else []
            except ValueError:
                parsed = []
            for call in parsed or []:
                fn = call.get("function") or {}
                try:
                    args = json.loads(fn.get("arguments") or "{}")
                except ValueError:
                    args = {}
                args = args if isinstance(args, dict) else {}
                if fn.get("name") == "patch":  # keep the file names, not the patch
                    args = {"files": [f.strip() for f in PATCHED.findall(args.get("patch_text") or "")]}
                calls.append((call.get("id") or "", fn.get("name") or "?", args))
            out[sid].append(Row(role, kind or "chat", calls, call_id, text or "", at or 0.0, from_agent, reply_session, cost or 0.0, bool(asked)))
    return out


def subagent(handle: str, rows: list[Row]) -> Sub:
    sub = Sub(handle, rows[0].at, rows[-1].at)
    results = {r.call_id: r.text for r in rows if r.role == "tool"}
    for row in rows:
        for call_id, tool, args in row.calls:
            if tool == "patch":
                good = call_id in results and not FAILED.match(results[call_id])
                for path in args["files"]:
                    sub.patches[path].append((row.at, good))
            elif tool == "read" and args.get("path"):
                sub.reads.add(args["path"])
            elif tool == "ask_lead":
                sub.questions.append(str(args.get("question") or ""))
    return sub


def main() -> None:
    ap = argparse.ArgumentParser(description="How leads split work across subagents and other sessions.")
    ap.add_argument("--days", type=int, default=30)
    ap.add_argument("--db", type=Path)
    ap.add_argument("--samples", type=int, default=6)
    a = ap.parse_args()
    db = a.db or next((p for p in CANDIDATES if p.exists()), None)
    if not db:
        raise SystemExit("no openagentd.db found; pass --db")
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    since = f"-{a.days} days"

    lead_ids = [r[0] for r in con.execute("select distinct session_id from session_messages where role = 'tool' and name in ('team', 'workspace') and created_at > datetime('now', ?)", (since,))]
    kids: list[tuple[str, str, str]] = []
    child_ws: dict[str, str | None] = {}
    lead_ws = {r[0]: r[1] for part in chunks(lead_ids) for r in con.execute(f"select id, workspace from chat_sessions where id in ({','.join('?' * len(part))})", part)}
    for part in chunks(lead_ids):
        marks = ",".join("?" * len(part))
        for cid, parent, handle, workspace in con.execute(f"select id, parent_session_id, coalesce(agent_name, ''), workspace from chat_sessions where parent_session_id in ({marks}) and created_at > datetime('now', ?)", (*part, since)):
            child_ws[cid] = workspace
            if workspace is None or lead_ws.get(parent) is None or workspace == lead_ws[parent]:
                kids.append((cid, parent, handle))
    # Receivers: sessions started by ``workspace`` (old) plus children running in another workspace than their parent.
    receivers = list(
        {
            r[0]: r
            for r in con.execute(
                "select c.id, c.workspace from chat_sessions c left join chat_sessions p on p.id = c.parent_session_id"
                " where c.created_at > datetime('now', ?) and (c.sent_from_session_id is not null"
                " or (c.workspace is not null and p.workspace is not null and c.workspace != p.workspace))",
                (since,),
            )
        }.values()
    )
    leads = rows_of(con, lead_ids, since)
    kid_rows = rows_of(con, [k[0] for k in kids], since)
    receiver_rows = rows_of(con, [r[0] for r in receivers], since)

    subs: dict[str, list[Sub]] = defaultdict(list)
    for kid, parent, handle in kids:
        if kid_rows.get(kid):
            subs[parent].append(subagent(handle, kid_rows[kid]))

    team_calls = team_failed = sends = send_failed = 0
    actions: Counter[str] = Counter()
    profiles: Counter[str] = Counter()
    spawn_steps = batched = serial = 0
    briefs: dict[str, list[int]] = defaultdict(list)
    worker_briefs: Counter[str] = Counter()
    send_errors: Counter[str] = Counter()
    first_messages = first_say_commit = follow_ups = status_pings = 0
    summaries = summary_with_subs = summary_with_replies = 0
    team_lists = team_lists_after = workspace_lists = workspace_lists_after = lists_while_owed = 0
    waiting_turns, waiting_cost = 0, 0.0
    reports: Counter[str] = Counter()
    reports_naming_others: Counter[str] = Counter()
    lead_reads = lead_reads_repeated = 0
    integrations = conflicts = 0

    for lead, rows in leads.items():
        results = {r.call_id: r.text for r in rows if r.role == "tool"}
        mine = {s.handle: s for s in subs.get(lead, [])}
        workers = [s for s in mine.values() if s.role == "worker"]
        explorers = [s for s in mine.values() if s.role == "explorer"]
        working: set[str] = set()  # handles that owe a report
        owed: set[str] = set()  # other-workspace sessions (32 hex) that owe a reply
        cross_sessions: set[str] = set()  # every session started or messaged in another workspace
        cross_handles: set[str] = set()
        home = lead_ws.get(lead)
        since_summary, since_spawn = 10**6, 10**6
        for i, row in enumerate(rows):
            if row.kind == "summary":
                summaries += 1
                summary_with_subs += bool(working)
                summary_with_replies += bool(owed)
                since_summary = 0
            elif row.role == "assistant":
                since_summary += 1
                spawned = 0
                for call_id, tool, args in row.calls:
                    result = results.get(call_id, "")
                    if tool == "team":
                        action = action_of(args)
                        target = str(args.get("target") or "")
                        found = SESSION.search(result)
                        found_id = norm(found.group(1)) if found else None
                        started = STARTED.search(result)
                        errored = result.startswith("Error")
                        if action == "spawn":
                            there = child_ws.get(found_id) if found_id else None
                            cross = bool(args.get("workspace") or args.get("worktree")) or bool(there and home and there != home) or bool(started and home and started.group(2) != home)
                            if cross:
                                action = "spawn (other workspace)"
                        else:
                            there = child_ws.get(found_id or norm(target))
                            cross = bool(target) and (norm(target) in cross_sessions or target in cross_handles or bool(there and home and there != home) or bool(DELIVERED_ELSEWHERE.search(result)))
                        team_calls += 1
                        actions[action] += 1
                        team_failed += errored
                        if action == "spawn (other workspace)":
                            sends += 1
                            first_messages += 1
                            first_say_commit += bool(re.search(r"(?i)\bcommit", str(args.get("message") or args.get("task") or "")))
                            if errored:
                                send_failed += 1
                                send_errors[shape(result)] += 1
                            elif found_id:
                                cross_sessions.add(found_id)
                                if started:
                                    cross_handles.add(started.group(1))
                                if args.get("reply", True):
                                    owed.add(found_id)
                        elif action == "spawn":
                            spawned += 1
                            handle = DISPATCHED.match(result)
                            named = handle.group(1) if handle else (started.group(1) if started else "")
                            # Old calls name a profile; since v3.67.0 it is the new handle's prefix (``agent``).
                            profile = str(args.get("profile") or re.sub(r"#\d+$", "", named) or ("agent" if "message" in args else "?"))
                            task = str(args.get("message") or args.get("task") or "")
                            profiles[profile] += 1
                            briefs[profile].append(len(task))
                            if (mine[named].role if named in mine else profile) == "worker":
                                worker_briefs["all"] += 1
                                worker_briefs["say what to report"] += bool(REPORT_FORMAT.search(task))
                                worker_briefs["say whose files are whose"] += bool(PEERS.search(task))
                            if named:
                                working.add(named)
                        elif cross and action in ("send", "interrupt", "stop"):
                            session = found_id or norm(target)
                            if action == "send":
                                sends += 1
                                follow_ups += 1
                                status_pings += bool(STATUS_PING.search(str(args.get("message") or args.get("task") or "")))
                                if errored:
                                    send_failed += 1
                                    send_errors[shape(result)] += 1
                                elif args.get("reply", True):
                                    owed.add(session)
                                cross_sessions.add(session)
                            elif action == "stop":
                                owed.discard(session)
                        elif action in ("send", "interrupt") and not result.startswith("Error"):
                            working.add(target)
                        elif action == "stop":
                            working.discard(target)
                        elif action == "list":
                            team_lists += 1
                            team_lists_after += since_summary <= 6
                            lists_while_owed += bool(owed)
                    elif tool == "workspace":
                        action = args.get("action") or "send"
                        if action == "list":
                            workspace_lists += 1
                            workspace_lists_after += since_summary <= 6
                            lists_while_owed += bool(owed)
                        elif action == "send":
                            sends += 1
                            message = str(args.get("message") or "")
                            if args.get("session_id"):
                                follow_ups += 1
                                status_pings += bool(STATUS_PING.search(message))
                            else:
                                first_messages += 1
                                first_say_commit += bool(re.search(r"(?i)\bcommit", message))
                            target = SESSION.search(result)
                            if not result.startswith("Sent to"):
                                send_failed += 1
                                send_errors[shape(result)] += 1
                            elif target:
                                cross_sessions.add(norm(target.group(1)))
                                if args.get("reply"):
                                    owed.add(norm(target.group(1)))
                    elif tool == "read" and args.get("path"):
                        running = [e for e in explorers if e.start <= row.at <= e.end]
                        if running:
                            lead_reads += 1
                            lead_reads_repeated += any(args["path"] in e.reads for e in running)
                    elif tool == "shell" and INTEGRATION.search(str(args.get("command") or "")):
                        integrations += 1
                        conflicts += "CONFLICT" in result
                if spawned:
                    spawn_steps += 1
                    batched += spawned > 1
                    serial += since_spawn <= 2
                    since_spawn = 0
                else:
                    since_spawn += 1
            elif row.role == "user" and row.kind == "chat":
                since_spawn = 10**6
                arrived = False
                reply = norm(row.reply_session) if row.reply_session else None
                if reply and (reply in owed or reply in cross_sessions):
                    arrived = reply in owed
                    owed.discard(reply)
                elif row.from_agent in working:
                    arrived = True
                    working.discard(row.from_agent)
                if row.from_agent in mine and mine[row.from_agent].role == "worker" and reply not in cross_sessions:
                    me = mine[row.from_agent]
                    how = "side by side" if any(o is not me and o.overlaps(me) for o in workers) else "alone"
                    reports[how] += 1
                    reports_naming_others[how] += bool(OTHERS_WORK.search(row.text))
                if arrived and (working or owed):
                    # The turn this message started: every step up to the next message.
                    steps = []
                    for later in rows[i + 1 :]:
                        if later.role == "user" and later.kind == "chat":
                            break
                        if later.role == "assistant":
                            steps.append(later)
                    if steps and not any(s.calls for s in steps):
                        waiting_turns += 1
                        waiting_cost += sum(s.cost for s in steps)

    worker_pairs = same_file_pairs = shared_patches = shared_failed = worker_patches = worker_failed = 0
    leads_with_pairs: set[str] = set()
    leads_with_same_file: set[str] = set()
    asked: list[str] = []
    for lead, members in subs.items():
        workers = [s for s in members if s.role == "worker"]
        for s in members:
            asked += s.questions
        for w in workers:
            for edits in w.patches.values():
                worker_patches += len(edits)
                worker_failed += sum(1 for _, good in edits if not good)
        for i, x in enumerate(workers):
            for y in workers[i + 1 :]:
                if not x.overlaps(y):
                    continue
                worker_pairs += 1
                leads_with_pairs.add(lead)
                low, high = max(x.start, y.start), min(x.end, y.end)
                during = lambda w, path: [good for at, good in w.patches.get(path, []) if low <= at <= high]  # noqa: E731
                shared = [p for p in x.patches if during(x, p) and during(y, p)]
                if shared:
                    same_file_pairs += 1
                    leads_with_same_file.add(lead)
                    for path in shared:
                        for good in during(x, path) + during(y, path):
                            shared_patches += 1
                            shared_failed += not good

    worktrees = cold = 0
    for rid, workspace in receivers:
        rows = receiver_rows.get(rid)
        if not rows or "/worktrees/" not in (workspace or ""):
            continue
        worktrees += 1
        commands = " ;; ".join(str(args.get("command") or "") for r in rows for _, tool, args in r.calls if tool == "shell")
        cold += bool(COLD_START.search(commands))

    no_tool = [q for q in asked if MISSING_TOOL.search(q)]
    unfilled = [q for q in asked if UNFILLED.search(q) and q not in no_tool]
    all_subs = sum(len(v) for v in subs.values())

    print(f"=== Parallel work, last {a.days}d ({db}) ===")
    print(f"  leads {len(leads):,}, subagents {all_subs:,}, messages to other workspaces {sends:,}, sessions they started {len(receivers):,}")

    print(f"\n--- team ({team_calls:,} calls, {team_failed:,} failed) ---")
    print("  " + ", ".join(f"{k} {v:,}" for k, v in actions.most_common()))
    print("  spawned: " + ", ".join(f"{k} {v:,}" for k, v in profiles.most_common()))
    print(f"  steps that spawn: {spawn_steps:,}; two or more at once {batched:,} ({pct(batched, spawn_steps)}); one right after another {serial:,}")
    print("  brief length, median characters: " + ", ".join(f"{k} {median(v):,.0f}" for k, v in sorted(briefs.items())))
    print(f"  worker briefs {worker_briefs['all']:,}: say what to report {worker_briefs['say what to report']:,}, say whose files are whose {worker_briefs['say whose files are whose']:,}")

    print("\n--- 1. Workers side by side ---")
    for how in ("side by side", "alone"):
        print(f"  reports from workers that ran {how:<13}{reports[how]:>5,}; naming another agent's work or a failure not theirs {reports_naming_others[how]:>4,} ({pct(reports_naming_others[how], reports[how])})")
    print(f"  pairs of workers running at once: {worker_pairs:,} in {len(leads_with_pairs):,} leads; patching the same file meanwhile: {same_file_pairs:,} pairs in {len(leads_with_same_file):,} leads")
    print(f"  their patches to those files: {shared_patches:,}, failed {shared_failed:,} ({pct(shared_failed, shared_patches)}); every file a worker patched {worker_patches:,}, failed {worker_failed:,} ({pct(worker_failed, worker_patches)})")

    print(f"\n--- 2. ask_lead, pre-v3.67 only ({len(asked):,} calls) ---")
    print(f"  the profile lacked a tool the task needed: {len(no_tool):,}; the brief had unfilled placeholders: {len(unfilled):,}")
    for q in (no_tool + unfilled)[: a.samples]:
        print(f"      {' '.join(q.split())[:150]}")

    print(f"\n--- 3. After a summary ({summaries:,} summaries) ---")
    print(f"  taken while a subagent worked: {summary_with_subs:,}; while a reply from another workspace was owed: {summary_with_replies:,}")
    print(f"  team list calls {team_lists:,}, within 6 steps of a summary {team_lists_after:,}; old workspace list calls {workspace_lists:,}, within 6 steps {workspace_lists_after:,}")

    print("\n--- 4. While the lead waits ---")
    print(f"  files the lead read while a read-only agent ran: {lead_reads:,}; that a running read-only agent read too: {lead_reads_repeated:,} ({pct(lead_reads_repeated, lead_reads)})")
    print(f"  list calls (team or old workspace) while a reply was owed: {lists_while_owed:,}")
    print(f"  turns a report started that could only wait for the rest: {waiting_turns:,}, ${waiting_cost:,.2f}")

    print(f"\n--- 5. Worktrees ({worktrees:,} sessions started in one) ---")
    print(f"  installed dependencies or ran a cold build: {cold:,} ({pct(cold, worktrees)})")

    print(f"\n--- other workspaces: team with workspace/worktree, old workspace tool ({sends:,} sends, {send_failed:,} failed) ---")
    print(f"  first messages {first_messages:,}, naming commits {first_say_commit:,}; follow-ups {follow_ups:,}, status pings {status_pings:,}")
    for error, n in send_errors.most_common(a.samples):
        print(f"  {n:>5,}  {error}")
    print(f"  merge, rebase and cherry-pick commands by leads: {integrations:,}; with a conflict in the result: {conflicts:,}")


if __name__ == "__main__":
    main()
