/**
 * Tests for ``components/AgentChatView/useAgentCommands.ts`` — the
 * command-palette command list factory.
 *
 * The hook returns *pure data* (a Command[] array) derived from
 * inputs, so we exercise it through a tiny test harness that calls
 * the hook and exposes the result to assertions.
 *
 * Platform note: these tests run under happy-dom, whose ``navigator``
 * resolves to an unrecognised platform (see ``use-platform.ts``), so
 * ``formatShortcut`` takes the non-macOS branch and every shortcut
 * label below is a literal ``Ctrl+X`` (or ``Ctrl+Shift+X``) string.
 *
 * Invariants we verify:
 *
 *   - Shortcut strings match the platform's primary-modifier label.
 *   - Commands call their shell handler directly rather than
 *     synthesizing a keydown.
 *   - The list is *built each render* — re-running the hook with new
 *     inputs returns the new commands (no stale closures).
 */
import { describe, it, expect, afterEach, mock } from "bun:test"
import { act, renderHook, cleanup } from "@testing-library/react"
import { useAgentCommands } from "@/components/AgentChatView/useAgentCommands"
import { useSettingsStore } from "@/stores/useSettingsStore"
import { useUIStore } from "@/stores/useUIStore"
import { useDisplayPrefsStore } from "@/stores/useDisplayPrefsStore"
import { useGettingStartedStore } from "@/stores/useGettingStartedStore"
import { THEME_STORAGE_KEY } from "@/lib/theme"
import type { Command } from "@/components/CommandPalette"

afterEach(cleanup)

/** Build a fully-populated args object with sensible defaults. */
function makeArgs(overrides: Partial<Parameters<typeof useAgentCommands>[0]> = {}) {
  const noop = () => {}
  return {
    toggleRunPicker: noop,
    toggleScheduler: noop,
    handleWorkspaceFiles: noop,
    handleSidebarToggle: noop,
    handleOpenTerminal: noop,
    handleNewSession: noop,
    ...overrides,
  }
}

/** Find a command by ``id`` or throw. */
function byId(cmds: Command[], id: string): Command {
  const cmd = cmds.find((c) => c.id === id)
  if (!cmd) throw new Error(`Command not found: ${id}. Available: ${cmds.map((c) => c.id).join(", ")}`)
  return cmd
}

