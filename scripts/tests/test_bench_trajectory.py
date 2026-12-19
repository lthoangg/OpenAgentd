"""``scripts/bench/trajectory.py`` turns an ``agentd run --json`` log into an ATIF trajectory."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).resolve().parents[1] / "bench/trajectory.py"
_spec = importlib.util.spec_from_file_location("bench_trajectory", _SCRIPT)
assert _spec and _spec.loader
trajectory = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(trajectory)

_MODEL = {"model": "acme:big"}


def _ev(event: str, **data) -> dict:
    return {"event": event, "data": {"type": event, "agent": "code", "metadata": {}, **data}}


def _usage(prompt: int, completion: int, cached: int | None = None, **extra) -> dict:
    return {
        "event": "usage",
        "data": {
            "type": "usage",
            "prompt_tokens": prompt,
            "completion_tokens": completion,
            "total_tokens": prompt + completion,
            "cached_tokens": cached,
            "thoughts_tokens": 7,
            "estimated_cost_usd": None,
            "metadata": {"agent": "code", **_MODEL, **extra},
        },
    }


# One call that thinks, says a word and asks for three tools; one that answers.
_STREAM = [
    {"event": "session", "data": {"type": "session", "session_id": "s1", "metadata": {}}},
    _ev("agent_status", status="working"),
    _ev("thinking", text="Look at ", metadata=_MODEL),
    _ev("thinking", text="the repo.", metadata=_MODEL),
    _ev("message", text="I'll ", metadata=_MODEL),
    _ev("message", text="check.", metadata=_MODEL),
    _ev("tool_call", tool_call_id="c1", name="shell", metadata=_MODEL),
    _ev("tool_call", tool_call_id="c2", name="read", metadata=_MODEL),
    _ev("tool_call", tool_call_id="c3", name="web", metadata=_MODEL),
    _usage(100, 20, 40),
    _ev("tool_start", tool_call_id="c1", name="shell", arguments='{"description":"List files"}'),
    _ev("tool_start", tool_call_id="c2", name="read", arguments='{"path":"a.txt"}'),
    _ev("tool_start", tool_call_id="c3", name="web", arguments="not json"),
    _ev("tool_output_delta", tool_call_id="c1", name="shell", text="a.txt\n", stream="combined", sequence=1),
    _ev("tool_output_delta", tool_call_id="c1", name="shell", text="b.txt\n", stream="combined", sequence=2),
    _ev("tool_end", tool_call_id="c1", name="shell", result=None, metadata={"duration_ms": 5.0, "result_omitted": True, "result_bytes": 12}),
    _ev("tool_end", tool_call_id="c2", name="read", result="hello", metadata={"duration_ms": 1.0}),
    _ev("tool_end", tool_call_id="c3", name="web", result=None, metadata={"result_omitted": True, "result_bytes": 900}),
    _ev("message", text="Done: ", metadata=_MODEL),
    _ev("message", text="two files.", metadata=_MODEL),
    _usage(160, 30, None, turn_total=True),
    _usage(200, 10, 150),
    _usage(360, 40, 190, turn_total=True),
    {"event": "done", "data": {"type": "done", "metadata": {"session_id": "s1"}}},
]


def _write(tmp_path: Path, rows: list[dict]) -> Path:
    log = tmp_path / "openagentd.jsonl"
    log.write_text("\n".join(json.dumps(r) for r in rows) + "\nnot json\n")
    return log


def _convert(tmp_path: Path, rows: list[dict] = _STREAM, instruction: str | None = "Fix the repo.") -> dict:
    out = trajectory.convert(_write(tmp_path, rows), instruction=instruction, agent_version="4.2.0", model_name="acme/big", session_id="s1")
    assert out is not None
    return out


def test_each_model_call_is_one_agent_step_after_the_instruction(tmp_path: Path) -> None:
    out = _convert(tmp_path)
    steps = out["steps"]
    assert [(s["step_id"], s["source"]) for s in steps] == [(1, "user"), (2, "agent"), (3, "agent")]
    assert steps[0]["message"] == "Fix the repo."
    assert steps[1]["reasoning_content"] == "Look at the repo."
    assert steps[1]["message"] == "I'll check."
    assert steps[2]["message"] == "Done: two files."
    assert "tool_calls" not in steps[2]
    assert out["agent"] == {"name": "openagentd", "version": "4.2.0", "model_name": "acme/big"}
    assert out["session_id"] == "s1"


def test_tool_calls_carry_their_arguments_and_results(tmp_path: Path) -> None:
    step = _convert(tmp_path)["steps"][1]
    assert [(c["tool_call_id"], c["function_name"], c["arguments"]) for c in step["tool_calls"]] == [
        ("c1", "shell", {"description": "List files"}),
        ("c2", "read", {"path": "a.txt"}),
        ("c3", "web", {"arguments": "not json"}),
    ]
    results = {r["source_call_id"]: r for r in step["observation"]["results"]}
    # Streamed output stands in for a result the log omits.
    assert results["c1"]["content"] == "a.txt\nb.txt\n"
    assert results["c2"]["content"] == "hello"
    assert results["c3"].get("content") is None
    assert results["c3"]["extra"] == {"result_omitted": True, "result_bytes": 900}


def test_metrics_come_from_the_calls_not_the_turn_totals(tmp_path: Path) -> None:
    out = _convert(tmp_path)
    assert out["steps"][1]["metrics"]["prompt_tokens"] == 100
    assert out["steps"][1]["metrics"]["completion_tokens"] == 20
    assert out["steps"][1]["metrics"]["cached_tokens"] == 40
    assert out["steps"][1]["model_name"] == "acme:big"
    assert out["steps"][2]["metrics"].get("cached_tokens") == 150
    final = out["final_metrics"]
    assert (final["total_prompt_tokens"], final["total_completion_tokens"], final["total_cached_tokens"], final["total_steps"]) == (300, 30, 190, 3)


def test_an_error_is_kept_in_the_notes(tmp_path: Path) -> None:
    rows = [*_STREAM[:11], _ev("error", title="Provider Request Error", message="rejected")]
    assert "Provider Request Error" in _convert(tmp_path, rows)["notes"]


def test_a_log_with_no_model_output_has_no_trajectory(tmp_path: Path) -> None:
    log = _write(tmp_path, [_STREAM[0], _STREAM[-1]])
    assert trajectory.convert(log, instruction=None, agent_version="4.2.0", model_name=None, session_id=None) is None


def test_the_trajectory_passes_harbors_validator(tmp_path: Path) -> None:
    # Harbor is installed as its own tool, not in this test environment:
    # run with its site-packages on PYTHONPATH to exercise this test.
    validator = pytest.importorskip("harbor.utils.trajectory_validator", reason="harbor is not importable here; the ATIF schema was not checked")
    check = validator.TrajectoryValidator()
    assert check.validate(_convert(tmp_path)), check.get_errors()
    assert check.validate(_convert(tmp_path, instruction=None)), check.get_errors()


def _noted(rows: list[dict]) -> list[dict]:
    """``rows`` with the two notes a run with a time limit and a final check gives, ahead of the calls they came before."""
    note = lambda kind, text: {"event": "harness_note", "data": {"kind": kind, "text": text}}  # noqa: E731
    return [*rows[:18], note("time_left", "<time_left>55% passed</time_left>"), *rows[18:], note("final_check", "<final_check>check</final_check>"), _ev("message", text="Checked."), _usage(10, 1)]


def test_harness_notes_are_system_steps_in_order(tmp_path: Path) -> None:
    out = _convert(tmp_path, _noted(_STREAM))
    steps = out["steps"]
    assert [s["source"] for s in steps] == ["user", "agent", "system", "agent", "system", "agent"]
    assert steps[2]["message"] == "<time_left>55% passed</time_left>"
    assert steps[2]["extra"] == {"harness_note": "time_left"}
    assert steps[4]["extra"] == {"harness_note": "final_check"}
    assert steps[5]["message"] == "Checked."
    assert [s["step_id"] for s in steps] == [1, 2, 3, 4, 5, 6]


def test_a_trajectory_with_notes_passes_harbors_validator(tmp_path: Path) -> None:
    validator = pytest.importorskip("harbor.utils.trajectory_validator", reason="harbor is not importable here; the ATIF schema was not checked")
    check = validator.TrajectoryValidator()
    assert check.validate(_convert(tmp_path, _noted(_STREAM))), check.get_errors()
