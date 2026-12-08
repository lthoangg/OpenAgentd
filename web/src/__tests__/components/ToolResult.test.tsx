import { describe, it, expect, afterEach } from "bun:test"
import { render, screen, cleanup } from "@testing-library/react"
import { ToolResult } from "@/components/ToolResult"

afterEach(cleanup)

// ---------------------------------------------------------------------------
// web_search renderer
// ---------------------------------------------------------------------------

describe("ToolResult — web_search", () => {
  const searchResult = JSON.stringify([
    { title: "Python Docs", href: "https://docs.python.org/3/", body: "Official Python documentation." },
    { title: "Real Python", href: "https://realpython.com/", body: "Tutorials and articles for Python developers." },
  ])

  it("renders each result title as a link", () => {
    render(<ToolResult toolName="web_search" result={searchResult} />)
    const link = screen.getByText("Python Docs")
    expect(link.tagName.toLowerCase()).toBe("a")
    expect((link as HTMLAnchorElement).href).toContain("docs.python.org")
  })

  it("opens links in a new tab", () => {
    render(<ToolResult toolName="web_search" result={searchResult} />)
    const link = screen.getByText("Python Docs") as HTMLAnchorElement
    expect(link.target).toBe("_blank")
    expect(link.rel).toContain("noopener")
  })

  it("renders stripped hostname pill for each result", () => {
    render(<ToolResult toolName="web_search" result={searchResult} />)
    // www. stripped → docs.python.org
    expect(screen.getByText("docs.python.org")).toBeTruthy()
    expect(screen.getByText("realpython.com")).toBeTruthy()
  })

  it("renders snippet body text (truncated to 200 chars)", () => {
    render(<ToolResult toolName="web_search" result={searchResult} />)
    expect(screen.getByText(/Official Python documentation/)).toBeTruthy()
  })

  it("truncates long body to 200 chars with ellipsis", () => {
    const longBody = "x".repeat(250)
    const result = JSON.stringify([{ title: "Long", href: "https://example.com", body: longBody }])
    render(<ToolResult toolName="web_search" result={result} />)
    const el = screen.getByText(/x+…/)
    expect(el.textContent?.length).toBeLessThanOrEqual(202) // 200 + "…"
  })

  it("uses href field for the link", () => {
    render(<ToolResult toolName="web_search" result={searchResult} />)
    const link = screen.getByText("Real Python") as HTMLAnchorElement
    expect(link.href).toContain("realpython.com")
  })

  it("falls back to url field when href is absent", () => {
    const result = JSON.stringify([{ title: "Alt", url: "https://alt.example.com", body: "alt body" }])
    render(<ToolResult toolName="web_search" result={result} />)
    const link = screen.getByText("Alt") as HTMLAnchorElement
    expect(link.href).toContain("alt.example.com")
  })

  it("renders multiple results", () => {
    render(<ToolResult toolName="web_search" result={searchResult} />)
    expect(screen.getByText("Python Docs")).toBeTruthy()
    expect(screen.getByText("Real Python")).toBeTruthy()
  })

  it("falls back to GenericResult for non-JSON input", () => {
    render(<ToolResult toolName="web_search" result="plain text result" />)
    expect(screen.getByText("plain text result")).toBeTruthy()
  })

  it("falls back to GenericResult for empty array", () => {
    render(<ToolResult toolName="web_search" result="[]" />)
    // GenericResult renders the raw "[]" string
    expect(screen.getByText("[]")).toBeTruthy()
  })

  it("handles single-object result (non-array)", () => {
    const single = JSON.stringify({ title: "Single", href: "https://single.com", body: "one result" })
    render(<ToolResult toolName="web_search" result={single} />)
    expect(screen.getByText("Single")).toBeTruthy()
    expect(screen.getByText(/one result/)).toBeTruthy()
  })
})

// ---------------------------------------------------------------------------
// shell renderer
// ---------------------------------------------------------------------------

describe("ToolResult — shell", () => {
  it("shows a successful command as exit 0, in green, not the protocol's [Succeeded]", () => {
    render(<ToolResult toolName="shell" result={"[Succeeded]\n\nhello world"} />)
    const status = screen.getByText("exit 0")
    expect(status.className).toContain("accent-green-text")
    expect(screen.queryByText(/\[Succeeded\]/)).toBeNull()
  })

  it("shows a failed command as its exit code, in the error color", () => {
    render(<ToolResult toolName="shell" result={"[Failed — exit code 1]\n\nerror output"} />)
    const status = screen.getByText("exit 1")
    expect(status.className).toContain("color-error")
  })

  it("says a command timed out in words", () => {
    render(<ToolResult toolName="shell" result={"[Timed out after 30s]\n\npartial"} />)
    expect(screen.getByText("Timed out after 30s").className).toContain("color-error")
  })

  it("renders stdout body text", () => {
    render(<ToolResult toolName="shell" result={"[Succeeded]\n\nhello world"} />)
    expect(screen.getByText(/hello world/)).toBeTruthy()
  })

  it("renders nothing extra when no body after status line", () => {
    render(<ToolResult toolName="shell" result="[Succeeded]" />)
    expect(screen.getByText("exit 0")).toBeTruthy()
    // No pre block for empty body
    const pres = document.querySelectorAll("pre")
    expect(pres.length).toBe(0)
  })
})