// ════════════════════════════════════════════════════════════════════════════
//  Shortcut strings — platform-formatted labels
// ════════════════════════════════════════════════════════════════════════════
describe("useAgentCommands — shortcut labels", () => {
  it("documented shortcuts are present with their platform-formatted labels", () => {
    const { result } = renderHook(() => useAgentCommands(makeArgs()))
    expect(byId(result.current, "new-chat").shortcut).toBe("Ctrl+N")
    expect(byId(result.current, "agent-info").shortcut).toBe("Ctrl+.")
    expect(result.current.find((c) => c.id === "todos")).toBeUndefined()
    expect(byId(result.current, "workspace-files").shortcut).toBe("Ctrl+D")
    expect(byId(result.current, "scheduled-tasks").shortcut).toBeUndefined()
    expect(byId(result.current, "collapse-sidebar").shortcut).toBe("Ctrl+B")
    expect(byId(result.current, "go-settings").shortcut).toBe("Ctrl+,")
    expect(byId(result.current, "new-chat").label).toBe("New session")
    expect(result.current.find((c) => c.id === "go-home")).toBeUndefined()
  })

  it("describes what each view command opens", () => {
    const { result } = renderHook(() => useAgentCommands(makeArgs({ handleOpenPreview: () => {} })))
    expect(byId(result.current, "agent-info").label).toBe("Model and thinking…")
    expect(byId(result.current, "agent-info").description).toBe("Model, thinking level and account for the next message")
    expect(byId(result.current, "scheduled-tasks").description).toBe("Create, pause and run automations")
    expect(byId(result.current, "open-preview").description).toBe("Show a website, local dev server or HTML file in the canvas")
    expect(byId(result.current, "go-settings").description).toBe("Models, appearance, tools and more")
  })

  it("lists Getting started: it offers the tips card, then starts a new session to show it", () => {
    const handleNewSession = mock(() => {})
    useGettingStartedStore.setState({ offered: false })
    const { result } = renderHook(() => useAgentCommands(makeArgs({ handleNewSession })))
    const cmd = byId(result.current, "getting-started")
    expect(cmd.label).toBe("Getting started")
    expect(cmd.keywords).toContain("tips")
    cmd.action()
    expect(useGettingStartedStore.getState().offered).toBe(true)
    expect(handleNewSession).toHaveBeenCalledTimes(1)
    useGettingStartedStore.setState({ offered: false })
  })

  it("lists Maximize the canvas only when a dock handler is provided", () => {
    const noDock = renderHook(() => useAgentCommands(makeArgs()))
    expect(noDock.result.current.find((c) => c.id === "maximize-dock")).toBeUndefined()

    const toggle = mock(() => {})
    const withDock = renderHook(() => useAgentCommands(makeArgs({ handleToggleDockMaximized: toggle })))
    const cmd = byId(withDock.result.current, "maximize-dock")
    expect(cmd.label).toBe("Maximize the canvas")
    expect(cmd.shortcut).toBe("Ctrl+Shift+D")
    cmd.action()
    expect(toggle).toHaveBeenCalledTimes(1)
  })

  it("lists Open plan only while the session has a plan", () => {
    const noPlan = renderHook(() => useAgentCommands(makeArgs()))
    expect(noPlan.result.current.find((c) => c.id === "open-plan")).toBeUndefined()

    const handleOpenPlan = mock(() => {})
    const withPlan = renderHook(() => useAgentCommands(makeArgs({ handleOpenPlan, hasPlan: true })))
    const cmd = byId(withPlan.result.current, "open-plan")
    expect(cmd.label).toBe("Open plan")
    expect(cmd.description).toBe("View or edit this session's plan")
    cmd.action()
    expect(handleOpenPlan).toHaveBeenCalledTimes(1)
  })

  it("lists no Open plan before the session has one: an entry that only explains is absent", () => {
    const { result } = renderHook(() => useAgentCommands(makeArgs({ handleOpenPlan: () => {}, hasPlan: false })))
    expect(result.current.find((c) => c.id === "open-plan")).toBeUndefined()
  })

  it("lists Open plan while a plan waits for review, even before it is saved", () => {
    const { result } = renderHook(() => useAgentCommands(makeArgs({ handleOpenPlan: () => {}, hasPlan: false, planAwaitingReview: true })))
    expect(byId(result.current, "open-plan").description).toMatch(/^Needs you/)
  })

  it("says when the plan is waiting for review", () => {
    const { result } = renderHook(() => useAgentCommands(makeArgs({ handleOpenPlan: () => {}, hasPlan: true, planAwaitingReview: true })))
    expect(byId(result.current, "open-plan").description).toMatch(/^Needs you/)
  })

  it("names Ctrl+D Show or hide the canvas and lists Open Changes and Open History only for project workspaces", () => {
    const noGit = renderHook(() => useAgentCommands(makeArgs()))
    expect(byId(noGit.result.current, "workspace-files").label).toBe("Show or hide the canvas")
    expect(byId(noGit.result.current, "workspace-files").description).toBe("The canvas and its open tabs")
    expect(noGit.result.current.find((c) => c.id === "open-git")).toBeUndefined()
    expect(noGit.result.current.find((c) => c.id === "open-history")).toBeUndefined()

    const handleOpenGit = mock(() => {})
    const handleOpenHistory = mock(() => {})
    const withGit = renderHook(() => useAgentCommands(makeArgs({ handleOpenGit, handleOpenHistory })))
    const cmd = byId(withGit.result.current, "open-git")
    expect(cmd.label).toBe("Open Changes")
    expect(cmd.shortcut).toBe("Ctrl+Shift+G")
    cmd.action()
    expect(handleOpenGit).toHaveBeenCalledTimes(1)
    byId(withGit.result.current, "open-history").action()
    expect(handleOpenHistory).toHaveBeenCalledTimes(1)
  })

  // Step 6.4: there is no Goal tab; the goal's check shows in the Result tab.
  it("lists one Result entry that opens the Result tab, and none without a workspace", () => {
    const onShow = mock(() => {})
    const resultEntries = (goal?: { onShow: () => void; active: boolean }) =>
      renderHook(() => useAgentCommands(makeArgs({ goal }))).result.current.filter((c) => c.id.startsWith("result-") || c.id.startsWith("goal-"))

    expect(resultEntries(undefined)).toEqual([])

    const [entry, ...rest] = resultEntries({ onShow, active: true })
    expect(rest).toEqual([])
    expect([entry.id, entry.label]).toEqual(["result-open", "Result"])
    expect(entry.description).toBe("The goal's check, its evidence and what changed")
    entry.action()
    expect(onShow).toHaveBeenCalledTimes(1)
  })

  it("lists no Result entry while the session has no goal", () => {
    const { result } = renderHook(() => useAgentCommands(makeArgs({ goal: { onShow: mock(() => {}), active: false } })))
    expect(result.current.find((c) => c.id === "result-open")).toBeUndefined()
  })
})

