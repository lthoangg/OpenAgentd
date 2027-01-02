import { afterEach, describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"

// Pele measures text with canvas, which the test DOM lacks.
mock.module("pele/lazy", () => ({
  mountAsync: async (element: HTMLElement, _source: string, options: { sanitize: (svg: string) => Node }) => {
    element.replaceChildren(options.sanitize('<svg xmlns="http://www.w3.org/2000/svg" class="pele"></svg>'))
    return { result: { svg: "" }, error: undefined, destroy() {} }
  },
}))

import { BASE_SLASH_COMMANDS, parseBuiltInSlashCommand } from "@/components/AgentChatView/helpers"
import { FileRefContext, type FileRefOpener } from "@/components/FileRefLink"
import { restoreDockStrip } from "@/components/WorkspacePanel/dock-strip"
import { RESULT_TAB } from "@/components/WorkspacePanel/dock-tabs"
import { sectionDef } from "@/components/settings/sections"
import { parseDeepLinkUrl } from "@/hooks/useDeepLinkRouter"
import { isShellLanguage, registerTerminalRunner } from "@/lib/terminal-run"
import { MarkdownBlock } from "@/utils/markdown"

// The backend appends `app_guide` to every lead agent's prompt: it tells the
// agent what this app does with a reply. Each test renders what one of its
// lines promises, so the guide and the app cannot drift apart. When one
// fails, change the app back or change the guide (builtin_prompts.json) in
// the same commit.
const guide = (
  JSON.parse(
    readFileSync(fileURLToPath(new URL("../../../../appv3/crates/agent/data/builtin_prompts.json", import.meta.url)), "utf8"),
  ) as { app_guide: string }
).app_guide

/** The guide's bullet that starts with ``**title.**``. */
function rule(title: string): string {
  const line = guide.split("\n").find((l) => l.startsWith(`- **${title}.**`))
  if (!line) throw new Error(`the app guide has no "${title}" rule`)
  return line
}

let withdrawRunner: (() => void) | null = null

function renderReply(content: string, opener: Partial<FileRefOpener> = {}) {
  const value: FileRefOpener = { canOpen: () => true, open: () => {}, ...opener }
  return render(
    <FileRefContext.Provider value={value}>
      <MarkdownBlock content={content} sessionId="s1" />
    </FileRefContext.Provider>,
  )
}

afterEach(() => {
  cleanup()
  withdrawRunner?.()
  withdrawRunner = null
})

describe("app guide contract (appv3/crates/agent/data/builtin_prompts.json app_guide)", () => {
  it("has a rule for each thing checked here, and no others", () => {
    const titles = guide.split("\n").flatMap((l) => l.match(/^- \*\*(.+?)\.\*\*/)?.[1] ?? [])
    expect(titles).toEqual(["Commands the human must run", "Documents", "Local pages", "Goals", "Images, video and audio", "Diagrams and math", "Code", "Interactive replies", "Dashboard", "Shortcuts and themes", "Plugins", "Voice", "About the human"])
  })

  it('renders every interactive example in the guide', async () => {
    expect(rule('Interactive replies')).toContain('oad-ui')
    const examples = guide.match(/^```oad-ui\n[^]*?\n```$/gm) ?? []
    expect(examples).toHaveLength(2)
    for (const [index, heading] of ['References', 'Editors'].entries()) {
      render(<MarkdownBlock content={examples[index]} richReply />)
      expect(await screen.findByRole('heading', { name: heading })).toBeTruthy()
      cleanup()
    }
  })

  it('names every key the interactive parser takes, and its limits', () => {
    const start = guide.indexOf('- **Interactive replies.**')
    const contract = guide.slice(start, guide.indexOf('```oad-ui\n', start))
    const parser = readFileSync(fileURLToPath(new URL('../../components/RichReply/parse.ts', import.meta.url)), 'utf8')
    const keys = [...parser.matchAll(/onlyKeys\(\w+, \[([^\]]+)\]/g)].flatMap((match) => match[1].match(/\w+/g) ?? [])
    expect(new Set(keys).size).toBeGreaterThan(10)
    for (const key of new Set(keys)) expect(contract).toMatch(new RegExp(`\\b${key}\\b`))
    for (const limit of ['1-12', '1-6', '0-4', '2-12', '1-60', '80', '320']) expect(contract).toContain(limit)
  })

  it("names the microphone's place as the app has it", () => {
    const source = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8")
    expect(rule("Voice")).toContain("the microphone beside Send")
    expect(source("components/InputComposer/index.tsx")).toMatch(/<VoiceButton[^>]*\/>\s*<SendButton/)
  })

  it("names the Plugins page, its buttons and the install link as the app has them", () => {
    const source = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8")
    const plugins = rule("Plugins")
    expect(plugins).toContain(`Settings → ${sectionDef("plugins")?.label} → Marketplace`)
    for (const label of ["Install plugin", "Remove plugin"]) expect(plugins).toContain(label)
    expect(source("components/settings/PluginMarketplace.tsx")).toContain("'Install plugin'")
    expect(source("components/settings/pages/settings.plugins.tsx")).toContain(">Remove plugin<")
    expect(plugins).toContain("`openagentd://plugin/<id>`")
    expect(parseDeepLinkUrl("openagentd://plugin/release-notes")).toEqual({ kind: "install_plugin", id: "release-notes" })
  })

  it("names the Dashboard as the app offers it: a /dashboard route, the sidebar row and Open Dashboard in ⌘K", () => {
    const source = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8")
    expect(rule("Dashboard")).toContain("Open Dashboard")
    expect(source("components/AgentChatView/useAgentCommands.ts")).toContain("label: 'Open Dashboard'")
    expect(source("router.ts")).toContain("path: '/dashboard'")
    expect(source("components/Sidebar.tsx")).toContain("<DashboardRow")
  })

  it("names the Settings pages for shortcuts and themes as the app labels them", () => {
    expect(rule("Shortcuts and themes")).toContain(`Settings → ${sectionDef("keyboard")?.label}`)
    expect(rule("Shortcuts and themes")).toContain(`Settings → ${sectionDef("appearance")?.label}`)
  })

  it("names /onboard, which the app's slash menu lists and opens as a form", () => {
    expect(rule("About the human")).toContain("`/onboard` opens a short form")
    expect(BASE_SLASH_COMMANDS.map((command) => command.id)).toContain("onboard")
    expect(parseBuiltInSlashCommand("/onboard")).toBe("onboard")
  })

  it("names the canvas tab a goal's check opens, and a saved Goal tab comes back as it", () => {
    // That the tab opens by itself when a check ends is AgentChatView.session-work.test.
    expect(rule("Goals")).toContain(`${RESULT_TAB.title} tab opens by itself`)
    const restored = restoreDockStrip({ v: 3, tabs: [{ id: "goal", type: "goal", title: "Goal" }], active: "goal" })
    expect(restored?.tabs.map((tab) => tab.title)).toEqual([RESULT_TAB.title])
  })

  it("runs a block in every fence language the guide names for commands", () => {
    const commands = rule("Commands the human must run")
    expect(commands).toContain("Run in terminal button")
    // `shell` there is the agent's tool; it is a runnable language too.
    const languages = [...commands.matchAll(/`([a-z]+)`/g)].map((m) => m[1])
    expect(languages).toEqual(expect.arrayContaining(["bash", "sh", "zsh", "fish"]))
    const ran: string[] = []
    withdrawRunner = registerTerminalRunner((command) => ran.push(command))
    for (const language of languages) {
      expect(isShellLanguage(language)).toBe(true)
      renderReply(["```" + language, "gh auth login", "```"].join("\n"))
      fireEvent.click(screen.getByRole("button", { name: "Run in terminal" }))
      cleanup()
    }
    expect(ran).toEqual(languages.map(() => "gh auth login"))
  })

  it("opens the guide's own document link in the viewer", () => {
    const sample = rule("Documents").match(/\[[^\]]+\]\(([^)]+\.md)\)/)
    expect(sample).toBeTruthy()
    const opened: string[] = []
    renderReply(`See ${sample![0]}.`, { open: (ref) => opened.push(ref.path) })
    fireEvent.click(screen.getByRole("link"))
    expect(opened).toEqual([sample![1]])
  })

  it("opens a localhost link in Preview", () => {
    const pages = rule("Local pages")
    expect(pages).toContain("`localhost`")
    expect(pages).toContain("Preview tab")
    expect(pages).toContain("bare or linked")
    const previewed: unknown[] = []
    renderReply("Open [the app](http://localhost:5173/pricing) or http://localhost:5173/pricing.", { openPreview: (target) => previewed.push(target) })
    for (const link of screen.getAllByRole("link")) fireEvent.click(link)
    expect(previewed).toEqual([1, 2].map(() => ({ kind: "url", url: "http://localhost:5173/pricing" })))
  })

  it("shows a workspace image, video and audio file inline", () => {
    expect(rule("Images, video and audio")).toContain("`![alt](path)`")
    renderReply("![chart](out/chart.png)\n\n![clip](out/clip.mp4)\n\n![voice](out/voice.m4a)")
    expect(document.querySelector("img")?.getAttribute("src")).toContain("/agent/s1/media/out/chart.png")
    expect(document.querySelector("video")?.getAttribute("src")).toContain("/agent/s1/media/out/clip.mp4")
    expect(document.querySelector("audio")?.getAttribute("src")).toContain("/agent/s1/media/out/voice.m4a")
  })

  it("draws a mermaid fence and renders both math forms", async () => {
    const visuals = rule("Diagrams and math")
    expect(visuals).toContain("`mermaid`")
    expect(visuals).toContain("`$…$`")
    expect(visuals).toContain("`$$…$$`")
    renderReply(["```mermaid", "flowchart LR", "  A --> B", "```", "", "Inline $x^2$ here.", "", "$$", "y = x^2", "$$"].join("\n"))
    await waitFor(() => expect(document.querySelector(".oa-diagram svg.pele")).toBeTruthy())
    expect(document.querySelector(".oa-math-inline")).toBeTruthy()
    expect(document.querySelector(".oa-math-block")).toBeTruthy()
  })

  it("gives a fenced block a Copy button and shows raw HTML as text", () => {
    const code = rule("Code")
    expect(code).toContain("Copy button")
    expect(code).toContain("Raw HTML in a reply is shown as text")
    renderReply(["```ts", "const x = 1", "```", "", "Use <b>bold</b> sparingly."].join("\n"))
    expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy()
    expect(document.querySelector("code .th-token")).toBeTruthy()
    expect(document.querySelector("b")).toBeNull()
    expect(document.body.textContent).toContain("<b>bold</b>")
  })
})
