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

**OpenAgentd is an open-source coding agent that runs on your own computer and shows its work.** Give it a folder and a task. It plans, reads, edits and runs your tests while you watch every tool call, every diff and what each turn cost. Use the models you already pay for, with your own keys, a ChatGPT sign-in, or a GitHub Copilot or Grok Build subscription. Follow along from your phone.

```bash
curl -fsSL https://openagentd.dev/install.sh | sh
```

macOS on Apple Silicon and Debian or Ubuntu Linux. Windows (PowerShell): `irm https://openagentd.dev/install.ps1 | iex`. Homebrew: `brew install --cask lthoangg/tap/openagentd`. [Read the script first](install.sh). [Other platforms and the CLI](#install).

Open OpenAgentd, connect a model (an API key, a ChatGPT sign-in, a GitHub Copilot or Grok Build sign-in with a device code, or a local server such as Ollama or LM Studio), open a folder, and ask: `Summarize this project`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="documents/assets/readme/hero-dark.webp">
  <img src="documents/assets/readme/hero-light.webp" alt="OpenAgentd workspace: the agent's tool calls and test runs on the left, its uncommitted Git diff on the right">
</picture>

<sub>A real session, unedited: the agent added rate limiting to a small Bun service, ran the suite, and left the changes uncommitted for review.</sub>

## A quick tour

<table>
  <tr>
    <td colspan="2" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="documents/assets/readme/dashboard-dark.webp">
        <img src="documents/assets/readme/dashboard-light.webp" alt="The Dashboard: each running session and what it does, linked to its repository and branch">
      </picture>
      <h3>See everything that runs</h3>
      The Dashboard, atop the sidebar on a desktop or tablet, shows each running session, what it does and its branch, across every workspace. A session that needs you has its button right there: <b>Approve</b>, <b>Answer</b> or <b>Review plan</b>.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="documents/assets/readme/plan-dark.webp">
        <img src="documents/assets/readme/plan-light.webp" alt="A plan open in the Plan tab beside the chat">
      </picture>
      <h3>Plan, then approve</h3>
      Ask for a plan and the agent writes one, which opens in the Plan tab. Select any passage to comment on it, then approve it. A plan that says when it is done is approved with <b>Approve and keep going</b>, which starts a goal; with Settings, Sessions, Keep going after approval off, plain <b>Approve</b> returns beside it.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="documents/assets/readme/subagents-dark.webp">
        <img src="documents/assets/readme/subagents-light.webp" alt="An agent summarising the report of the agent it started">
      </picture>
      <h3>Hand work to other agents</h3>
      The agent hands focused jobs to copies of itself, in this folder, on a worktree of their own, or in another repository. Each one is a chat of its own, and its report comes back into the conversation.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="documents/assets/readme/telemetry-dark.webp">
        <img src="documents/assets/readme/telemetry-light.webp" alt="The Usage tab: estimated spend per day, turn time, tokens and cache hits, and a table of recent turns">
      </picture>
      <h3>See what it costs</h3>
      The Usage tab breaks down estimated spend, turn time, tokens and cache hits by workspace, session, model and tool, from session records kept on your computer.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="documents/assets/readme/providers-dark.webp">
        <img src="documents/assets/readme/providers-light.webp" alt="Settings, Model providers: the connected providers and their models">
      </picture>
      <h3>Bring your own models</h3>
      Connect the providers you already use; each agent names the model it runs on. Keys stay on this computer.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="documents/assets/readme/btw-dark.webp">
        <img src="documents/assets/readme/btw-light.webp" alt="A side question answered in the Side questions tab beside the chat">
      </picture>
      <h3>Ask on the side</h3>
      Type <code>/btw</code> to ask about the work without interrupting it. The answer never enters the agent's context.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="documents/assets/readme/phone-dark.webp">
        <img src="documents/assets/readme/phone-light.webp" alt="The same chat on a phone">
      </picture>
      <h3>Take it with you</h3>
      Connect the phone app by scanning a QR code. It shows the same chats, notifies you when the agent needs you, and lets you reply, approve or stop.
    </td>
  </tr>
</table>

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

The [setup guide](https://openagentd.dev/download/desktop/) has the details, and every build is on the [releases page](https://github.com/lthoangg/openagentd/releases/latest). Windows builds are not code-signed yet, so Windows may ask you to confirm the first launch.

**iPhone, iPad and Android.** The apps connect to OpenAgentd on your computer, so the work still happens there. Get the iOS app on the [App Store](https://apps.apple.com/app/openagentd/id6831600179) and the Android APK from the [latest release](https://github.com/lthoangg/openagentd/releases/latest); see the [iOS](https://openagentd.dev/download/ios/) and [Android](https://openagentd.dev/download/android/) guides. <!-- copy-check: ignore -->

<details>
<summary><b>Command line only</b>: script the agent, run it in CI, or serve the apps from a machine without a desktop</summary>

Install just the backend:

```bash
curl -fsSL https://openagentd.dev/install.sh | sh -s -- --cli
agentd run "Summarize this project"
git diff | agentd run "Review this change" --output result
agentd server start                       # serve the desktop and phone apps
```

`agentd --help` lists every command. On Windows, use `& ([scriptblock]::Create((irm https://openagentd.dev/install.ps1))) -Cli`.

</details>

The [release notes](https://github.com/lthoangg/openagentd/releases) say what changed in each version.

## Build from source

You need Bun, stable Rust and Zig. [CONTRIBUTING.md](CONTRIBUTING.md#quick-start) has the exact versions and the commands; `make dev` starts the backend and the web UI.

## Community

- [Discord](https://discord.gg/cz6GQHQUMg) and the [Facebook group](https://www.facebook.com/groups/1256361676707935) for questions and chat.
- [Issues](https://github.com/lthoangg/openagentd/issues) for bugs, requests and the roadmap.
- [Security policy](SECURITY.md) to report a vulnerability privately.
- [Sponsor the project](https://github.com/sponsors/lthoangg) on GitHub Sponsors.

OpenAgentd is open source under the [Apache 2.0 license](LICENSE).
