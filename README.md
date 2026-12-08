<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="documents/assets/brand/openagentd-banner-dark.webp">
    <img src="documents/assets/brand/openagentd-banner-light.webp" alt="OpenAgentd: the coding agent that shows its work" width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/lthoangg/openagentd/releases/latest"><img src="https://img.shields.io/github/v/release/lthoangg/openagentd?label=release&color=5AA8E2" alt="Latest release"></a>
  <a href="https://github.com/lthoangg/openagentd/releases"><img src="https://img.shields.io/github/downloads/lthoangg/openagentd/total?color=3F3429" alt="Downloads"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-3F3429" alt="Apache 2.0"></a>
  <a href="https://discord.gg/cz6GQHQUMg"><img src="https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white" alt="Discord"></a>
</p>

<p align="center">
  <a href="https://openagentd.dev">Website</a> ·
  <a href="#install">Install</a> ·
  <a href="#a-quick-tour">Tour</a> ·
  <a href="https://openagentd.dev/features/">Features</a> ·
  <a href="https://discord.gg/cz6GQHQUMg">Discord</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

**OpenAgentd is an open-source coding agent that runs on your own computer and shows its work.** Give it a folder and a task. It plans, reads, edits and runs your tests while you watch every tool call, every diff and what each turn cost. Use the models and subscriptions you already pay for, and follow along from your phone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="documents/assets/readme/hero-dark.webp">
  <img src="documents/assets/readme/hero-light.webp" alt="OpenAgentd workspace: the agent's tool calls and test runs on the left, its uncommitted Git diff on the right">
</picture>

<sub>A real session, unedited: the agent added rate limiting to a small Bun service, ran the suite, and left the changes uncommitted for review.</sub>

## Install

**macOS and Linux**

```bash
curl -fsSL https://openagentd.dev/install.sh | sh
```

**Windows** (PowerShell)

```powershell
irm https://openagentd.dev/install.ps1 | iex
```

**Homebrew** (macOS, Apple Silicon)

```bash
brew install --cask lthoangg/tap/openagentd
```

Open **OpenAgentd**, connect a model on the first screen (an API key, a ChatGPT, Copilot or Grok sign-in, or a local server it finds), then open a folder and say what you want. The app runs its own backend; there is nothing else to start. The [setup guide](https://openagentd.dev/download/desktop/) has the details, and every build is on the [releases page](https://github.com/lthoangg/openagentd/releases/latest). Windows builds are not code-signed yet, so Windows may ask you to confirm the first launch.

**iPhone, iPad and Android.** The apps connect to OpenAgentd on your computer, so the work still happens there. Get the iOS app on the [App Store](https://apps.apple.com/app/openagentd/id6831600179) and the Android APK from the [latest release](https://github.com/lthoangg/openagentd/releases/latest); see the [iOS](https://openagentd.dev/download/ios/) and [Android](https://openagentd.dev/download/android/) guides.

**Command line only.** Install just the backend to script the agent, run it in CI, or serve the apps from a machine without a desktop:

```bash
curl -fsSL https://openagentd.dev/install.sh | sh -s -- --cli
agentd run "Summarize this project"
git diff | agentd run "Review this change" --output result
agentd server start                       # serve the desktop and phone apps
```

`agentd --help` lists every command. On Windows, use `& ([scriptblock]::Create((irm https://openagentd.dev/install.ps1))) -Cli`.

## Why OpenAgentd

- **Nothing happens off-screen.** Tool calls, reasoning, shell output, edits, tokens and cost stream into one transcript you can read back later.
- **You decide when code changes.** In Plan mode the agent explores without editing and writes a plan you can comment on and approve. While it works you can steer it, queue a message, or stop it.
- **Made for real repositories.** Git changes and history, worktrees, a real terminal, a live preview of your web app, and language-server diagnostics after each edit.
- **Your models, your keys.** 19 built-in providers, including Anthropic, OpenAI, Gemini, OpenRouter, Bedrock and DeepSeek; your ChatGPT, Copilot or Grok subscription; and local models through Ollama, LM Studio or any OpenAI-compatible server.
- **Extend it.** Connect MCP servers, add skills and plugins, and schedule prompts to run on their own.
- **Local-first.** One native Rust backend. Sessions, settings and telemetry stay on your machine, and other devices connect only when you allow it.

## A quick tour

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="documents/assets/readme/plan-dark.webp">
        <img src="documents/assets/readme/plan-light.webp" alt="Plan review with comments on the plan and Approve">
      </picture>
      <h3>Plan first, then build</h3>
      In Plan mode the agent explores without editing and writes a plan. Comment on any passage, then <b>Approve</b>, or approve with <b>Keep going</b> and it works until the plan is done. <kbd>Tab</kbd> in the composer switches modes.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="documents/assets/readme/subagents-dark.webp">
        <img src="documents/assets/readme/subagents-light.webp" alt="An agent summarising the report of the agent it started">
      </picture>
      <h3>Hand work to other agents</h3>
      The agent hands focused jobs to copies of itself, in this folder, on a worktree of their own, or in another repository. Each one is a session of its own, and its report comes back into the conversation.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="documents/assets/readme/btw-dark.webp">
        <img src="documents/assets/readme/btw-light.webp" alt="A side question answered beside the running session">
      </picture>
      <h3>Ask on the side</h3>
      Type <code>/btw</code> to ask about the work without interrupting it. The answer never enters the agent's context.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="documents/assets/readme/phone-dark.webp">
        <img src="documents/assets/readme/phone-light.webp" alt="The same session on a phone">
      </picture>
      <h3>Take it with you</h3>
      Pair a phone by scanning a QR code. It shows the same sessions, notifies you when the agent needs you, and lets you reply, approve or stop.
    </td>
  </tr>
</table>

Every feature has its own page on [openagentd.dev](https://openagentd.dev/features/), and the [release notes](https://github.com/lthoangg/openagentd/releases) say what changed in each version.

## Build from source

You need Bun, stable Rust and Zig. [CONTRIBUTING.md](CONTRIBUTING.md#quick-start) has the exact versions and the commands; `make dev` starts the backend and the web UI.

## Community

- [Discord](https://discord.gg/cz6GQHQUMg) and the [Facebook group](https://www.facebook.com/groups/1256361676707935) for questions and chat.
- [Issues](https://github.com/lthoangg/openagentd/issues) for bugs, requests and the roadmap.
- [Security policy](SECURITY.md) to report a vulnerability privately.
- [Sponsor the project](https://github.com/sponsors/lthoangg) on GitHub Sponsors.

OpenAgentd is open source under the [Apache 2.0 license](LICENSE).
