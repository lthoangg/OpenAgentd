"""The shell lines the adapter runs in a task container."""

from __future__ import annotations

import shlex

# Where a Linux image keeps its CA certificates, in the order agentd looks.
_CA_FILES = (
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/ssl/ca-bundle.pem",
    "/etc/pki/tls/cacert.pem",
    "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem",
    "/etc/ssl/cert.pem",
)

# Prints "yes" when the image has CA certificates, "no" when it has none.
HAS_CA_COMMAND = f"for f in {' '.join(_CA_FILES)}; do if [ -s $f ]; then echo yes; exit 0; fi; done; echo no"


def run_command(
    *, binary: str, model: str, thinking: str | None, prompt_file: str, logs: str, ca_file: str, time_limit: int | None = None, final_check: bool = False
) -> str:
    """One ``agentd run`` turn with the contents of ``prompt_file`` as the prompt.

    The prompt goes in on stdin, not on the command line: a task's own
    ``pkill -f`` matches the command line of every process, and killed
    ``agentd`` when the instruction held the pattern it searched for.

    ``time_limit`` (seconds) and ``final_check`` turn on ``agentd run``'s
    remaining-time notes and its one check of the work before it ends; both
    are off unless given.

    ``ca_file`` is the bundle the adapter uploads to an image that has no CA
    certificates; without one agentd reaches no provider.
    """
    level = f" --thinking {shlex.quote(thinking)}" if thinking else ""
    level += f" --time-limit {int(time_limit)}" if time_limit else ""
    level += " --final-check" if final_check else ""
    ca = shlex.quote(ca_file)
    return (
        f"if [ -s {ca} ]; then export SSL_CERT_FILE={ca}; fi; "
        f"{shlex.quote(binary)} run --json --model {shlex.quote(model)}{level} --prompt - "
        f"< {shlex.quote(prompt_file)} "
        f"> {logs}/openagentd.jsonl 2> {logs}/openagentd.stderr"
    )