describe("ToolResult — read", () => {
  it("renders file content as the primary output", () => {
    render(<ToolResult toolName="read" result="const x = 1" />)
    expect(screen.getByText(/const x = 1/)).toBeTruthy()
  })

  it("renders multi-line file content in a compact pre block", () => {
    render(<ToolResult toolName="read" result={"const x = 1\nconst y = 2"} />)
    expect(screen.getByText("read")).toBeTruthy()
    expect(screen.queryByText("file contents")).toBeNull()
    expect(screen.getByText(/const x = 1/)).toBeTruthy()
    expect(screen.getByText(/const y = 2/)).toBeTruthy()
  })

  it("promotes the [start-end/total] range header to a metadata label", () => {
    // The backend read tool prepends "[12-20/100]\n" when offset/limit are
    // active. We surface that as a quiet "lines 12-20 of 100" label so the
    // pre block shows only the actual file content.
    render(<ToolResult toolName="read" result={"[12-20/100]\nconst y = 2"} />)
    expect(screen.getByText(/Lines 12.20 of 100/)).toBeTruthy()
    // Raw bracketed header is no longer shown verbatim
    expect(screen.queryByText(/\[12-20\/100\]/)).toBeNull()
  })

  it("uses compact file chrome without diff line markers", () => {
    render(<ToolResult toolName="read" result={"line one\nline two"} />)

    expect(screen.queryByText("+")).toBeNull()
    expect(screen.queryByText("-")).toBeNull()
  })

  it("renders full content as-is when no range header is present", () => {
    render(<ToolResult toolName="read" result={"hello\nworld"} />)
    expect(screen.getByText(/hello/)).toBeTruthy()
    expect(screen.getByText(/world/)).toBeTruthy()
  })
})

// ---------------------------------------------------------------------------
// GenericResult fallback
// ---------------------------------------------------------------------------

describe("ToolResult — GenericResult fallback", () => {
  it("pretty-prints valid JSON for web_fetch", () => {
    const json = JSON.stringify({ status: "ok", data: [1, 2, 3] })
    render(<ToolResult toolName="web_fetch" result={json} />)
    // Pretty-printed → "status" key visible
    expect(screen.getByText(/"status"/)).toBeTruthy()
  })

  it("renders plain text as-is for unknown tool", () => {
    render(<ToolResult toolName="date" result="2026-04-09" />)
    expect(screen.getByText("2026-04-09")).toBeTruthy()
  })

  it("renders write result as plain text", () => {
    render(<ToolResult toolName="write" result="File written successfully." />)
    expect(screen.getByText("File written successfully.")).toBeTruthy()
  })

  it("renders edit result", () => {
    render(<ToolResult toolName="edit" result="3 changes applied." />)
    expect(screen.getByText("3 changes applied.")).toBeTruthy()
  })

  it("truncates very large generic results for display", () => {
    const result = `start-${"x".repeat(20_000)}-end`
    render(<ToolResult toolName="web_fetch" result={result} />)

    expect(screen.getByText(/display truncated/)).toBeTruthy()
    expect(screen.getByText(/start-/)).toBeTruthy()
    expect(screen.getByText(/-end/)).toBeTruthy()
  })
})

// ---------------------------------------------------------------------------
// LSP Diagnostics renderer
// ---------------------------------------------------------------------------

