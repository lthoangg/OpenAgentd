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

  it("renders a bordered rounded-control card (DESIGN code-block)", () => {
    const { container } = render(
      <CodeBlock language="typescript" rawText="const x = 1">
        const x = 1
      </CodeBlock>,
    )
    const outerDiv = container.firstElementChild as HTMLElement
    expect(outerDiv.className).toContain("border")
    expect(outerDiv.className).toContain("border-(--color-border-subtle)")
    expect(outerDiv.className).toContain("rounded-control")

    const headerDiv = screen.getByText("typescript").closest("div") as HTMLElement
    expect(headerDiv.className).toContain("border-b")
    expect(headerDiv.className).toContain("border-(--color-border-subtle)")
    expect(headerDiv.className).not.toContain("rounded")
  })

  it("renders the language tag in the header when language is provided", () => {
    render(
      <CodeBlock language="python" rawText="print(1)">
        print(1)
      </CodeBlock>,
    )
    expect(screen.getByText("python")).toBeTruthy()
  })

  it("renders only pre element when noHeader is true", () => {
    const { container } = render(
      <CodeBlock rawText="plain text" noHeader>
        plain text
      </CodeBlock>,
    )
    expect(container.firstElementChild?.tagName.toLowerCase()).toBe("pre")
    expect(screen.queryByRole("button", { name: "Copy code" })).toBeNull()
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

  it("keeps Copy in the header at rest, muted and large enough to hit", () => {
    render(
      <CodeBlock language="bash" rawText="ls">
        ls
      </CodeBlock>,
    )
    const copyBtn = screen.getByRole("button", { name: "Copy code" })
    // In the header beside the language, not floating over the code.
    expect(copyBtn.closest("div")?.textContent).toContain("bash")
    expect(copyBtn.closest("pre")).toBeNull()
    expect(copyBtn.className).toContain("size-6")
    expect(copyBtn.className).toContain("pointer-coarse:size-9")
    expect(copyBtn.className).toContain("text-(--color-text-muted)")
    expect(copyBtn.className).not.toContain("opacity-0")
    expect(copyBtn.className).not.toContain("group-hover")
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
