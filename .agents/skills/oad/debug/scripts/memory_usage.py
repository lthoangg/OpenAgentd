#!/usr/bin/env python3
"""Is memory used, and does it help? Reads, writes, refusals, page sizes, repeats.

Usage:
    python3 .agents/skills/oad/debug/scripts/memory_usage.py [--days N]
        [--db PATH ...] [--memory-root DIR ...] [--all-pages] [--top N]

Sources, production and dev both unless flags name others:

  * the database (opened read-only): assistant ``tool_calls`` whose arguments
    name a page under a memory root, the ``role='tool'`` row that answered each
    call, and the user's own messages;
  * the memory folders: pinned-page sizes against their limits, page sizes;
  * OTEL spans: ``openagentd.memory.*`` attributes on ``execute_tool`` and
    ``agent_run`` spans (only on builds that write them; absent before).

Traps this encodes:

1. **Memory has no tool of its own in old data.** Before the ``memory`` tool,
   a save was a ``patch`` and a look was a ``read`` or a ``shell`` call, so a
   call counts as memory only when its arguments name a path under a memory
   root (absolute, ``~`` or the dev root). A shell call counts as a write only
   when it redirects, moves or deletes into that path; everything else it does
   there is a read.
2. **A pinned page is cut, not refused, by builds before the budget check.**
   The cut keeps ``limit - 3`` characters of the body (frontmatter stripped)
   and adds ``...``; the tail printed is what no session has seen.
3. **"Said it again" is a heuristic, not a verdict.** A directive is a line a
   memory write added, split into clauses (one line often holds several
   facts); a repeat is a later user message in *another* session whose content
   words cover most of one clause (see ``similar``). Saving the same
   rule again from the same session is the agent working, not the user
   repeating. By default only the pinned pages count: project pages hold
   facts the user mentions again in normal work (``--all-pages`` adds them).
4. **The ``user`` role is not only the user.** Background-command reports,
   scheduled prompts, other agents' messages (``extra`` keys ``from_agent``,
   ``sent_from``, ``reply_from``, ``from_lead``) and hidden app notes arrive as
   user rows. Those are skipped, as is content starting with ``[`` or ``<`` or
   longer than 1,500 chars.
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

HOME = Path.home()
DBS = [HOME / ".local/share/openagentd/openagentd.db", Path(".openagentd/dev/data/openagentd.db")]
SPAN_DIRS = [HOME / ".local/state/openagentd/otel/spans", Path(".openagentd/dev/state/otel/spans")]
MEMORY_ROOTS = [HOME / ".config/openagentd/memory", Path(".openagentd/dev/config/memory")]
PINNED = {"preferences.md": 1500, "user.md": 1000}
JOURNAL_BYTES = 8192
REFUSAL_PREFIX = "Memory not saved:"
# `extra` keys on a user row that another agent or the app wrote, not the user.
NOT_THE_USER = {"from_agent", "sent_from", "reply_from", "from_lead", "hidden_from_user", "command_exit", "background_commands", "delegated_work", "restart_resume"}
ERROR_RE = re.compile(r"^(Error:|\[Failed)|Could not find patch context")
# A memory path as the model writes it: absolute, `~`, or relative to the dev root.
MEM_PATH = re.compile(r"(?:\.config/openagentd|\.openagentd/dev/config)/memory(?:/([\w./-]*\w))?")
PATCH_TARGET = re.compile(r"^\*\*\* (Add|Update|Delete) File: (.+)$", re.M)
SHELL_WRITE = re.compile(r"(>>?|\btee\b|\bsed\s+-i|\brm\b|\bmv\b|\bcp\b)[^|;&\n]*(?:\.config/openagentd|\.openagentd/dev/config)/memory[\w./-]*")
WORD = re.compile(r"[^\W\d_]{4,}")
STOP = set(
    "this that with from have when what your into only them they then than will would should could about there their "
    "which while where also just like make made does done dont didn need want each every other more most some such "
    "user agent always never before after first last same here these those please very much many".split()
)
# "Said it again" thresholds, tuned on the maintainer's data (see `similar`).
MIN_SHARED = 3
MIN_COVER = 0.6
CLAUSE = re.compile(r"(?<=[.;:!?])\s+|\s+[—–-]\s+|,\s+(?:and|but|not|so)\s+")
# Ids and addresses in printed examples: not secrets, but nothing to repeat.
MASK = re.compile(r"\b(?=\w*\d)(?=\w*[A-Z])\w{8,}\b|[\w.+-]+@[\w-]+\.[\w.]+")


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Memory usage and usefulness.")
    p.add_argument("--days", type=int, default=30, help="Lookback window (default: 30)")
    p.add_argument("--db", action="append", type=Path, help="Database (repeatable; default: production and dev)")
    p.add_argument("--memory-root", action="append", type=Path, help="Memory folder (repeatable; default: production and dev)")
    p.add_argument("--all-pages", action="store_true", help="'Said it again' also counts project pages")
    p.add_argument("--top", type=int, default=8, help="Rows per list (default: 8)")
    return p.parse_args()


def args_of(call: dict) -> tuple[str, dict]:
    fn = call.get("function") or {}
    raw = fn.get("arguments") or ""
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else raw
    except Exception:
        parsed = {}
    return (raw if isinstance(raw, str) else json.dumps(raw)), (parsed if isinstance(parsed, dict) else {})


def page_of(path: str) -> str | None:
    m = MEM_PATH.search(path)
    return None if not m else label_of(m.group(1))


def label_of(rel: str | None) -> str:
    """A page path, or ``(folder) <dir>/`` for a look at a folder."""
    if not rel:
        return "(folder) /"
    return rel if rel.endswith(".md") else f"(folder) {rel.rstrip('/')}/"


def classify(name: str, raw: str, args: dict) -> list[tuple[str, str]]:
    """``[(op, page)]`` for one call: op is ``read`` or ``write``."""
    if name == "memory":
        return [("write", str(args.get("page") or "?"))]
    if not MEM_PATH.search(raw):
        return []
    if name == "patch":
        text = str(args.get("patch_text") or raw.replace("\\n", "\n"))
        # A patch that only mentions a memory path (source code, a test) is not a save.
        return [("write", p) for _, t in PATCH_TARGET.findall(text) if (p := page_of(t))]
    if name == "read":
        return [("read", page_of(str(args.get("path") or raw)) or "?")]
    text = raw.replace("\\n", "\n")
    written = {label_of(m.group(1)) for w in SHELL_WRITE.finditer(text) for m in MEM_PATH.finditer(w.group(0))}
    pages = sorted({label_of(m.group(1)) for m in MEM_PATH.finditer(text)})
    return [("write" if p in written else "read", p) for p in pages]


def added_lines(name: str, raw: str, args: dict) -> list[tuple[str, str]]:
    """``[(page, line)]`` a write added: the directives it saved."""
    out: list[tuple[str, str]] = []
    if name == "memory":
        page = str(args.get("page") or "?")
        body = str(args.get("text") or "") + "\n" + str(args.get("content") or "")
        out = [(page, ln) for ln in body.splitlines()]
    elif name == "patch":
        page = "?"
        for ln in str(args.get("patch_text") or "").splitlines():
            if (m := PATCH_TARGET.match(ln)):
                page = page_of(m.group(2)) or ""
            elif page and ln.startswith("+"):
                out.append((page, ln[1:]))
    cleaned = []
    for page, ln in out:
        ln = ln.strip().lstrip("-*").strip()
        if ln and not ln.startswith("#") and len(ln) >= 20:
            cleaned.append((page, ln))
    return cleaned


def words(text: str) -> set[str]:
    return {w for w in (x.lower() for x in WORD.findall(text)) if w not in STOP}


def similar(directive: set[str], message: set[str]) -> bool:
    """A message restates a clause when it shares at least MIN_SHARED content
    words with it and those cover at least MIN_COVER of the clause's words.

    Tuned on 120 days of the maintainer's data (28 saved pinned-page lines,
    58 clauses, ~8,400 user messages). Jaccard >= 0.35 with 4 shared words on
    whole lines found nothing: a message is longer than a rule, so the union
    punishes length. Whole-line coverage at 3 words / 0.34 found 22 hits,
    mostly noise ("check", "explicit", "tests"). Clauses at 3 words / 0.6
    found 19, every one the user restating the same saved path; at 4 words
    nothing is left, since a clause has few content words."""
    shared = directive & message
    return len(shared) >= MIN_SHARED and len(shared) / len(directive) >= MIN_COVER


def body_of(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = text.split("\n")
    if lines and lines[0].strip() == "---":
        for i in range(1, len(lines)):
            if lines[i].strip() == "---":
                text = "\n".join(lines[i + 1 :])
                break
    return text.strip()


def pct(values: list[float], p: int) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    return s[min(len(s) - 1, round(p / 100 * (len(s) - 1)))]


def cut(s: str, n: int = 110) -> str:
    s = " ".join(s.split())
    return s if len(s) <= n else s[: n - 1] + "…"


def scan_db(path: Path, since: str, st: dict) -> None:
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    label = "prod" if str(path).startswith(str(HOME / ".local")) else path.name
    top = {
        sid
        for (sid,) in con.execute(
            "select id from chat_sessions where parent_session_id is null and scheduled_task_name is null"
        )
    }
    st["top_sessions"] += con.execute(
        "select count(*) from chat_sessions where parent_session_id is null and scheduled_task_name is null and created_at >= ?",
        (since,),
    ).fetchone()[0]
    rows = con.execute(
        "select session_id, created_at, tool_calls from session_messages where role='assistant' and tool_calls is not null"
        " and created_at >= ? and (tool_calls like '%openagentd/memory%' or tool_calls like '%openagentd/dev/config/memory%'"
        " or tool_calls like '%\"name\": \"memory\"%' or tool_calls like '%\"name\":\"memory\"%')",
        (since,),
    ).fetchall()
    calls: dict[str, tuple] = {}
    for sid, ts, tc in rows:
        try:
            parsed = json.loads(tc)
        except Exception:
            continue
        for call in parsed or []:
            name = (call.get("function") or {}).get("name", "")
            raw, args = args_of(call)
            ops = classify(name, raw, args)
            if not ops:
                continue
            key = f"{label}:{sid}"
            calls[call.get("id", "")] = (key, ts, name, ops)
            st["sessions"].add(key)
            if sid in top:
                st["top_touching"].add(key)
            st["by_tool"][name] += 1
            for op, page in ops:
                st["month"][(ts[:7], op)] += 1
                st["page"][(op, page)] += 1
            for page, line in added_lines(name, raw, args):
                st["directives"].append((ts, key, page, line))
    ids = [i for i in calls if i]
    for i in range(0, len(ids), 500):
        chunk = ids[i : i + 500]
        q = f"select tool_call_id, content from session_messages where role='tool' and tool_call_id in ({','.join('?' * len(chunk))})"
        for tcid, content in con.execute(q, chunk):
            text = (content or "").strip()
            name = calls[tcid][2]
            # A tool error reaches the model as "Error: <message>".
            if text.removeprefix("Error: ").startswith(REFUSAL_PREFIX):
                st["refused"].append((calls[tcid][1], name, cut(text)))
            elif ERROR_RE.search(text[:300]):
                first = text.splitlines()[0] if text else ""
                st["errors"].append((calls[tcid][1], name, cut(re.sub(r"['\"]?(?:/|~)[^\s'\"]+['\"]?", "<path>", first), 70)))
    for sid, ts, content, extra in con.execute(
        "select session_id, created_at, content, extra from session_messages where role='user' and kind='chat' and created_at >= ?",
        (since,),
    ):
        if sid not in top or not content or content[:1] in "[<" or len(content) > 1500:
            continue
        try:
            keys = set(json.loads(extra or "{}"))
        except Exception:
            keys = set()
        if keys & NOT_THE_USER:
            continue
        st["user_msgs"].append((ts, f"{label}:{sid}", content))
    con.close()


def scan_spans(since_day: str, st: dict) -> None:
    for d in SPAN_DIRS:
        for f in sorted(d.glob("*.jsonl")):
            if f.name[:10] < since_day:
                continue
            with f.open(errors="ignore") as h:
                for line in h:
                    if "openagentd.memory." not in line:
                        continue
                    try:
                        a = json.loads(line).get("attributes") or {}
                    except Exception:
                        continue
                    if "openagentd.memory.op" in a:
                        st["span_ops"][(a["openagentd.memory.op"], a.get("openagentd.memory.page", "?"))] += 1
                        if a.get("openagentd.memory.refused"):
                            st["span_refused"] += 1
                    if "openagentd.memory.block_chars" in a:
                        st["blocks"].append(float(a["openagentd.memory.block_chars"]))
                        st["block_pages"].append(float(a.get("openagentd.memory.pages") or 0))
                        for p in filter(None, str(a.get("openagentd.memory.truncated") or "").split(",")):
                            st["span_truncated"][p] += 1
                        if int(a.get("openagentd.memory.folder_pages") or 0) > 0:
                            st["folder_runs"] += 1
                        if int(a.get("openagentd.memory.left_out") or 0) > 0:
                            st["left_out_runs"] += 1


def report_pages(roots: list[Path], top: int) -> None:
    print("\n== Pages now (limits: preferences.md 1,500 chars, user.md 1,000; journal-sized > 8 KB)")
    for root in roots:
        if not root.is_dir():
            continue
        print(f"  {root}")
        for name, limit in PINNED.items():
            f = root / name
            if not f.is_file():
                print(f"    {name:<16} missing")
                continue
            body = body_of(f.read_text(errors="replace"))
            flag = "OVER LIMIT" if len(body) > limit else "ok"
            print(f"    {name:<16} {len(body):>5} / {limit} chars  {flag}")
            if len(body) > limit:
                print(f"      never shown: {cut(body[limit - 3 :], 120)!r}")
        pages = [
            (p.stat().st_size, p.relative_to(root).as_posix())
            for p in root.rglob("*.md")
            if not any(part.startswith(".") for part in p.relative_to(root).parts)
            and p.relative_to(root).as_posix() not in PINNED
        ]
        for size, rel in sorted(pages, reverse=True)[: max(top, 10)]:
            print(f"    {rel:<40} {size:>7} B  {'JOURNAL-SIZED' if size > JOURNAL_BYTES else ''}")


def main() -> None:
    a = parse_args()
    now = datetime.now(timezone.utc)
    since_dt = now - timedelta(days=a.days)
    since = since_dt.strftime("%Y-%m-%d %H:%M:%S")
    st: dict = {
        "top_sessions": 0,
        "sessions": set(),
        "top_touching": set(),
        "by_tool": Counter(),
        "month": Counter(),
        "page": Counter(),
        "directives": [],
        "refused": [],
        "errors": [],
        "user_msgs": [],
        "span_ops": Counter(),
        "span_refused": 0,
        "blocks": [],
        "block_pages": [],
        "span_truncated": Counter(),
        "folder_runs": 0,
        "left_out_runs": 0,
    }
    dbs = [p for p in (a.db or DBS) if p.is_file()]
    for db in dbs:
        scan_db(db, since, st)
    scan_spans(since_dt.strftime("%Y-%m-%d"), st)

    print(f"Memory usage, last {a.days} days (since {since} UTC); databases: {', '.join(map(str, dbs)) or 'none'}")
    print("\n== Reach")
    print(f"  top-level, non-scheduled sessions started: {st['top_sessions']}")
    print(f"  of them touching memory: {len(st['top_touching'])}  (all sessions touching memory, members included: {len(st['sessions'])})")
    print(f"  calls by tool: {dict(st['by_tool'].most_common())}")
    print("\n== Reads and writes per month (one call can touch several pages)")
    for month in sorted({m for m, _ in st["month"]}):
        print(f"  {month}  read {st['month'][(month, 'read')]:>4}  write {st['month'][(month, 'write')]:>4}")
    print("\n== Per page")
    pages = sorted({p for _, p in st["page"]}, key=lambda p: -(st["page"][("read", p)] + st["page"][("write", p)]))
    for p in pages[: a.top * 2]:
        print(f"  {p:<42} read {st['page'][('read', p)]:>4}  write {st['page'][('write', p)]:>4}")

    print(f"\n== Refusals ('{REFUSAL_PREFIX}'): {len(st['refused'])}")
    for ts, name, text in sorted(st["refused"])[-a.top :]:
        print(f"  {ts[:16]} {name:<6} {text}")
    print(f"== Errors: {len(st['errors'])}")
    shapes = Counter(t for _, _, t in st["errors"])
    for shape, n in shapes.most_common(a.top):
        last = max(ts for ts, _, t in st["errors"] if t == shape)
        print(f"  {n:>3}x  last {last[:10]}  {shape}")

    report_pages([r for r in (a.memory_root or MEMORY_ROOTS)], a.top)

    print("\n== Spans with openagentd.memory.* attributes")
    if not st["span_ops"] and not st["blocks"]:
        print("  none yet (builds before the memory telemetry do not write them)")
    else:
        ops = Counter()
        for (op, _), n in st["span_ops"].items():
            ops[op] += n
        print(f"  tool spans: {dict(ops)}  refused: {st['span_refused']}")
        for (op, page), n in st["span_ops"].most_common(a.top):
            print(f"    {op:<5} {page:<40} {n}")
        b = st["blocks"]
        if b:
            print(f"  runs: {len(b)}  memory block chars p50 {pct(b, 50):.0f}  p90 {pct(b, 90):.0f}  max {max(b):.0f}"
                  f"  pages p50 {pct(st['block_pages'], 50):.0f}  runs with folder pages: {st['folder_runs']}")
            print(f"  runs with a pinned page cut: {dict(st['span_truncated'])}")
            print(f"  runs whose page list left pages out: {st['left_out_runs']}")

    # Said it again.
    seen: dict[frozenset[str], tuple] = {}
    for ts, key, page, line in sorted(st["directives"]):
        if not a.all_pages and page not in PINNED:
            continue
        for clause in CLAUSE.split(line):
            w = words(clause)
            if len(w) >= MIN_SHARED and frozenset(w) not in seen:
                seen[frozenset(w)] = (ts, key, page, clause.strip(), w)
    directives = list(seen.values())
    msgs = st["user_msgs"]
    hits = []
    for ts, key, content in msgs:
        mw = words(content)
        for dts, dkey, page, line, w in directives:
            if dts < ts and dkey != key and similar(w, mw):
                hits.append((ts, page, line, content))
                break
    rate = 100 * len(hits) / len(msgs) if msgs else 0.0
    scope = "all pages" if a.all_pages else "preferences.md and user.md"
    print(f"\n== Said it again ({scope}; >= {MIN_SHARED} shared words covering >= {MIN_COVER:.0%} of a saved clause)")
    print(f"  saved clauses: {len(directives)}  user messages checked: {len(msgs)}")
    print(f"  messages restating a saved clause in a later session: {len(hits)}  ({rate:.2f} per 100 user messages)")
    for (page, line), n in Counter((p, ln) for _, p, ln, _ in hits).most_common(a.top):
        print(f"  {n:>3}x  {page}: {cut(line, 80)!r}")
    for ts, page, line, content in hits[-a.top :]:
        print(f"  {ts[:10]} <- {cut(MASK.sub('<id>', content), 100)!r}")


if __name__ == "__main__":
    main()