describe("ToolResult — LSP Diagnostics", () => {
  it("renders clean tool result followed by structured diagnostics", () => {
    const result =
      "Written 125 bytes to src/main.py\n\n[LSP Diagnostics]\n- src/main.py:10:5: error: Expected expression (pyright)\n- src/main.py:15:1: warning: Unused import 'os' (ruff)"

    render(<ToolResult toolName="write" result={result} />)

    // Verify clean tool result
    expect(screen.getByText("Written 125 bytes to src/main.py")).toBeTruthy()

    // Severity in words; only the error line is tinted.
    expect(screen.getByText("Error").closest("div")?.className).toContain("bg-(--color-error-subtle)")
    expect(screen.getByText("Warning").closest("div")?.className).not.toContain("bg-(--color-error-subtle)")

    // Verify diagnostic locations & messages
    expect(screen.getByText("10:5")).toBeTruthy()
    expect(screen.getByText("Expected expression")).toBeTruthy()

    expect(screen.getByText("15:1")).toBeTruthy()
    expect(screen.getByText("Unused import 'os'")).toBeTruthy()
  })

  it("renders the backend cap summary as a '+N more' line", () => {
    const result =
      "Written 1 byte to a.py\n\n[LSP Diagnostics]\n- a.py:1:1: error: bad (ty)\n- …and 12 more in a.py"

    render(<ToolResult toolName="write" result={result} />)

    expect(screen.getByText("bad")).toBeTruthy()
    expect(screen.getByText("+12 more")).toBeTruthy()
  })

  it("filters out diagnostics of other severities if any", () => {
    const result =
      "Written 125 bytes to src/main.py\n\n[LSP Diagnostics]\n- src/main.py:10:5: info: Info message (ruff)"

    const { container } = render(<ToolResult toolName="write" result={result} />)
    const pre = container.querySelector("pre")
    expect(pre?.textContent).toBe(result)
    // Should not show ERR or WARN if there are no errors or warnings
    expect(screen.queryByText("ERR")).toBeNull()
    expect(screen.queryByText("WARN")).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// A tool the web does not know (a plugin's, or one the backend dropped)
// ---------------------------------------------------------------------------

describe("ToolResult — an unknown tool", () => {
  it("shows its result as plain text", () => {
    const board = "[task_1] [completed] Write the migration\n[task_2] [pending] Wire the endpoint"
    render(<ToolResult toolName="todo" result={board} />)
    expect(screen.getByText(/Wire the endpoint/)).toBeTruthy()
  })
})

// ---------------------------------------------------------------------------
// Team tool renderer
// ---------------------------------------------------------------------------

describe("ToolResult — team tool", () => {
  const SID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"

  it("shows the agent a send started as a row with its state", () => {
    const res = `explorer#1 started in 'app' (/r/app), session ${SID}. Its answer arrives as a message when it finishes.`
    render(<ToolResult toolName="team" result={res} />)
    // The agent is a row: its handle in mono, its state in words as a quiet chip.
    const row = screen.getByText("explorer#1").closest("[data-subagent-row]")
    expect(row).toBeTruthy()
    expect(screen.getByText("explorer#1").className).toContain("font-mono")
    expect(screen.getByText("Running").closest('[data-slot="chip"]')?.getAttribute("data-tone")).toBe("info")
    expect(screen.getByText(/Its answer arrives as a message/)).toBeTruthy()
  })

  it("shows a stopped agent as Stopped", () => {
    render(<ToolResult toolName="team" result="explorer#1 stopped. It sends no report." />)
    expect(screen.getByText("Stopped")).toBeTruthy()
  })

  it("shows an error as an error", () => {
    const { container } = render(<ToolResult toolName="team" result="Error: no agent named 'x#1' works for this session." />)
    const alert = container.querySelector("[data-team-error]")
    expect(alert?.textContent).toBe("Error: no agent named 'x#1' works for this session.")
    expect(alert?.className).toContain("text-(--color-error)")
    expect(container.querySelector("[data-subagent-row]")).toBeNull()
  })

  it("shows the team a list gave as rows", () => {
    const res = [
      "Your team (handle in workspace: status):",
      `- agent#1 in 'app': working; session ${SID}`,
      "- agent#2 in 'app': answered; session 0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c",
    ].join("\n")
    const { container } = render(<ToolResult toolName="team" result={res} />)
    expect(container.querySelectorAll("[data-subagent-row]")).toHaveLength(2)
    expect(screen.getByText("agent#1")).toBeTruthy()
    expect(screen.getByText("agent#2")).toBeTruthy()
    expect(screen.getByText("Running").closest('[data-slot="chip"]')?.getAttribute("data-tone")).toBe("info")
    expect(screen.getByText("Done").closest('[data-slot="chip"]')?.getAttribute("data-tone")).toBe("neutral")
    expect(screen.getByText("Your team (handle in workspace: status):")).toBeTruthy()
  })

  it("still shows a list saved with the old format, which named a profile per agent", () => {
    const res = [
      "Your team (handle (profile) in workspace: status):",
      `- explorer#1 (explorer) in 'app': working; session ${SID}`,
      "- researcher#1 (researcher) in 'app': answered; session 0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c",
    ].join("\n")
    const { container } = render(<ToolResult toolName="team" result={res} />)
    expect(container.querySelectorAll("[data-subagent-row]")).toHaveLength(2)
    expect(screen.getByText("explorer#1")).toBeTruthy()
    expect(screen.getByText("researcher#1")).toBeTruthy()
    expect(screen.getByText("Running").closest('[data-slot="chip"]')?.getAttribute("data-tone")).toBe("info")
    expect(screen.getByText("Done").closest('[data-slot="chip"]')?.getAttribute("data-tone")).toBe("neutral")
    expect(screen.getByText("Your team (handle (profile) in workspace: status):")).toBeTruthy()
  })

  it("shows an empty list and the workspaces it can reach as text", () => {
    const res = "No agent works for this session yet.\nWorkspaces you can reach:\n- infra (/r/infra)"
    const { container } = render(<ToolResult toolName="team" result={res} />)
    expect(container.querySelector("[data-subagent-row]")).toBeNull()
    expect(container.textContent).toContain("No agent works for this session yet.")
    expect(container.textContent).toContain("- infra (/r/infra)")
  })
})
