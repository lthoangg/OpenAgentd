# Retry after the usage runs out

A provider can refuse a run midway: the account is out of usage, the key was
rejected, the service is down. The run stops and the notice in the composer's
place offers Retry and Switch model. Retry continues the run from the step
that failed, on the session's model as it is now. It undoes nothing and sends
no prompt again.

## Sub-features

- Retry while the account is still out of usage stops on the same notice.
- Switch model, then Retry: the run finishes on the new model.
- The finished steps, the files they wrote and the one prompt stay.

## How to get to it (user POV)

- Send a task that takes several steps on an account close to its limit.

## Driving it with Playwright

- `drive:shell <command>` and, on the next line, `drive:spent chat` makes the
  stub run the command, then answer "out of usage" to every request over Chat
  Completions (`local:stub`). `anthropic:stub` speaks another protocol, so it
  is the model to switch to.

## Gotchas

- The notice leaves as soon as Retry is pressed, so wait for the refused
  request in `modelRequests()` before checking that it came back.
