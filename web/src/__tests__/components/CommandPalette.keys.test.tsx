import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { ComponentProps } from "react"
import { CommandPalette, type Command, type PaletteSession } from "@/components/CommandPalette"
import type { WorkspaceFileInfo } from "@/api/types"
import { PALETTE_RECENTS_KEY } from "@/lib/palette-recents"

afterEach(cleanup)
beforeEach(() => localStorage.removeItem(PALETTE_RECENTS_KEY))

let ran: string[] = []
beforeEach(() => { ran = [] })

const command = (id: string, label: string): Command => ({ id, label, action: () => { ran.push(id) } })
const file = (path: string): WorkspaceFileInfo => ({ path, name: path.split("/").pop()!, size: 0, mtime: 0, mime: "text/plain" })
const session = (id: string, title: string): PaletteSession => ({ id, title, description: "app · 3h", activityAt: null, open: () => { ran.push(id) } })

/** The palette searching "term", with whatever has loaded so far. */
const palette = ({ sessions = [], ...over }: Omit<Partial<ComponentProps<typeof CommandPalette>>, "sessions"> & { sessions?: PaletteSession[] } = {}) => (
  <CommandPalette
    commands={[]}
    sessions={{ items: sessions, loading: false, onSearch: () => {} }}
    workspaceFiles={[file("src/terminal.ts"), file("src/terms.md")]}
    onFileOpen={(opened) => { ran.push(opened.path) }}
    onClose={() => {}}
    initialQuery="term"
    {...over}
  />
)
const input = () => screen.getByLabelText(/^(Search|Find file)/) as HTMLInputElement
const highlighted = () => document.querySelector("[data-highlighted]")?.textContent ?? null

describe("CommandPalette — Enter on a focused button", () => {
  it("clears the query from Clear, and keeps the keyboard in the field", async () => {
    const user = userEvent.setup()
    render(palette({ commands: [command("open-terminal", "Open Terminal")] }))
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Clear" }))
    await user.keyboard("{Enter}")
    expect(ran).toEqual([])
    expect(input().value).toBe("")
    expect(document.activeElement).toBe(input())
  })

  it("widens the search from the Files label", async () => {
    const user = userEvent.setup()
    render(palette({ scope: "files" }))
    await user.tab({ shift: true })
    await user.keyboard("{Enter}")
    expect(ran).toEqual([])
    expect(screen.queryByRole("button", { name: /^Files only/ })).toBeNull()
  })

  it("goes back to the highlighted row once an arrow moves it", async () => {
    const user = userEvent.setup()
    render(palette({ commands: [command("open-terminal", "Open Terminal"), command("term-2", "Terminal settings")] }))
    await user.tab()
    await user.keyboard("{ArrowDown}{Enter}")
    expect(ran).toEqual(["open-terminal"])
  })
})

describe("CommandPalette — results that arrive late", () => {
  it("keeps the highlight on the file the arrows chose", () => {
    const view = render(palette())
    fireEvent.keyDown(input(), { key: "ArrowDown" })
    const chosen = highlighted()
    view.rerender(palette({ sessions: [session("s1", "Terminal output"), session("s2", "Term sheet")] }))
    expect(highlighted()).toBe(chosen)
    fireEvent.keyDown(input(), { key: "Enter" })
    expect(`src/${chosen}`).toContain(ran[0]!)
  })

  it("opens the first match that was shown, when nothing was chosen", () => {
    const view = render(palette())
    const shown = highlighted()
    view.rerender(palette({ sessions: [session("s1", "Terminal output")] }))
    expect(highlighted()).toBe(shown)
    fireEvent.keyDown(input(), { key: "Enter" })
    expect(`src/${shown}`).toContain(ran[0]!)
  })

  it("starts at the top again for a new query", () => {
    render(palette({ sessions: [session("s1", "Terminal output")] }))
    fireEvent.keyDown(input(), { key: "ArrowDown" })
    fireEvent.change(input(), { target: { value: "termi" } })
    expect(highlighted()).toContain("Terminal output")
  })

  it("highlights the first row after an arrow pressed while nothing was listed", () => {
    const view = render(palette({ workspaceFiles: [], filesLoading: true }))
    fireEvent.keyDown(input(), { key: "ArrowDown" })
    view.rerender(palette())
    fireEvent.keyDown(input(), { key: "Enter" })
    expect(ran).toHaveLength(1)
  })
})

describe("CommandPalette — the highlighted row for a screen reader", () => {
  const announced = () => document.getElementById(input().getAttribute("aria-activedescendant") ?? "")

  it("names the row the arrows are on", () => {
    render(palette({ commands: [command("open-terminal", "Open Terminal")], sessions: [session("s1", "Terminal output")] }))
    expect(input().getAttribute("role")).toBe("combobox")
    expect(announced()?.textContent).toContain("Open Terminal")
    fireEvent.keyDown(input(), { key: "ArrowDown" })
    expect(announced()?.textContent).toContain("Terminal output")
    fireEvent.keyDown(input(), { key: "ArrowUp" })
    expect(announced()?.textContent).toContain("Open Terminal")
  })

  it("marks that row, and only it, as selected in the results list", () => {
    render(palette())
    fireEvent.keyDown(input(), { key: "ArrowDown" })
    const list = screen.getByRole("listbox", { name: "Results" })
    expect(input().getAttribute("aria-controls")).toBe(list.id)
    expect(within(list).getAllByRole("option", { selected: true })).toEqual([announced()!])
  })

  it("follows the row when results arrive above it", () => {
    const view = render(palette())
    const row = announced()
    expect(row?.textContent).toContain("terms.md")
    view.rerender(palette({ sessions: [session("s1", "Terminal output")] }))
    expect(announced()).toBe(row)
  })

  it("names the group its rows are in, a name of two words too", () => {
    render(palette({ commands: [{ ...command("terminal-text", "Terminal text"), group: "Text size" }], initialQuery: "" }))
    expect(within(screen.getByRole("group", { name: "Text size" })).getByRole("option", { name: /Terminal text/ })).toBeTruthy()
  })

  it("points at nothing when nothing matches", () => {
    render(palette({ initialQuery: "zzzzqqq" }))
    expect(input().hasAttribute("aria-activedescendant")).toBe(false)
    expect(input().getAttribute("aria-expanded")).toBe("false")
    expect(screen.queryByRole("listbox")).toBeNull()
  })
})