// ════════════════════════════════════════════════════════════════════════════
//  Direct handlers — no synthetic key events
// ════════════════════════════════════════════════════════════════════════════
describe("useAgentCommands — direct handlers", () => {
  it("scheduled-tasks runs the shell's scheduler toggle without a key event", () => {
    const toggleScheduler = mock(() => {})
    const { result } = renderHook(() => useAgentCommands(makeArgs({ toggleScheduler })))
    const captured: KeyboardEvent[] = []
    const handler = (e: Event) => captured.push(e as KeyboardEvent)
    document.addEventListener("keydown", handler)
    try {
      byId(result.current, "scheduled-tasks").action()
    } finally {
      document.removeEventListener("keydown", handler)
    }
    expect(toggleScheduler).toHaveBeenCalledTimes(1)
    expect(captured).toHaveLength(0)
  })

  it("collapse-sidebar does not dispatch a synthetic event", () => {
    const { result } = renderHook(() => useAgentCommands(makeArgs()))
    const captured: KeyboardEvent[] = []
    const handler = (e: Event) => captured.push(e as KeyboardEvent)
    document.addEventListener("keydown", handler)
    try {
      byId(result.current, "collapse-sidebar").action()
    } finally {
      document.removeEventListener("keydown", handler)
    }
    expect(captured).toHaveLength(0)
  })
})

// ════════════════════════════════════════════════════════════════════════════
//  Reload Window — desktop only (⌘R has no accelerator there)
// ════════════════════════════════════════════════════════════════════════════
describe("useAgentCommands — reload-window", () => {
  const tauriWindow = window as unknown as { __TAURI_INTERNALS__?: unknown }
  afterEach(() => { delete tauriWindow.__TAURI_INTERNALS__ })

  it("is absent in the browser, which has its own reload", () => {
    const { result } = renderHook(() => useAgentCommands(makeArgs()))
    expect(result.current.find((c) => c.id === "reload-window")).toBeUndefined()
  })

  it("is listed inside the desktop app", () => {
    tauriWindow.__TAURI_INTERNALS__ = {}
    const { result } = renderHook(() => useAgentCommands(makeArgs()))
    const cmd = byId(result.current, "reload-window")
    expect(cmd.label).toBe("Reload window")
    expect(cmd.shortcut).toBeUndefined()
  })
})

// ════════════════════════════════════════════════════════════════════════════
//  Open Terminal command
// ════════════════════════════════════════════════════════════════════════════
describe("useAgentCommands — open-terminal", () => {
  it("is the one terminal entry, with no key of its own", () => {
    const handleOpenTerminal = mock(() => {})
    const { result } = renderHook(() =>
      useAgentCommands(makeArgs({ handleOpenTerminal })),
    )
    const cmd = byId(result.current, "open-terminal")
    expect(cmd.shortcut).toBeUndefined()
    expect(result.current.filter((c) => /terminal/i.test(c.label))).toEqual([cmd])
    cmd.action()
    expect(handleOpenTerminal).toHaveBeenCalledTimes(1)
  })

})

