#!/usr/bin/env python3
"""How the lead agent uses the ``todo`` board, and what it costs.

Usage:
    python3 .agents/skills/oad/debug/scripts/todo_usage.py [--days 30]

Reads OTEL spans (calls, round trips, cost, compactions) and the app logs
(``tool_start`` args: what each call did) from the production and dev state
roots. Lead agents only: team members have no ``todo``.

Prints the baseline the board's design is judged by:

- adoption by session size, and how often a board follows a plan;
- ``todo`` calls that took a model call of their own (nothing else in that
  response), and that call's share of model cost and time;
- completions marked in batches (a board that lags the work);
- tasks created after a plan in the same session (approval seeds the board
  from the plan's steps, so these should be near zero once it does);
- compactions after a board existed, with and without a plan.

Traps:

1. **Logged ``args=`` are cut at 500 chars**, so counts parsed from them are a
   floor for long calls (big ``create`` batches). They use a regex, not JSON.
2. **Logs rotate far sooner than spans.** The log-based table covers only the
   days the logs still hold; it prints that range.
3. **A response's tools are the ``execute_tool`` spans that start after that
   chat span ends and before the next one starts**, within one run.
4. **"Own round trip" is an upper bound on waste**: without ``todo`` the model
   would still have made that call for its next tool, one step later.
"""

from __future__ import annotations

import argparse
import bisect
import json
import re
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

STATE_DIRS = [
    Path.home() / ".local/state/openagentd",
    Path(".openagentd/dev/state"),
]
ALIASES = {"todo_manage": "todo", "todos": "todo", "todo_write": "todo", "submit_plan": "plan"}
BUCKETS = [(10, "<10"), (30, "10-29"), (100, "30-99"), (300, "100-299"), (10**9, "300+")]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Audit the todo board.")
    parser.add_argument("--days", type=int, default=30, help="Lookback window (default: 30)")
    return parser.parse_args()


def tool_name(raw: str | None) -> str:
    name = (raw or "").lower().removeprefix("mcp_")
    return ALIASES.get(name, name)


def pct(n: float, d: float) -> str:
    return f"{100 * n / d:.1f}%" if d else "-"


def is_lead(agent: str | None) -> bool:
    return bool(agent) and "#" not in agent


def load_spans(start_ns: int, cutoff_key: str):
    """``(tools, chats, compactions)``: lead spans in the window."""
    tools, chats, compactions = [], [], []
    for state in STATE_DIRS:
        for path in sorted((state / "otel/spans").glob("*.jsonl")):
            if path.stem < cutoff_key:
                continue
            with path.open(errors="ignore") as handle:
                for line in handle:
                    if '"execute_tool' not in line and '"chat ' not in line and '"summarization"' not in line:
                        continue
                    try:
                        span = json.loads(line)
                    except ValueError:
                        continue
                    if span.get("start_time", 0) < start_ns:
                        continue
                    a = span.get("attributes", {})
                    if not is_lead(a.get("gen_ai.agent.name")):
                        continue
                    row = {
                        "sid": a.get("gen_ai.conversation.id"),
                        "run": a.get("run_id"),
                        "st": span["start_time"],
                        "et": span.get("end_time", span["start_time"]),
                        "ms": span.get("duration_ms") or 0,
                    }
                    kind = span["name"].split(" ")[0]
                    if kind == "execute_tool":
                        row["tool"] = tool_name(a.get("gen_ai.tool.name"))
                        row["call"] = a.get("gen_ai.tool.call.id")
                        tools.append(row)
                    elif kind == "chat":
                        row["cost"] = a.get("gen_ai.usage.estimated_cost_usd") or 0
                        chats.append(row)
                    elif kind == "summarization":
                        row["board_carried"] = a.get("summarization.board_carried")
                        compactions.append(row)
    return tools, chats, compactions


def todo_log_calls(start: datetime):
    """``(call id, args, time)`` for every logged ``todo`` call in the window."""
    out = []
    for state in STATE_DIRS:
        for path in sorted((state / "logs/app").glob("app*.log")):
            with path.open(errors="ignore") as handle:
                for line in handle:
                    if "tool=todo " not in line or "tool_start" not in line:
                        continue
                    try:
                        rec = json.loads(line)["record"]
                    except (ValueError, KeyError):
                        continue
                    when = datetime.fromtimestamp(rec["time"]["timestamp"], timezone.utc)
                    m = re.search(r"tool=todo id=(\S+) args=(.*)", rec.get("message", ""), re.S)
                    if m and when >= start:
                        out.append((m.group(1), m.group(2), when))
    return out


