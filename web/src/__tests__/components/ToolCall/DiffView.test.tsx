import { describe, it, expect, afterEach } from "bun:test"
import { render, screen, cleanup, fireEvent } from "@testing-library/react"
import { DiffView } from "@/components/ToolCall/DiffView"
import { diffLines, MAX_LCS_CELLS } from "@/components/ToolCall/diffUtils"

afterEach(cleanup)

/** The invariants that define a correct line diff. Byte-equality with any
 *  particular implementation is *not* required: when a run of identical lines
 *  makes the insertion point ambiguous several distinct minimal diffs exist. */
function expectValidDiff(oldStr: string, newStr: string) {
  const oldLines = oldStr.replace(/\r\n/g, "\n").split("\n")
  const newLines = newStr.replace(/\r\n/g, "\n").split("\n")
  const out = diffLines(oldStr, newStr)

  // (removed + equal) reconstructs the old side; (added + equal) the new side.
  expect(out.filter((l) => l.type !== "added").map((l) => l.value)).toEqual(oldLines)
  expect(out.filter((l) => l.type !== "removed").map((l) => l.value)).toEqual(newLines)
  return out
}

describe("diffLines", () => {
  it("computes line-by-line diff correctly", () => {
    const oldStr = "line1\nline2\nline3"
    const newStr = "line1\nline2 modified\nline3\nline4"
    const result = diffLines(oldStr, newStr)

    expect(result).toEqual([
      { type: "equal", value: "line1" },
      { type: "removed", value: "line2" },
      { type: "added", value: "line2 modified" },
      { type: "equal", value: "line3" },
      { type: "added", value: "line4" },
    ])
  })

  it("satisfies the reconstruction invariants on edge-case inputs", () => {
    const cases: Array<[string, string]> = [
      ["", ""],
      ["", "a"],
      ["a", ""],
      ["a", "a"],
      ["a\nb\nc", "a\nb\nc"],
      ["a\nb\nc", "c\nb\na"],
      ["a\nb\nc\nd\ne", "a\nX\nc\nY\ne"],
      ["\n", "\n\n"],
      ["\n\n\n", "\n"],
      ["a\n", "a"],
      ["a", "a\n"],
      ["same\nsame\nsame", "same\nsame\nsame\nsame"],
      ["a\r\nb", "a\nb"],
    ]
    for (const [oldStr, newStr] of cases) expectValidDiff(oldStr, newStr)
  })

  it("marks an unchanged file entirely equal (no double-counted prefix/suffix)", () => {
    const text = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n")
    const out = expectValidDiff(text, text)
    expect(out.every((l) => l.type === "equal")).toBe(true)
    expect(out).toHaveLength(20)
  })

  it("stays minimal for a one-line change inside a large file", () => {
    // Prefix/suffix trimming must keep this exact rather than tripping the
    // cell budget: 5000x5000 would be 25M cells without the trim.
    const base = Array.from({ length: 5000 }, (_, i) => `line ${i}`)
    const mutated = [...base]
    mutated[2500] = "line 2500 changed"
    const out = expectValidDiff(base.join("\n"), mutated.join("\n"))
    expect(out.filter((l) => l.type === "removed")).toHaveLength(1)
    expect(out.filter((l) => l.type === "added")).toHaveLength(1)
  })

  it("falls back to a block diff above the LCS cell budget, still reconstructing both sides", () => {
    const n = 1200 // 1200*1200 = 1.44M cells > MAX_LCS_CELLS, nothing in common
    expect(n * n).toBeGreaterThan(MAX_LCS_CELLS)
    const oldLines = Array.from({ length: n }, (_, i) => `old ${i}`)
    const newLines = Array.from({ length: n }, (_, i) => `new ${i}`)
    const out = expectValidDiff(oldLines.join("\n"), newLines.join("\n"))
    expect(out.filter((l) => l.type === "removed")).toHaveLength(n)
    expect(out.filter((l) => l.type === "added")).toHaveLength(n)
  })

  it("skips the LCS matrix for a large edit instead of allocating it", () => {
    // 3000x3000 = 9M cells: the quadratic path would cost ~69MB here. Every
    // other line is shared, so an exact LCS would keep them as `equal`; the
    // block fallback keeps none. That shows which path ran without timing it.
    // The first and last lines differ, so prefix/suffix trimming keeps all of it.
    const n = 3000
    expect(n * n).toBeGreaterThan(MAX_LCS_CELLS)
    const mk = (s: string) => Array.from({ length: n }, (_, i) => (i % 2 && i < n - 1 ? `shared ${i}` : `line ${i} ${s}`)).join("\n")
    const out = expectValidDiff(mk("a"), mk("b"))
    expect(out.some((l) => l.type === "equal")).toBe(false)
    expect(out.slice(0, n).every((l) => l.type === "removed")).toBe(true)
    expect(out.slice(n).every((l) => l.type === "added")).toBe(true)
  })
})

