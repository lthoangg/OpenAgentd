# Model protocols

The same turn, carried by each wire protocol the backend speaks. A provider
bug shows here as a reply that never arrives or a tool call that never runs.

## Sub-features

- Anthropic Messages (`anthropic:stub`): text, then a `shell` tool call.
- A thinking level on `local:stub` stays on OpenAI Chat Completions and
  reaches the server as `chat_template_kwargs`.
- OpenAI Responses (`local:stub-responses`, which opts in through the
  `model_registry.yaml` that `drive.sh up` writes): text, then a tool call.
- Settings → Models → Self-hosted → Models: the "Use the Responses API for
  local:stub" switch moves `local:stub` to Responses; the next turn's
  request goes to `/responses`. The journey turns it off again at the end.
- OpenAI Chat Completions is the default model and is covered by the
  `message` and `review` journeys.

## How to get to it (user POV)

- The model chip in the composer ("Model local:stub. Change") opens "Model
  and thinking": a popover on desktop, a bottom sheet on a phone. Models are
  grouped by provider.
- A thinking level is offered only for models known to have one. Picking a
  model with levels (the Anthropic stub) opens its levels page.

## Driving it with Playwright

- In the picker, each provider's models are a group named after it: the
  Anthropic model is option "stub" (exact) in group "Anthropic Claude".
  After the cooldown journey, 9Router lists a "stub" too, so a bare
  option "stub" matches two.
- The reply names the protocol: `Stub reply (messages): …`.
- `drive:shell echo x > file` in a prompt makes the stub call `shell`; the
  journey then reads the file from `ctx.demo`.
- `ctx.modelRequests()` shows which protocol carried each request.

## Gotchas

- Picking the Anthropic stub opens its levels page, which stays open over
  Send. The journey closes it with Escape; a user picks a level or taps
  outside it.
- The picker offers no thinking level for the Local models (`stub`, and
  `stub-responses`, which the stub lists only under the self-hosted base URL
  `/local/v1`). The journey therefore seeds both first turns through the API
  with `thinking_level=medium` and continues in the UI. Choosing a level in
  the picker is driven by `run-picker`.
- The model lists come from the stub: `drive.sh up` asks the backend to list
  each provider's models, as connecting a provider in Settings does.
