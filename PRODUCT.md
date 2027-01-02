# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

One React UI (`web/`) runs in the browser, in the desktop Tauri shell
(`desktop/`) and in the iOS and Android Tauri shells (`mobile/`). The
maintainer has set the direction that the apps follow each OS's own design
language rather than one look everywhere. Today every surface still uses the
single OpenAgentd Paper system in `DESIGN.md`, with per-OS behaviour recorded
in `design/desktop.md` and `design/phone.md`; closing that gap is open work.

## Users

An individual developer who runs a coding agent on their own repositories, on
their own machine. At the desk the app sits beside a terminal and an editor;
the developer hands the agent a folder and a task, watches it work, steers it
mid-turn, and reviews its changes before anything is committed.

Away from the desk, the same developer uses the iPhone, iPad or Android app,
which connects to OpenAgentd on their computer over the local network or from
anywhere through OpenAgentd Cloud remote control. On the phone they answer the
agent's questions, approve plans, follow progress, reply and stop runs.

Some people use the same agent for work that is not code: a designer, an
analyst, a writer. The first-run question "How will you use OpenAgentd?"
starts them on the Ask first permission preset, where the agent asks before
running a command; the product is still built for the developer above.

## Product Purpose

OpenAgentd is a local-first desktop app for running a coding agent on your own
machine. It plans, reads, edits and runs tests in a real repository, and shows
every step: each tool call with its arguments and timing, every diff, and what
each turn costs. Success is a developer who trusts the agent with real work
because nothing it does is hidden and nothing lands without their say.

## Positioning

OpenAgentd is open source (Apache 2.0), so no mechanism is exclusive to it;
the position is the combination it commits to, not a moat:

- **Shows its work.** Tool calls, reasoning, shell output, edits,
  tokens and cost stream into one transcript.
- **The developer decides when code changes.** Asked for a plan, the agent
  writes one to comment on and approve; a turn can be steered, queued or
  stopped mid-turn; changes are reviewed before commit.
- **Local-first and owned.** One native Rust backend (`agentd`), sessions,
  settings and telemetry on the user's machine, the user's own models and
  keys. Other devices connect only when the user turns on network access or
  signs in to remote control. The one count that leaves the machine is a
  marketplace plugin install: its name and commit and the kind of device
  (operating system and processor), nothing that identifies the user or
  device, and none with the marketplace turned off.

## Operating Context

- Desktop app on macOS, Windows and Linux that starts its own backend sidecar;
  a CLI server (`agentd server start`, `agentd run`) for terminals, scripts
  and CI; iOS/iPadOS (App Store, TestFlight) and Android apps that connect to
  a running server and bundle no backend.
- Works inside real repositories: Git changes and history in their own canvas
  tabs, worktrees, a real terminal, a live web preview of local pages,
  comments on a page or a document sent to the agent, and language-server
  diagnostics after each edit.
- Three workspace kinds decide what is offered: Chat, a folder without Git,
  and a Git repository.
- Long-running work: sub-agents, goals, scheduled tasks, and phone
  notifications when the agent needs the user.

## Capabilities and Constraints

- What shipped is in the code, the release notes, and openagentd.dev; cite
  them rather than restating features.
- 19 built-in model providers, existing ChatGPT, Copilot or Grok
  subscriptions, and local OpenAI-compatible servers; plugins add others.
- Extensible through MCP servers, skills, plugins, and image and video
  generation. Keys are entered in Settings; the agent's tools run with the
  user's rights and can read them (`SECURITY.md`).
- Detail setting: Simple (default on a new install) or Full.
- Terminology in use: workspace, session, turn, transcript, plan, goal,
  Simple and Full detail, canvas, worktree,
  remote control, OpenAgentd Cloud. A conversation is a session (New
  session, Settings → Sessions); "Chat" names only the workspace kind
  without a folder.
- Security-sensitive boundaries (network guard, secret handling, workspace
  validation) are defined in `AGENTS.md` and must not be loosened by UI work.
- Undecided: whether this record also governs the marketing site,
  openagentd.dev.

## Brand Commitments

- Name: **OpenAgentd** (CLI binary `agentd`). Tagline in the README banner:
  "the coding agent that shows its work".
- Logo, app icon and banners in `documents/assets/brand/`; brand mark rules
  in `design/brand.md`.
- Voice: plain, factual, specific. Copy rules that are enforced live in
  `web/src/__tests__/copy-lint.test.ts` (one spelling per thing: "Couldn't",
  "Retry", "can't be undone", "Can't reach"; no "click"/"tap" where both
  input kinds read the text).

## Evidence on Hand

- Real, unedited product screenshots in light and dark:
  `documents/assets/readme/` (hero, plan review, sub-agents, `/btw`, phone).
- Measured claims on openagentd.dev (`src/content/how.ts`): a 46 MB backend
  binary that starts in about 50 ms, measured on v3.58.0; 19 built-in providers.
- Public channels: GitHub releases and download counts, Discord, a Facebook
  group, GitHub Sponsors.
- No customer testimonials, case studies, press or benchmarks against other
  tools exist in the repository; do not invent them.

## Product Principles

1. Nothing happens off-screen: anything the agent does can be seen, and
   folded away when the user only wants the answer.
2. The developer stays in control of when code changes.
3. Where you are decides what is shown; an option that does not apply here
   is absent, not disabled with an explanation.
4. The user's machine, models, keys and data stay theirs.
5. One product on every device: the phone continues the desk session, it is
   not a lesser copy.

## Accessibility & Inclusion

WCAG AA contrast (4.5:1 text, 3:1 large text and UI boundaries), an 11px
text floor, full keyboard operation with visible focus, touch and pointer
parity, and safe-area insets on every shell, as set in `DESIGN.md`.