describe("DiffView", () => {
  it("renders patch tool diff correctly", () => {
    const patchText = [
      "*** Begin Patch",
      "*** Update File: src/utils.py",
      "@@",
      "-old line",
      "+new line",
      "*** End Patch",
    ].join("\n")

    const args = JSON.stringify({ patch_text: patchText })

    render(
      <DiffView
        toolName="patch"
        args={args}
        result={'@@ openagentd-diff-meta {"files":[{"path":"src/utils.py","hunks":[{"old_start":17,"new_start":17}]}]}' }
      />,
    )

    expect(screen.getByRole("button", { name: "Collapse diff for src/utils.py" })).toBeTruthy()
    expect(screen.getByText("old line")).toBeTruthy()
    expect(screen.getByText("new line")).toBeTruthy()
    expect(screen.getAllByText('17')).toHaveLength(2)
  })

  it("toggles patch file diff when no outer collapse handler is provided", () => {
    const patchText = [
      "*** Begin Patch",
      "*** Update File: src/utils.py",
      "@@",
      "-old line",
      "+new line",
      "*** End Patch",
    ].join("\n")

    render(<DiffView toolName="patch" args={JSON.stringify({ patch_text: patchText })} />)

    const header = screen.getByRole("button", { name: "Collapse diff for src/utils.py" })
    expect(screen.getByText("old line")).toBeTruthy()

    fireEvent.click(header)
    expect(screen.getByRole("button", { name: "Expand diff for src/utils.py" })).toBeTruthy()
    expect(screen.getByText("old line").closest('[aria-hidden="true"]')).toBeTruthy()
  })

  it("calls the outer collapse handler when clicking an expanded patch file header", () => {
    const patchText = [
      "*** Begin Patch",
      "*** Update File: src/utils.py",
      "@@",
      "-old line",
      "+new line",
      "*** End Patch",
    ].join("\n")
    let collapsed = false

    render(
      <DiffView
        toolName="patch"
        args={JSON.stringify({ patch_text: patchText })}
        onCollapse={() => { collapsed = true }}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: "Collapse diff for src/utils.py" }))

    expect(collapsed).toBe(true)
    expect(screen.getByText("old line")).toBeTruthy()
  })

  it("toggles one file in a multi-file patch independently", () => {
    const patchText = [
      "*** Begin Patch",
      "*** Update File: src/utils.py",
      "@@",
      "-old utils line",
      "+new utils line",
      "*** Update File: src/main.py",
      "@@",
      "-old main line",
      "+new main line",
      "*** End Patch",
    ].join("\n")

    render(<DiffView toolName="patch" args={JSON.stringify({ patch_text: patchText })} />)

    const utilsHeader = screen.getByRole("button", { name: "Collapse diff for src/utils.py" })
    expect(screen.getByText("old utils line")).toBeTruthy()
    expect(screen.getByText("old main line")).toBeTruthy()

    fireEvent.click(utilsHeader)
    expect(screen.getByText("old utils line").closest('[aria-hidden="true"]')).toBeTruthy()
    expect(screen.getByText("old main line").closest('[aria-hidden="true"]')).toBeNull()
    expect(screen.getByRole("button", { name: "Expand diff for src/utils.py" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Collapse diff for src/main.py" })).toBeTruthy()
  })

  it("does not render a multi-file stats / collapse-all summary bar", () => {
    const patchText = [
      "*** Begin Patch",
      "*** Update File: src/utils.py",
      "@@",
      "-old utils line",
      "+new utils line",
      "*** Update File: src/main.py",
      "@@",
      "-old main line",
      "+new main line",
      "*** End Patch",
    ].join("\n")

    render(<DiffView toolName="patch" args={JSON.stringify({ patch_text: patchText })} />)

    expect(screen.queryByText(/files:/i)).toBeNull()
    expect(screen.queryByText(/collapse all/i)).toBeNull()
    expect(screen.queryByText(/expand all/i)).toBeNull()
  })

  it("does not call the outer collapse handler when toggling one file in a multi-file patch", () => {
    const patchText = [
      "*** Begin Patch",
      "*** Update File: src/utils.py",
      "@@",
      "-old utils line",
      "+new utils line",
      "*** Update File: src/main.py",
      "@@",
      "-old main line",
      "+new main line",
      "*** End Patch",
    ].join("\n")
    let collapsed = false

    render(
      <DiffView
        toolName="patch"
        args={JSON.stringify({ patch_text: patchText })}
        onCollapse={() => { collapsed = true }}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: "Collapse diff for src/utils.py" }))

    expect(collapsed).toBe(false)
    expect(screen.getByText("old utils line").closest('[aria-hidden="true"]')).toBeTruthy()
    expect(screen.getByText("old main line").closest('[aria-hidden="true"]')).toBeNull()
  })

  it("renders patch hunks with their own line starts", () => {
    const patchText = [
      "*** Begin Patch",
      "*** Update File: src/utils.py",
      "@@",
      "-first old",
      "+first new",
      "@@",
      "-second old",
      "+second new",
      "*** End Patch",
    ].join("\n")

    const args = JSON.stringify({ patch_text: patchText })

    render(
      <DiffView
        toolName="patch"
        args={args}
        result={'@@ openagentd-diff-meta {"files":[{"path":"src/utils.py","hunks":[{"old_start":10,"new_start":10},{"old_start":20,"new_start":21}]}]}' }
      />,
    )

    expect(screen.getByText("first old")).toBeTruthy()
    expect(screen.getByText("first new")).toBeTruthy()
    expect(screen.getByText("second old")).toBeTruthy()
    expect(screen.getByText("second new")).toBeTruthy()
    expect(screen.getAllByText('10')).toHaveLength(2)
    expect(screen.getByText('20')).toBeTruthy()
    expect(screen.getByText('21')).toBeTruthy()
  })

  it("handles invalid JSON gracefully", () => {
    render(<DiffView toolName="patch" args="invalid json" />)
    expect(screen.getByText("invalid json")).toBeTruthy()
  })

  it("wraps raw fallbacks so a long line never scrolls the transcript sideways", () => {
    const long = "x".repeat(400)
    const { unmount } = render(<DiffView toolName="patch" args={`not json ${long}`} />)
    expect(screen.getByText(`not json ${long}`).className).toContain("whitespace-pre-wrap")
    unmount()

    render(<DiffView toolName="patch" args={JSON.stringify({ patch_text: `no file sections ${long}` })} />)
    const pre = screen.getByText(`no file sections ${long}`)
    expect(pre.className).toContain("whitespace-pre-wrap")
    expect(pre.className).toContain("overflow-x-hidden")
  })
})