// ════════════════════════════════════════════════════════════════════════════
//  Navigation commands
// ════════════════════════════════════════════════════════════════════════════
describe("useAgentCommands — navigation", () => {
  it("opens a workspace from the palette, with ⌘O / Ctrl+O shown", () => {
    const seen: string[] = []
    const listener = (event: Event) => { seen.push(event.type) }
    window.addEventListener("oa:open-workspace", listener)
    try {
      const { result } = renderHook(() => useAgentCommands(makeArgs()))
      const cmd = byId(result.current, "open-workspace")
      expect(cmd.label).toBe("Open workspace…")
      expect(cmd.shortcut).toBe("Ctrl+O")
      cmd.action()
      expect(seen).toEqual(["oa:open-workspace"])
    } finally {
      window.removeEventListener("oa:open-workspace", listener)
    }
  })

  it("offers the next session that needs you, with its in-app shortcut", () => {
    const { result } = renderHook(() => useAgentCommands(makeArgs()))
    const cmd = byId(result.current, "next-needs-you")
    expect(cmd.label).toBe("Next session that needs you")
    // It runs the same openNextNeedsYou as ⌘J and the global shortcut (covered
    // in useNextNeedsYouShortcut.test.tsx); this hook test has no router to navigate.
    expect(cmd.shortcut).toMatch(/J$/)
  })

  it("go-settings opens the Settings modal at Models, where the default model is", () => {
    const openSettings = mock(() => {})
    useSettingsStore.setState({ openSettings })

    const { result } = renderHook(() => useAgentCommands(makeArgs()))
    byId(result.current, "go-settings").action()
    expect(openSettings).toHaveBeenCalledWith("models")
  })

  it("opens each Remote control page, Local servers and Account devices, and starts no sign-in", () => {
    const openSettings = mock(() => {})
    useSettingsStore.setState({ openSettings })
    const { result } = renderHook(() => useAgentCommands(makeArgs()))
    expect(result.current.some((c) => c.id === "connect-phone")).toBe(false)
    const local = byId(result.current, "go-local-servers")
    expect(local.label).toBe("Open Local servers")
    expect(local.group).toBe("Navigation")
    expect(local.keywords).toContain("switch computer")
    local.action()
    expect(openSettings).toHaveBeenLastCalledWith("local_servers")
    const account = byId(result.current, "go-account-devices")
    expect(account.label).toBe("Open Account devices")
    expect(account.keywords).toContain("connect your phone")
    expect(account.keywords).toContain("qr")
    account.action()
    expect(openSettings).toHaveBeenLastCalledWith("account_devices")
  })

  it("go-telemetry asks for Usage (a canvas tab, or the overlay without a workspace)", () => {
    const { result } = renderHook(() => useAgentCommands(makeArgs()))
    expect(byId(result.current, "go-telemetry").label).toBe("Open Usage")
    expect(byId(result.current, "go-telemetry").description).toBe("Spend, turns and traces by workspace and model")
    byId(result.current, "go-telemetry").action()
    expect(useUIStore.getState().overlayRequest.kind === 'usage').toBe(true)
    useUIStore.getState().takeOverlayRequest()
  })

  it("offers theme and text size on one Appearance… page, found by the old names", () => {
    const { result } = renderHook(() => useAgentCommands(makeArgs()))
    // One command, not two: Theme… and Text Size… are its two groups.
    expect(result.current.find((c) => c.id === "theme" || c.id === "text-size")).toBeUndefined()
    expect(result.current.filter((c) => c.id.startsWith("theme-") || c.id.startsWith("text-size-"))).toEqual([])

    const appearance = () => byId(result.current, "appearance")
    expect(appearance().label).toBe("Appearance…")
    expect(appearance().description).toBe("Theme and text size. Now: System, Default")
    for (const word of ["theme", "dark", "text size", "font"]) expect(appearance().keywords).toContain(word)
    expect(appearance().page?.commands.map((c) => `${c.group}: ${c.label}`)).toEqual([
      "Theme: System", "Theme: Light", "Theme: Dark",
      "Text size: Compact", "Text size: Default", "Text size: Large",
    ])
  })

  it("applies the theme chosen on the Appearance page", () => {
    const { result } = renderHook(() => useAgentCommands(makeArgs()))
    const appearance = () => byId(result.current, "appearance")
    expect(byId(appearance().page!.commands, "theme-system").description).toMatch(/· Current$/)

    act(() => byId(appearance().page!.commands, "theme-dark").action())
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark")
    expect(document.documentElement.classList.contains("dark")).toBe(true)
    expect(appearance().description).toBe("Theme and text size. Now: Dark, Default")
    expect(byId(appearance().page!.commands, "theme-dark").description).toMatch(/· Current$/)
    localStorage.removeItem(THEME_STORAGE_KEY)
  })

  it("toggles Simple view, saying which detail it is in, and is still found by its old names", () => {
    const { result } = renderHook(() => useAgentCommands(makeArgs()))
    const toggle = () => byId(result.current, "toggle-reader-mode")
    expect(toggle().label).toBe("Toggle simple view")
    expect(toggle().description).toBe("Detail is Full · show answers and fold the work")
    expect(toggle().keywords).toMatch(/reader/)
    expect(toggle().keywords).toMatch(/detailed/)

    act(() => toggle().action())
    expect(useDisplayPrefsStore.getState().transcriptStyle).toBe("reader")
    expect(toggle().description).toBe("Detail is Simple · show every step and number again")

    act(() => toggle().action())
    expect(useDisplayPrefsStore.getState().transcriptStyle).toBe("detailed")
  })
})

