"""Harbor adapter: runs OpenAgentd on benchmark tasks such as Terminal-Bench.

Harbor (https://harborframework.com) starts one container per task, calls
``install`` and ``configure`` in it, then ``run`` with the task's instruction.
See ``README.md`` beside this file for the commands.
"""

from __future__ import annotations

import asyncio
import re
import shlex
import tempfile
from pathlib import Path

import certifi
from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext
from harbor.models.trajectories.trajectory import Trajectory
from harbor.utils.trajectory_utils import format_trajectory_json

from .command import HAS_CA_COMMAND, run_command
from .release import latest_version, local_binary, release_binary
from .run_log import summarize
from .trajectory import convert

_ROOT = "/installed-agent/openagentd"
_BIN = f"{_ROOT}/bin/agentd"
_CONFIG = f"{_ROOT}/config"
_CA = f"{_ROOT}/ca-certificates.pem"
# The task's instruction, outside the task's workspace.
_PROMPT = f"{_ROOT}/prompt.txt"
_MODEL = re.compile(r"^([a-z0-9_-]+)/([A-Za-z0-9._:-]+)$")
# Release binaries, kept between trials and jobs.
_CACHE = Path(tempfile.gettempdir()) / "openagentd-bench"
# Trials start several at a time; the first one downloads.
_DOWNLOAD = asyncio.Lock()