// ---------------------------------------------------------------------------
// Background bleed regression — inner wrappers must NOT carry their own
// border-radius that creates a pixel gap against the outer overflow-hidden

describe("DiffView — LSP Diagnostics integration", () => {
  it("renders LSP diagnostics below the diff view when diagnostics exist in the result", () => {
    const result =
      "Written 8 bytes to src/main.py\n\n[LSP Diagnostics]\n- src/main.py:1:9: error: unexpected EOF while parsing (Ruff)"

    render(<DiffView toolName="patch" args={JSON.stringify({ patch_text: "*** Begin Patch\n*** Update File: src/main.py\n@@\n-foo\n+def foo(\n*** End Patch" })} result={result} />)

    // Verify diff content is rendered
    expect(screen.getByText("src/main.py")).toBeTruthy()
    expect(screen.getByText("def foo(")).toBeTruthy()

    // Verify LSP diagnostics are rendered: severity in words, in sans
    const label = screen.getByText("Error")
    expect(label.className).toContain("font-sans")
    expect(screen.queryByText("ERR")).toBeNull()
    // An error line carries the error tint
    expect(label.closest("div")?.className).toContain("bg-(--color-error-subtle)")
    expect(screen.getByText("1:9")).toBeTruthy()
    expect(screen.getByText("unexpected EOF while parsing")).toBeTruthy()
  })

  it("labels a warning diagnostic 'Warning' and tints only error lines", () => {
    const result =
      "Written 8 bytes to src/main.py\n\n[LSP Diagnostics]\n- src/main.py:1:9: error: bad syntax (Ruff)\n- src/main.py:2:1: warning: unused import (Ruff)"

    render(<DiffView toolName="patch" args={JSON.stringify({ patch_text: "*** Begin Patch\n*** Update File: src/main.py\n@@\n-foo\n+def foo(\n*** End Patch" })} result={result} />)

    expect(screen.queryByText("WARN")).toBeNull()
    expect(screen.getByText("Error").closest("div")?.className).toContain("bg-(--color-error-subtle)")
    expect(screen.getByText("Warning").closest("div")?.className).not.toContain("bg-(--color-error-subtle)")
  })

  it("labels each file with a word chip: New file, Deleted, Moved, Moved and edited, Edited", () => {
    const patchText = [
      "*** Begin Patch",
      "*** Add File: added.txt",
      "+hello",
      "*** Delete File: removed.txt",
      "*** Update File: renamed.txt",
      "*** Move to: moved.txt",
      "*** Update File: renamed-edit.txt",
      "*** Move to: moved-edit.txt",
      "@@",
      "-a",
      "+b",
      "*** Update File: edited.txt",
      "@@",
      "-x",
      "+y",
      "*** End Patch",
    ].join("\n")
    render(<DiffView toolName="patch" args={JSON.stringify({ patch_text: patchText })} />)

    const chip = (text: string) => screen.getByText(text).closest('[data-slot="chip"]')
    expect(chip("New file")?.getAttribute("data-tone")).toBe("success")
    expect(chip("Deleted")?.getAttribute("data-tone")).toBe("error")
    expect(chip("Moved")?.getAttribute("data-tone")).toBe("neutral")
    expect(chip("Moved and edited")?.getAttribute("data-tone")).toBe("neutral")
    expect(chip("Edited")?.getAttribute("data-tone")).toBe("neutral")
    for (const old of ["CREATE", "DELETE", "MOVE", "MOVE & EDIT", "UPDATE"]) {
      expect(screen.queryByText(old)).toBeNull()
    }
  })

  it("caps a long inline diff and expands on request", () => {
    const body = Array.from({ length: 1000 }, (_, i) => `+line ${i}`)
    const patchText = ["*** Begin Patch", "*** Add File: big.txt", ...body, "*** End Patch"].join("\n")
    render(<DiffView toolName="patch" args={JSON.stringify({ patch_text: patchText })} />)
    expect(screen.getByText("line 399")).toBeTruthy()
    expect(screen.queryByText("line 400")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Show 600 more lines" }))
    expect(screen.getByText("line 999")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /more lines/ })).toBeNull()
  })

  it("shows no expander for a short diff", () => {
    const patchText = ["*** Begin Patch", "*** Add File: small.txt", "+a", "+b", "*** End Patch"].join("\n")
    render(<DiffView toolName="patch" args={JSON.stringify({ patch_text: patchText })} />)
    expect(screen.queryByRole("button", { name: /more line/ })).toBeNull()
  })
})

describe("changed lines", () => {
  it("say added or removed with a sign, not only a colour", () => {
    const patch = "*** Begin Patch\n*** Update File: a.ts\n@@\n same\n-old\n+new\n*** End Patch"
    render(<DiffView toolName="patch" args={JSON.stringify({ patch_text: patch })} />)
    const signs = screen.getAllByRole("img").map((mark) => [mark.getAttribute("aria-label"), mark.closest("div")?.querySelector("pre")?.textContent])
    expect(signs).toEqual([["Removed", "old"], ["Added", "new"]])
  })
})