// ════════════════════════════════════════════════════════════════════════════
//  Layout — find, text size, reset
// ════════════════════════════════════════════════════════════════════════════
describe("useAgentCommands — layout", () => {
  it("switches the chat between standard and full width, saying which it is in", () => {
    const { result } = renderHook(() => useAgentCommands(makeArgs()))
    const width = () => byId(result.current, "chat-width")
    expect(width().label).toBe("Full-width chat")
    expect(width().description).toBe("Let the session fill its panel")

    act(() => width().action())
    expect(useDisplayPrefsStore.getState().chatWidth).toBe("full")
    expect(width().label).toBe("Standard-width chat")

    act(() => width().action())
    expect(useDisplayPrefsStore.getState().chatWidth).toBe("standard")
  })

  it("lists the layout commands only when the shell can run them", () => {
    const none = renderHook(() => useAgentCommands(makeArgs()))
    for (const id of ["find-in-session"]) {
      expect(none.result.current.find((c) => c.id === id)).toBeUndefined()
    }
    // Focus Mode is gone from the palette.
    expect(none.result.current.find((c) => c.id === "focus-mode")).toBeUndefined()
  })

  it("runs each layout handler, with its shortcut; the canvas has no split commands", () => {
    const find = mock(() => {})
    const { result } = renderHook(() => useAgentCommands(makeArgs({
      handleFindInSession: find,
    })))
    expect(result.current.filter((c) => /split/i.test(c.id) || /split/i.test(c.label))).toEqual([])
    expect(byId(result.current, "find-in-session").shortcut).toBe("Ctrl+F")
    byId(result.current, "find-in-session").action()
    expect(find.mock.calls.length).toBe(1)
  })

  it("sets the text size from the Appearance page, marking the current one", () => {
    useDisplayPrefsStore.getState().setTextSize("default")
    const { result } = renderHook(() => useAgentCommands(makeArgs()))
    const page = () => byId(result.current, "appearance").page!
    expect(byId(page().commands, "text-size-default").description).toBe("Current")

    act(() => byId(page().commands, "text-size-large").action())
    expect(useDisplayPrefsStore.getState().textSize).toBe("large")
    expect(byId(result.current, "appearance").description).toMatch(/Large$/)
    act(() => useDisplayPrefsStore.getState().setTextSize("default"))
  })
})