def main() -> None:
    args = parse_args()
    start = datetime.now(timezone.utc) - timedelta(days=args.days)
    start_ns = int(start.timestamp() * 1e9)
    tools, chats, compactions = load_spans(start_ns, start.strftime("%Y-%m-%d-%H"))
    print(f"=== todo board audit (last {args.days}d, from {start:%Y-%m-%d %H:%M} UTC) ===")
    if not tools:
        print("No lead tool spans in window.")
        return

    # ── sessions ────────────────────────────────────────────────────────────
    sessions: dict[str, dict] = defaultdict(lambda: {"tools": Counter(), "first": {}, "compactions": []})
    for t in sorted(tools, key=lambda r: r["st"]):
        s = sessions[t["sid"]]
        s["tools"][t["tool"]] += 1
        s["first"].setdefault(t["tool"], t["st"])
    for c in compactions:
        if c["sid"] in sessions:
            sessions[c["sid"]]["compactions"].append(c)

    print(f"\n--- Adoption ({len(sessions)} lead sessions with tools) ---")
    print(f"{'tool calls':>10} {'sessions':>9} {'todo':>7} {'plan':>7}")
    by_bucket: dict[str, list] = defaultdict(list)
    for s in sessions.values():
        n = sum(s["tools"].values())
        by_bucket[next(label for top, label in BUCKETS if n < top)].append(s)
    for _, label in BUCKETS:
        group = by_bucket[label]
        todo = sum(1 for s in group if s["tools"]["todo"])
        plan = sum(1 for s in group if s["tools"]["plan"])
        print(f"{label:>10} {len(group):>9} {pct(todo, len(group)):>7} {pct(plan, len(group)):>7}")

    boards = [s for s in sessions.values() if s["tools"]["todo"]]
    after_plan = [s for s in boards if s["first"].get("plan", 1 << 62) < s["first"]["todo"]]
    all_calls = len(tools)
    todo_calls = sum(s["tools"]["todo"] for s in boards)
    print(f"\nsessions with a board: {len(boards)}; board after a plan: {len(after_plan)} ({pct(len(after_plan), len(boards))})")
    print(f"todo calls: {todo_calls} ({pct(todo_calls, all_calls)} of {all_calls} tool calls)")

    # ── round trips ─────────────────────────────────────────────────────────
    per_run: dict[str, dict] = defaultdict(lambda: {"chats": [], "tools": []})
    for c in chats:
        per_run[c["run"]]["chats"].append(c)
    for t in tools:
        per_run[t["run"]]["tools"].append(t)
    with_todo = alone = 0
    alone_cost = alone_ms = total_cost = total_ms = 0.0
    for run in per_run.values():
        ordered = sorted(run["chats"], key=lambda r: r["st"])
        total_cost += sum(c["cost"] for c in ordered)
        total_ms += sum(c["ms"] for c in ordered)
        ends = [c["et"] for c in ordered]
        responses: dict[int, list[str]] = defaultdict(list)
        for t in run["tools"]:
            i = bisect.bisect_right(ends, t["st"]) - 1
            if i >= 0:
                responses[i].append(t["tool"])
        for i, names in responses.items():
            if "todo" not in names:
                continue
            with_todo += 1
            if set(names) == {"todo"}:
                alone += 1
                alone_cost += ordered[i]["cost"]
                alone_ms += ordered[i]["ms"]
    print(f"\n--- Round trips ({len(chats)} lead model calls, ${total_cost:,.0f}, {total_ms / 3.6e6:.1f} h) ---")
    print(f"responses with todo: {with_todo}; todo alone (own model call): {alone} ({pct(alone, with_todo)})")
    print(f"those calls: {pct(alone, len(chats))} of model calls, ${alone_cost:,.2f} ({pct(alone_cost, total_cost)} of cost), {alone_ms / 3.6e6:.2f} h ({pct(alone_ms, total_ms)} of model time)")

    # ── compaction ──────────────────────────────────────────────────────────
    print("\n--- Compaction after a board existed ---")
    for label, group, planned in (("with a plan", after_plan, True), ("without a plan", [s for s in boards if s not in after_plan], False)):
        hit = [s for s in group if any(c["st"] > s["first"]["todo"] for c in s["compactions"])]
        carried = sum(1 for s in hit for c in s["compactions"] if c["board_carried"])
        note = "board restated with the plan" if planned else f"compactions that carried <task_board>: {carried}"
        print(f"{label:>15}: {len(group)} sessions, {len(hit)} compacted after the board ({note})")

    # ── what the calls did (logs) ───────────────────────────────────────────
    logged = todo_log_calls(start)
    if not logged:
        print("\nNo todo calls in the logs for this window.")
        return
    span_of = {t["call"]: t for t in tools if t["tool"] == "todo" and t["call"]}
    first_plan = {sid: s["first"]["plan"] for sid, s in sessions.items() if "plan" in s["first"]}
    batches: Counter = Counter()
    creates = creates_after_plan = 0
    for call, raw, _ in logged:
        done = len(re.findall(r'\{[^{}]*"action"\s*:\s*"update"[^{}]*"status"\s*:\s*"completed"[^{}]*\}|\{[^{}]*"status"\s*:\s*"completed"[^{}]*"action"\s*:\s*"update"[^{}]*\}', raw))
        if done:
            batches["1" if done == 1 else "2+"] += 1
        n = len(re.findall(r'"action"\s*:\s*"create"', raw))
        creates += n
        span = span_of.get(call)
        if span and first_plan.get(span["sid"], 1 << 62) < span["st"]:
            creates_after_plan += n
    first, last = min(w for *_, w in logged), max(w for *_, w in logged)
    print(f"\n--- What the calls did (logs {first:%Y-%m-%d} to {last:%Y-%m-%d}, {len(logged)} calls) ---")
    marked = batches["1"] + batches["2+"]
    print(f"calls that mark tasks completed: {marked}; one at a time: {batches['1']}; two or more at once: {batches['2+']} ({pct(batches['2+'], marked)})")
    print(f"tasks created: {creates}; created after a plan in the same session: {creates_after_plan} ({pct(creates_after_plan, creates)})")


if __name__ == "__main__":
    main()
