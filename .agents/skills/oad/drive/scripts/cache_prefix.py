#!/usr/bin/env python3
"""How much of each model request a provider's prompt cache could reuse.

    cache_prefix.py <model-requests.jsonl> [--json]

Providers cache a request by its prefix: tools, then the system prompt, then
the messages in order. A turn reuses the cache only as far as its request
starts with the previous request of the same conversation. This reads the
requests the drive stub logged, groups them into conversations by their first
user message, and prints, per conversation, how many streamed requests it made
and the smallest and mean share of the previous request each one starts with.
1.0 means every request extends the one before it, so nothing before the new
messages is ever sent uncached.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(p.get("text", "") for p in content if isinstance(p, dict) and isinstance(p.get("text"), str))
    return ""


def parts(protocol: str, body: dict[str, Any]) -> tuple[list[str], str]:
    """``(the request's prefix pieces in cache order, its first user text)``."""
    dump = lambda v: json.dumps(v, sort_keys=True, ensure_ascii=False)  # noqa: E731
    if protocol == "responses":
        raw = body.get("input")
        messages = raw if isinstance(raw, list) else [{"role": "user", "content": raw}]
        head = [dump(body.get("tools") or []), dump(body.get("instructions") or "")]
    elif protocol == "messages":
        messages = body.get("messages") or []
        head = [dump(body.get("tools") or []), dump(body.get("system") or "")]
    else:
        messages = body.get("messages") or []
        head = [dump(body.get("tools") or [])]
    first = next((_text(m.get("content")) for m in messages if isinstance(m, dict) and m.get("role") == "user" and _text(m.get("content"))), "")
    return head + [dump(m) for m in messages], first


def shared_share(prev: list[str], cur: list[str]) -> float:
    """The share of ``prev`` (by characters) that ``cur`` starts with."""
    a, b = "\n".join(prev), "\n".join(cur)
    n = 0
    for x, y in zip(a, b):
        if x != y:
            break
        n += 1
    return n / len(a) if a else 1.0


def conversations(lines: list[dict[str, Any]]) -> dict[str, list[list[str]]]:
    """Each conversation's streamed requests, in order, keyed by its first user text."""
    out: dict[str, list[list[str]]] = {}
    for line in lines:
        if not line.get("stream"):
            continue  # title requests
        pieces, first = parts(line.get("protocol", "chat"), line.get("request") or {})
        out.setdefault(first, []).append(pieces)
    return out


def report(lines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    rows = []
    for first, reqs in conversations(lines).items():
        shares = [shared_share(p, c) for p, c in zip(reqs, reqs[1:])]
        rows.append({
            "conversation": " ".join(first.split())[:70],
            "requests": len(reqs),
            "min": round(min(shares), 4) if shares else None,
            "mean": round(sum(shares) / len(shares), 4) if shares else None,
        })
    return rows


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("log", type=Path)
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)
    lines = [json.loads(x) for x in args.log.read_text(encoding="utf-8").splitlines() if x.strip()]
    rows = report(lines)
    if args.json:
        print(json.dumps(rows, indent=2))
        return 0
    print(f"{'requests':>8}  {'min':>6}  {'mean':>6}  conversation")
    for r in rows:
        fmt = lambda v: "   -  " if v is None else f"{v:6.3f}"  # noqa: E731
        print(f"{r['requests']:>8}  {fmt(r['min'])}  {fmt(r['mean'])}  {r['conversation']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
