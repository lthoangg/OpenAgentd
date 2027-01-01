import { describe, it, expect, afterEach, mock } from "bun:test"
import "@testing-library/jest-dom"
import { act, render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react"

import { CodeBlock } from "@/components/CodeBlock"
import { registerTerminalRunner } from "@/lib/terminal-run"

let withdrawRunner: (() => void) | null = null
/** Stand in for the session shell with a workspace: a terminal can take commands. */
function offerTerminal() {
  const commands: string[] = []
  withdrawRunner = registerTerminalRunner((command) => commands.push(command))
  return commands
}

afterEach(() => {
  cleanup()
  withdrawRunner?.()
  withdrawRunner = null
})

describe("CodeBlock", () => {
  it("renders code content inside pre and code tags", () => {
    render(<CodeBlock rawText="console.log('hello')">console.log('hello')</CodeBlock>)
    const pre = screen.getByText("console.log('hello')").closest("pre")
    expect(pre).toBeTruthy()
    expect(pre?.querySelector("code")).toBeTruthy()
  })

  it("is one block on the wash, with no frame and no title strip", () => {
    const { container } = render(<CodeBlock language="typescript" rawText="const x = 1">const x = 1</CodeBlock>)
    const block = container.firstElementChild as HTMLElement
    expect(block.className).toContain("bg-(--bg-key)")
    expect(block.className).toContain("rounded-control")
    expect(block.className).not.toContain("border")
    expect(screen.getByRole("group", { name: "Code, typescript" }).tagName).toBe("PRE")
  })

  it("takes a tab stop only while it scrolls sideways, so the arrow keys reach the rest", () => {
    const width = Object.getOwnPropertyDescriptor(Element.prototype, "scrollWidth")
    try {
      const fits = render(<CodeBlock rawText="ls">ls</CodeBlock>)
      expect(fits.container.querySelector("pre")!.hasAttribute("tabindex")).toBe(false)
      cleanup()
      Object.defineProperty(Element.prototype, "scrollWidth", { configurable: true, get: () => 900 })
      const pre = render(<CodeBlock rawText="a long line">a long line</CodeBlock>).container.querySelector("pre")!
      expect(pre.tabIndex).toBe(0)
      expect(pre.hasAttribute("data-clipped-end")).toBe(true)
    } finally {
      if (width) Object.defineProperty(Element.prototype, "scrollWidth", width)
    }
  })

  it("copies rawText to clipboard when copy button is clicked", async () => {
    const writeText = mock(() => Promise.resolve())
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    })

    render(
      <CodeBlock language="bash" rawText="echo 'hello world'">
        echo 'hello world'
      </CodeBlock>,
    )

    const copyBtn = screen.getByRole("button", { name: "Copy code" })
    fireEvent.click(copyBtn)

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("echo 'hello world'"))
  })

  it("shows Copy on hover and focus, and always on touch beside the language", () => {
    render(<CodeBlock language="bash" rawText="ls">ls</CodeBlock>)
    const copyBtn = screen.getByRole("button", { name: "Copy code" })
    const bar = copyBtn.closest("div") as HTMLElement
    expect(bar.textContent).toContain("bash")
    expect(bar.className).toContain("group-hover/code:opacity-100")
    expect(bar.className).toContain("focus-within:opacity-100")
    expect(bar.className).toContain("pointer-coarse:opacity-100")
    expect(bar.className).toContain("pointer-coarse:static")
    expect(copyBtn.closest("pre")).toBeNull()
    expect(copyBtn.className).toContain("pointer-coarse:size-9")
    // Named by a title, which the app's title layer draws as its tooltip.
    expect(copyBtn.getAttribute("title")).toBe("Copy code")
  })

  it("gives a block with no language the same header, captioned 'text'", () => {
    render(<CodeBlock rawText="plain">plain</CodeBlock>)
    const copyBtn = screen.getByRole("button", { name: "Copy code" })
    expect(copyBtn.closest("div")?.textContent).toContain("text")
    expect(copyBtn.closest("pre")).toBeNull()
  })

  it("says Copied for a moment: a check icon and a note for screen readers", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: mock(() => Promise.resolve()) },
      configurable: true,
    })
    render(
      <CodeBlock language="bash" rawText="ls">
        ls
      </CodeBlock>,
    )
    const header = screen.getByRole("button", { name: "Copy code" }).closest("div") as HTMLElement
    expect(header.querySelector('[aria-live="polite"]')?.textContent).toBe("")
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy code" })) })
    expect(header.querySelector('[aria-live="polite"]')?.textContent).toBe("Copied")
    expect(screen.getByRole("button", { name: "Copy code" }).querySelector("svg.lucide-check")).toBeTruthy()
  })
})

describe("CodeBlock: Run in terminal", () => {
  const runButton = () => screen.queryByRole("button", { name: "Run in terminal" })

  it.each(["bash", "sh", "shell", "zsh", "fish", "Bash"])("offers it on a %s block", (language) => {
    offerTerminal()
    render(<CodeBlock language={language} rawText="ls">ls</CodeBlock>)
    expect(runButton()).toBeTruthy()
  })

  it.each(["typescript", "python", "console", "powershell", undefined])("leaves a %s block with Copy alone", (language) => {
    offerTerminal()
    render(<CodeBlock language={language} rawText="ls">ls</CodeBlock>)
    expect(runButton()).toBeNull()
    expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy()
  })

  it("is absent where no terminal can open (no workspace)", () => {
    render(<CodeBlock language="bash" rawText="ls">ls</CodeBlock>)
    expect(runButton()).toBeNull()
    expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy()
  })

  it("appears and goes as a terminal becomes available", () => {
    render(<CodeBlock language="bash" rawText="ls">ls</CodeBlock>)
    act(() => { offerTerminal() })
    expect(runButton()).toBeTruthy()
    act(() => { withdrawRunner?.(); withdrawRunner = null })
    expect(runButton()).toBeNull()
  })

  it("is absent while the block is still being written", () => {
    offerTerminal()
    render(<CodeBlock language="bash" rawText="rm -rf bui" runnable={false}>rm -rf bui</CodeBlock>)
    expect(runButton()).toBeNull()
  })

  it("is absent on an empty block", () => {
    offerTerminal()
    render(<CodeBlock language="bash" rawText={"\n"}>{"\n"}</CodeBlock>)
    expect(runButton()).toBeNull()
  })

  it("runs the block's text, without the fence's trailing newline", () => {
    const commands = offerTerminal()
    render(<CodeBlock language="bash" rawText={"cd web\nbun test\n"}>cd web</CodeBlock>)
    fireEvent.click(runButton()!)
    expect(commands).toEqual(["cd web\nbun test"])
  })

  it("sits before Copy in the header, the same control", () => {
    offerTerminal()
    render(<CodeBlock language="bash" rawText="ls">ls</CodeBlock>)
    const run = runButton()!
    const copy = screen.getByRole("button", { name: "Copy code" })
    expect(run.compareDocumentPosition(copy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(run.closest("pre")).toBeNull()
    expect(run.className).toBe(copy.className)
    expect(run.getAttribute("title")).toBe("Run in terminal")
  })
})