class OpenAgentd(BaseInstalledAgent):
    """Puts ``agentd`` (3.61.0 or later) in the task container and runs one
    turn with the task's instruction, unchanged.

    Agent kwargs (``--ak``):
      ``config_dir``  host folder holding the ``credentials.yaml`` to use (required)
      ``thinking``    thinking level passed to ``agentd run --thinking``
      ``version``     release to install (default: the latest)
      ``time_limit``  seconds of the task's agent timeout: `agentd run` then tells
                      the agent how much is left at 50%, 75% and 90% of it.
                      Harbor does not give an agent its timeout, so pass it
                      here (default: no notes)
      ``final_check`` ``true``: before the first text answer ends the run, the
                      agent checks its work against the task once (default: off)
      ``dist_dir``    use local builds instead of a release:
                      ``<dist_dir>/<target>/agentd``
    """

    def __init__(
        self,
        *args,
        config_dir: str | None = None,
        thinking: str | None = None,
        time_limit: str | int | None = None,
        final_check: str | bool = False,
        dist_dir: str | None = None,
        **kwargs,
    ):
        super().__init__(*args, **kwargs)
        match = _MODEL.match(self.model_name or "")
        if not match:
            raise ValueError("pass the model as -m <provider>/<model>, for example -m codex/gpt-5.5")
        self._provider, self._model = match.groups()
        self._credentials = Path(config_dir or "").expanduser() / "credentials.yaml"
        if not config_dir or not self._credentials.is_file():
            raise FileNotFoundError("pass --ak config_dir=<folder holding credentials.yaml>; see scripts/bench/README.md")
        if thinking is not None and not re.fullmatch(r"[a-z]+", str(thinking)):
            raise ValueError(f"thinking level {thinking!r} is not a word")
        self._thinking = thinking
        self._time_limit = int(time_limit) if time_limit not in (None, "") else None
        if self._time_limit is not None and self._time_limit <= 0:
            raise ValueError("time_limit is a number of seconds above 0")
        self._final_check = str(final_check).strip().lower() in ("1", "true", "yes", "on")
        self._dist_dir = Path(dist_dir).expanduser() if dist_dir else None

    @staticmethod
    def name() -> str:
        return "openagentd"

    def get_version_command(self) -> str | None:
        return f"{_BIN} --version"

    def parse_version(self, stdout: str) -> str:
        return stdout.strip().removeprefix("agentd").strip().removeprefix("v")

    async def install(self, environment: BaseEnvironment) -> None:
        # The binary comes from the host: a task image needs no curl, and
        # some cannot install it.
        machine = (await self.exec_as_root(environment, command="uname -m")).stdout or ""
        async with _DOWNLOAD:
            binary = await asyncio.to_thread(self._binary, machine)
        await self.exec_as_root(environment, command=f"mkdir -p {_ROOT}/bin")
        await environment.upload_file(binary, _BIN)
        await self.exec_as_root(environment, command=f"chmod 755 {_BIN}")
        # A bare image (`ubuntu:24.04`) has no CA certificates, and agentd
        # reads the system's. The bundle goes beside the binary, not into
        # the system, so the task's own tests see the image as it was.
        if "yes" not in ((await self.exec_as_root(environment, command=HAS_CA_COMMAND)).stdout or ""):
            await environment.upload_file(Path(certifi.where()), _CA)
            await self.exec_as_root(environment, command=f"chmod 644 {_CA}")

    def _binary(self, machine: str) -> Path:
        if self._dist_dir:
            return local_binary(self._dist_dir, machine)
        if not self._version:
            self._version = latest_version()
        return release_binary(self._version, machine, _CACHE)

    async def configure(self, environment: BaseEnvironment) -> None:
        # A session title is one more model call per task.
        settings = "title_generation:\n  enabled: false\n"
        await self.exec_as_root(environment, command=f"mkdir -p {_CONFIG}")
        await self._upload_config_text(environment, content=settings, remote_path=f"{_CONFIG}/settings.yaml", filename="settings.yaml")
        await environment.upload_file(self._credentials, f"{_CONFIG}/credentials.yaml")
        owner = f"chown -R {shlex.quote(str(environment.default_user))} {_CONFIG} && " if environment.default_user is not None else ""
        await self.exec_as_root(environment, command=f"{owner}chmod 700 {_CONFIG} && chmod 600 {_CONFIG}/credentials.yaml")

    @with_prompt_template
    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        self._instruction = instruction
        # On stdin: the instruction would otherwise sit in agentd's command
        # line, where a task's `pkill -f` can match it.
        await self._upload_config_text(environment, content=instruction, remote_path=_PROMPT, filename="prompt.txt")
        await self.exec_as_agent(
            environment,
            command=run_command(
                binary=_BIN,
                model=f"{self._provider}:{self._model}",
                thinking=self._thinking,
                time_limit=self._time_limit,
                final_check=self._final_check,
                prompt_file=_PROMPT,
                logs=self.environment_logs_dir.as_posix(),
                ca_file=_CA,
            ),
            # The app log goes beside the run's output, which is kept even
            # when the run times out.
            env={"OPENAGENTD_CONFIG_DIR": _CONFIG, "OPENAGENTD_STATE_DIR": f"{self.environment_logs_dir.as_posix()}/state"},
        )

    def populate_context_post_run(self, context: AgentContext) -> None:
        log = self.logs_dir / "openagentd.jsonl"
        if not log.is_file():
            return
        totals = summarize(log)
        context.n_input_tokens = totals["input_tokens"]
        context.n_cache_tokens = totals["cached_tokens"]
        context.n_output_tokens = totals["output_tokens"]
        context.cost_usd = totals["cost_usd"]
        context.metadata = {"model_calls": totals["model_calls"], "error": totals["error"]}
        self._write_trajectory(log)

    def _write_trajectory(self, log: Path) -> None:
        """``trajectory.json`` beside the log: a benchmark submission can ask for one with every solved trial."""
        try:
            data = convert(log, instruction=getattr(self, "_instruction", None), agent_version=self.version(), model_name=self.model_name, session_id=None)
            if data is not None:
                trajectory = Trajectory.model_validate(data)
                (self.logs_dir / "trajectory.json").write_text(format_trajectory_json(trajectory.to_json_dict()), encoding="utf-8")
        except Exception as e:  # a log that does not convert must not fail the trial
            self.logger.warning(f"could not write trajectory.json: {e}")
