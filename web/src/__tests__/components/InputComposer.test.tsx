import { describe, it, expect, afterEach, beforeEach, mock } from "bun:test"
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createRef } from "react"
import { InputComposer } from "@/components/InputComposer"
import type { InputComposerHandle } from "@/components/InputComposer"
import { composeWithDesignFeedback, type DesignFeedback } from "@/lib/design-feedback"
import { composeWithPlanComments, type PlanCommentsBlock } from "@/components/PlanReview/plan-comments-block"
import { buildAcceptString, isFileTypeAllowed } from "@/components/InputComposer/files"
import { buildHistoryEntries } from "@/components/InputComposer/history"
import {
  filterMentions,
  filterSlashCommands,
  filterSnippetCommands,
} from "@/components/InputComposer/menus"
import type { AgentCapabilities } from "@/api/types"

let isMobile = false

mock.module("@/hooks/use-mobile", () => ({
  useIsMobile: () => isMobile,
}))

const mockOS = "macos"

mock.module("@/hooks/use-platform", () => ({
  usePlatform: () => ({ isTauri: false, os: mockOS, isMacOverlay: false }),
  getPlatform: () => ({ isTauri: false, os: mockOS, isMacOverlay: false }),
}))

beforeEach(() => {
  isMobile = false
})

afterEach(cleanup)

// ─────────────────────────────────────────────────────────────────────────────
// Pure logic (no DOM) — fast sanity checks on exported helpers
// ─────────────────────────────────────────────────────────────────────────────
describe("InputComposer — pure logic helpers", () => {
  it("buildHistoryEntries merges local + persisted, deduplicates and trims", () => {
    expect(buildHistoryEntries([" local ", "other"], ["other", "", " persisted "])).toEqual([
      "local", "other", "persisted",
    ])
  })

  it("filterSlashCommands returns separator + matching commands", () => {
    const commands = [
      { id: "group", label: "Group", description: "", isSeparator: true },
      { id: "continue", label: "Continue", description: "Continue the run" },
      { id: "compact", label: "Compact", description: "Compact session" },
    ]
    expect(filterSlashCommands(commands, "cont").map((c) => c.id)).toEqual(["group", "continue"])
  })

  it("filterSlashCommands finds a command by an earlier name, which is not shown", () => {
    const commands = [
      { id: "summarize", label: "Summarize", description: "Summarize earlier messages to make room", aliases: ["compact"] },
      { id: "new", label: "New session", description: "Start a new session" },
    ]
    expect(filterSlashCommands(commands, "comp").map((c) => c.id)).toEqual(["summarize"])
    expect(filterSlashCommands(commands, "compact").map((c) => c.id)).toEqual(["summarize"])
  })

  it("filterSnippetCommands filters by query", () => {
    expect(
      filterSnippetCommands(
        [{ id: "fix", label: "Fix bug", description: "" }, { id: "feat", label: "Add feature", description: "" }],
        { start: 0, end: 3, query: "fi" },
      ).map((c) => c.id),
    ).toEqual(["fix"])
  })

  it("filterMentions filters by query", () => {
    expect(
      filterMentions(
        [{ path: "src/app.ts", name: "app.ts", type: "file" }, { path: "docs/guide.md", name: "guide.md", type: "file" }],
        { start: 0, end: 4, query: "app" },
      ).map((r) => r.path),
    ).toEqual(["src/app.ts"])
  })

  it("isFileTypeAllowed returns true for every file type", () => {
    expect(isFileTypeAllowed(new File([""], "notes.txt", { type: "text/plain" }))).toBe(true)
    expect(isFileTypeAllowed(new File([""], "archive.zip", { type: "application/zip" }))).toBe(true)
    expect(isFileTypeAllowed(new File([""], "main.py", { type: "" }))).toBe(true)
  })

  it("buildAcceptString covers text, code, documents and media", () => {
    const accept = buildAcceptString()
    expect(accept).toContain("text/plain")
    expect(accept).toContain(".py")
    expect(accept).toContain(".ts")
    expect(accept).toContain("application/json")
    expect(accept).toContain("application/pdf")
    expect(accept).toContain("image/*")
    expect(accept).toContain("audio/*")
    expect(accept).toContain("video/*")
    for (const ext of [".jsonl", ".astro", ".svelte", ".vue", ".lua", ".prisma"]) {
      expect(accept.split(",")).toContain(ext)
    }
  })

})

// ─────────────────────────────────────────────────────────────────────────────
// Submit behaviour
// ─────────────────────────────────────────────────────────────────────────────
describe("InputComposer — submit", () => {
  it("paints the visible text at the textarea's own size, so the caret stays on it as the text grows", async () => {
    const user = userEvent.setup()
    const { container } = render(<InputComposer onSubmit={() => {}} />)
    const textarea = screen.getByLabelText("Message input")
    await user.type(textarea, "a long line of text")
    // The textarea's glyphs are transparent; the mirror behind it paints
    // them. A size the mirror lacks (16px on a phone, against iOS zoom)
    // spreads the caret further from the painted text with every letter.
    const mirror = container.querySelector<HTMLElement>("div[aria-hidden='true'].whitespace-pre-wrap")
    expect(mirror).toBeTruthy()
    const typography = (el: Element) =>
      el.className.split(/\s+/).filter((c) => /(^|:)(text-(xs|sm|base|lg)|leading-[\w-]+)$/.test(c)).sort()
    expect(typography(mirror!)).toEqual(typography(textarea))
  })

  it("calls onSubmit with trimmed text on Enter", async () => {
    const user = userEvent.setup()
    let submitted = ""
    render(<InputComposer onSubmit={(t) => { submitted = t }} />)
    await user.type(screen.getByLabelText("Message input"), "  hello world  ")
    await user.keyboard("{Enter}")
    expect(submitted).toBe("hello world")
  })

  it("does not submit on Shift+Enter", async () => {
    const user = userEvent.setup()
    let count = 0
    render(<InputComposer onSubmit={() => { count++ }} />)
    const textarea = screen.getByLabelText("Message input")
    await user.type(textarea, "line1")
    await user.keyboard("{Shift>}{Enter}{/Shift}")
    expect(count).toBe(0)
    expect((textarea as HTMLTextAreaElement).value).toContain("\n")
  })

  it("does not submit on Enter on mobile", async () => {
    isMobile = true
    const user = userEvent.setup()
    let count = 0
    render(<InputComposer onSubmit={() => { count++ }} />)
    const textarea = screen.getByLabelText("Message input")
    await user.type(textarea, "line1")
    await user.keyboard("{Enter}")
    expect(count).toBe(0)
  })

  it("does not submit when empty or whitespace-only", async () => {
    const user = userEvent.setup()
    let count = 0
    render(<InputComposer onSubmit={() => { count++ }} />)
    const textarea = screen.getByLabelText("Message input")
    await user.keyboard("{Enter}")
    await user.type(textarea, "   ")
    await user.keyboard("{Enter}")
    expect(count).toBe(0)
  })

  it("submits a queued follow-up while streaming", async () => {
    const user = userEvent.setup()
    let submitted = ""
    render(<InputComposer onSubmit={(t) => { submitted = t }} isStreaming={true} />)
    await user.type(screen.getByLabelText("Message input"), "follow-up")
    await user.keyboard("{Enter}")
    expect(submitted).toBe("follow-up")
  })

  it("clears input and files after submit", async () => {
    const user = userEvent.setup()
    render(<InputComposer onSubmit={() => {}} />)
    const file = new File([""], "notes.txt", { type: "text/plain" })
    await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, file)
    expect(screen.getByText("notes.txt")).toBeTruthy()
    await user.type(screen.getByLabelText("Message input"), "send it")
    await user.keyboard("{Enter}")
    expect(screen.queryByText("notes.txt")).toBeNull()
    expect((screen.getByLabelText("Message input") as HTMLTextAreaElement).value).toBe("")
  })

  it("passes files to onSubmit", async () => {
    const user = userEvent.setup()
    let capturedFiles: File[] | undefined
    render(<InputComposer onSubmit={(_msg, files) => { capturedFiles = files }} />)
    const file = new File([""], "notes.txt", { type: "text/plain" })
    await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, file)
    await user.type(screen.getByLabelText("Message input"), "send")
    await user.keyboard("{Enter}")
    expect(capturedFiles?.[0].name).toBe("notes.txt")
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Placeholder / disabled state
// ─────────────────────────────────────────────────────────────────────────────
describe("InputComposer — placeholder and disabled state", () => {
  it("uses the custom placeholder", () => {
    render(<InputComposer onSubmit={() => {}} placeholder="Ask anything…" />)
    expect((screen.getByLabelText("Message input") as HTMLTextAreaElement).placeholder).toBe("Ask anything…")
  })

  it("overrides placeholder with waiting message when disabled", () => {
    render(<InputComposer onSubmit={() => {}} disabled={true} placeholder="Ask anything…" />)
    expect((screen.getByLabelText("Message input") as HTMLTextAreaElement).placeholder).toBe("Waiting for response…")
  })

  it("overrides placeholder when streaming", () => {
    render(<InputComposer onSubmit={() => {}} isStreaming={true} placeholder="Ask anything…" />)
    expect((screen.getByLabelText("Message input") as HTMLTextAreaElement).placeholder).toBe("Steer or queue a follow-up…")
  })

  it("send button disabled with no text, enabled once text is typed", async () => {
    const user = userEvent.setup()
    render(<InputComposer onSubmit={() => {}} />)
    const btn = screen.getByLabelText("Send message")
    expect(btn.hasAttribute("disabled")).toBe(true)
    await user.type(screen.getByLabelText("Message input"), "hi")
    expect(btn.hasAttribute("disabled")).toBe(false)
  })

  it("does not render a tooltip on hover over the send button", async () => {
    render(<InputComposer onSubmit={() => {}} />)
    await userEvent.hover(screen.getByLabelText("Send message"))
    expect(screen.queryByRole("tooltip")).toBeNull()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Input history
// ─────────────────────────────────────────────────────────────────────────────
describe("InputComposer — input history", () => {
  it("navigates local history with arrow keys from an empty input", async () => {
    const user = userEvent.setup()
    render(<InputComposer onSubmit={() => {}} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    await user.type(textarea, "first")
    await user.keyboard("{Enter}")
    await user.type(textarea, "second")
    await user.keyboard("{Enter}")

    await user.keyboard("{ArrowUp}")
    expect(textarea.value).toBe("second")
    await user.keyboard("{ArrowUp}")
    expect(textarea.value).toBe("first")
    await user.keyboard("{ArrowDown}")
    expect(textarea.value).toBe("second")
    await user.keyboard("{ArrowDown}")
    expect(textarea.value).toBe("")
  })

  it("does not enter history when a draft is present", async () => {
    const user = userEvent.setup()
    render(<InputComposer onSubmit={() => {}} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    await user.type(textarea, "previous")
    await user.keyboard("{Enter}")
    await user.type(textarea, "draft")
    await user.keyboard("{ArrowUp}")
    expect(textarea.value).toBe("draft")
  })

  it("navigates supplied historyPrompts", async () => {
    const user = userEvent.setup()
    render(<InputComposer onSubmit={() => {}} historyPrompts={["newer", "older"]} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    await user.click(textarea)
    await user.keyboard("{ArrowUp}")
    expect(textarea.value).toBe("newer")
    await user.keyboard("{ArrowUp}")
    expect(textarea.value).toBe("older")
    await user.keyboard("{ArrowDown}")
    expect(textarea.value).toBe("newer")
  })

  it("reports each recalled prompt, and the return to an empty draft", async () => {
    const user = userEvent.setup()
    const onHistoryRecall = mock((..._args: unknown[]) => {})
    render(<InputComposer onSubmit={() => {}} historyPrompts={["newer", "older"]} onHistoryRecall={onHistoryRecall} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    await user.click(textarea)

    await user.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}{ArrowDown}{ArrowDown}")

    // The third ↑ is past the oldest prompt and recalls nothing new.
    expect(onHistoryRecall.mock.calls.map((call) => call[0])).toEqual(["newer", "older", "newer", null])
  })

  it("does not hijack modified arrow keys", async () => {
    const user = userEvent.setup()
    render(<InputComposer onSubmit={() => {}} historyPrompts={["persisted"]} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    await user.click(textarea)
    await user.keyboard("{Control>}{ArrowUp}{/Control}")
    expect(textarea.value).toBe("")
    await user.keyboard("{ArrowUp}")
    expect(textarea.value).toBe("persisted")
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Slash commands
// ─────────────────────────────────────────────────────────────────────────────
describe("InputComposer — slash commands", () => {
  it("executes matched slash command on Enter instead of submitting", async () => {
    const user = userEvent.setup()
    let submitCount = 0
    let slashCommand = ""
    render(
      <InputComposer
        onSubmit={() => { submitCount++ }}
        onSlashCommand={(id) => { slashCommand = id }}
        slashCommands={[{ id: "new", label: "New", description: "Create new session" }]}
      />,
    )
    await user.type(screen.getByLabelText("Message input"), "/ne")
    await user.keyboard("{Enter}")
    expect(submitCount).toBe(0)
    expect(slashCommand).toBe("new")
  })

  // Android keyboards send Return as keyCode 229 with no Enter keydown: only
  // a line-break input reaches the textarea.
  it("picks the command when a touch keyboard's Return arrives only as a line-break input", async () => {
    const user = userEvent.setup()
    let slashCommand = ""
    render(
      <InputComposer
        onSubmit={() => {}}
        onSlashCommand={(id) => { slashCommand = id }}
        slashCommands={[{ id: "new", label: "New", description: "Create new session" }]}
      />,
    )
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    await user.type(textarea, "/ne")
    const ret = new InputEvent("beforeinput", { inputType: "insertLineBreak", bubbles: true, cancelable: true })
    act(() => { textarea.dispatchEvent(ret) })
    expect(ret.defaultPrevented).toBe(true)
    expect(slashCommand).toBe("new")
  })

  it("leaves a line-break input alone when no menu is open", async () => {
    const user = userEvent.setup()
    render(<InputComposer onSubmit={() => {}} slashCommands={[{ id: "new", label: "New", description: "" }]} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    await user.type(textarea, "hello")
    const ret = new InputEvent("beforeinput", { inputType: "insertLineBreak", bubbles: true, cancelable: true })
    act(() => { textarea.dispatchEvent(ret) })
    expect(ret.defaultPrevented).toBe(false)
  })

  it("wires ARIA attributes on textarea to the listbox", async () => {
    const user = userEvent.setup()
    render(
      <InputComposer
        onSubmit={() => {}}
        slashCommands={[
          { id: "stop", label: "Stop", description: "" },
          { id: "compact", label: "Compact", description: "" },
        ]}
      />,
    )
    const textarea = screen.getByLabelText("Message input")
    await user.type(textarea, "/")
    const listbox = screen.getByRole("listbox", { name: "Slash commands" })
    const options = screen.getAllByRole("option")
    expect(textarea.getAttribute("aria-expanded")).toBe("true")
    expect(textarea.getAttribute("aria-controls")).toBe(listbox.id)
    expect(textarea.getAttribute("aria-activedescendant")).toBe(options[0].id)
    await user.keyboard("{ArrowDown}")
    expect(textarea.getAttribute("aria-activedescendant")).toBe(options[1].id)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// File attachment
// ─────────────────────────────────────────────────────────────────────────────
describe("InputComposer — file attachment", () => {
  it("shows a preview after upload (text, image, audio, video, zip)", async () => {
    const user = userEvent.setup()
    render(<InputComposer onSubmit={() => {}} />)
    const input = document.querySelector('input[type="file"]') as HTMLInputElement

    // text
    await user.upload(input, new File([""], "notes.txt", { type: "text/plain" }))
    expect(screen.getByText("notes.txt")).toBeTruthy()
    cleanup(); render(<InputComposer onSubmit={() => {}} />)

    // image — rendered as <img>
    await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, new File([""], "photo.png", { type: "image/png" }))
    expect(screen.getByRole("img", { name: "photo.png" })).toBeTruthy()
    cleanup(); render(<InputComposer onSubmit={() => {}} />)

    // audio
    await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, new File([""], "clip.mp3", { type: "audio/mpeg" }))
    expect(screen.getByText("clip.mp3")).toBeTruthy()
    cleanup(); render(<InputComposer onSubmit={() => {}} />)

    // video
    await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, new File([""], "movie.mp4", { type: "video/mp4" }))
    expect(screen.getByText("movie.mp4")).toBeTruthy()
    cleanup(); render(<InputComposer onSubmit={() => {}} />)

    // zip (via fireEvent, simulates drag/paste bypassing accept filter)
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [new File([""], "archive.zip", { type: "application/zip" })] } })
    expect(screen.getByText("archive.zip")).toBeTruthy()
  })

  it("removes a file when the remove button is clicked", async () => {
    const user = userEvent.setup()
    render(<InputComposer onSubmit={() => {}} />)
    await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, new File([""], "notes.txt", { type: "text/plain" }))
    expect(screen.getByText("notes.txt")).toBeTruthy()
    await user.click(screen.getByLabelText("Remove file"))
    expect(screen.queryByText("notes.txt")).toBeNull()
  })

  it("removes only the targeted image when multiple are attached", async () => {
    const user = userEvent.setup()
    render(<InputComposer onSubmit={() => {}} />)
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    await user.upload(input, [new File([""], "keep.png", { type: "image/png" }), new File([""], "remove.png", { type: "image/png" })])
    await user.click(screen.getAllByLabelText("Remove image")[1])
    expect(screen.getByRole("img", { name: "keep.png" })).toBeTruthy()
    expect(screen.queryByRole("img", { name: "remove.png" })).toBeNull()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// No character count
// ─────────────────────────────────────────────────────────────────────────────
describe("InputComposer — long drafts", () => {
  it("does not count characters: messages have no length limit", () => {
    render(<InputComposer onSubmit={() => {}} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement

    act(() => { fireEvent.change(textarea, { target: { value: "a".repeat(2001) } }) })
    expect(screen.queryByText("2001")).toBeNull()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Send / Stop slot (DESIGN.md `button-send`)
// ─────────────────────────────────────────────────────────────────────────────
describe("InputComposer — send and stop buttons", () => {
  it("fills Send with the inverted send pill once there is text", async () => {
    const user = userEvent.setup()
    render(<InputComposer onSubmit={() => {}} />)
    await user.type(screen.getByLabelText("Message input"), "hi")

    const send = screen.getByLabelText("Send message")
    expect(send.className).toContain("rounded-full")
    expect(send.className).toContain("bg-(--bg-send)")
  })

  it("draws Stop as the same neutral pill, not an error", () => {
    render(<InputComposer onSubmit={() => {}} isStreaming onStop={() => {}} />)

    const stop = screen.getByLabelText("Stop generation")
    expect(stop.className).toContain("rounded-full")
    expect(stop.className).toContain("bg-(--bg-send)")
    expect(stop.className).not.toContain("--color-error")
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// useImperativeHandle ref
// ─────────────────────────────────────────────────────────────────────────────
describe("InputComposer — ref API", () => {
  it("focus() focuses the textarea", () => {
    const ref = createRef<InputComposerHandle>()
    render(<InputComposer onSubmit={() => {}} ref={ref} />)
    act(() => { ref.current?.focus() })
    expect(document.activeElement).toBe(screen.getByLabelText("Message input"))
  })

  it("insertText() inserts at caret position", () => {
    const ref = createRef<InputComposerHandle>()
    render(<InputComposer onSubmit={() => {}} ref={ref} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    act(() => { ref.current?.setValue("helo") })
    act(() => { textarea.focus(); textarea.setSelectionRange(2, 2); ref.current?.insertText("l") })
    expect(textarea.value).toBe("hello")
  })

  it("appendValue('!make') on an empty draft appends the text literally", () => {
    const ref = createRef<InputComposerHandle>()
    render(<InputComposer onSubmit={() => {}} ref={ref} />)
    act(() => { ref.current?.appendValue("!make") })
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    expect(textarea.value).toBe("!make")
  })

  it("appendValue('!make') appends literally when the draft already has text", () => {
    const ref = createRef<InputComposerHandle>()
    render(<InputComposer onSubmit={() => {}} ref={ref} />)
    act(() => { ref.current?.setValue("hello") })
    act(() => { ref.current?.appendValue("!make") })
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    expect(textarea.value).toBe("hello !make")
  })

  it("appendValue with paragraph: true starts a new paragraph after existing text", () => {
    const ref = createRef<InputComposerHandle>()
    render(<InputComposer onSubmit={() => {}} ref={ref} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement

    act(() => { ref.current?.appendValue("first", { paragraph: true }) })
    expect(textarea.value).toBe("first")

    act(() => { ref.current?.appendValue("second", { paragraph: true }) })
    expect(textarea.value).toBe("first\n\nsecond")
  })

  it("appendValue with mentions registers them so they are submitted with the message", () => {
    const ref = createRef<InputComposerHandle>()
    const onSubmit = mock((..._args: unknown[]) => {})
    render(<InputComposer onSubmit={onSubmit} ref={ref} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement

    act(() => { ref.current?.appendValue("Fix @src/App.tsx#L42 please", { mentions: ["src/App.tsx#L42", "src/Missing.tsx"] }) })
    fireEvent.keyDown(textarea, { key: "Enter" })

    expect(onSubmit).toHaveBeenCalledTimes(1)
    // Only mentions whose token is in the text survive.
    expect(onSubmit.mock.calls[0][2]).toEqual(["src/App.tsx#L42"])
  })
})

describe("InputComposer — design feedback chips", () => {
  const feedback: DesignFeedback = {
    where: "http://localhost:5173/pricing",
    device: "Desktop 1440×900",
    items: [{ n: 1, element: "<button.cta>", text: "Start free", selector: "main > button.cta", source: "@src/Pricing.tsx#L42-L71", html: "<button class=\"cta\">", styles: "", page: null, comment: "Make this larger" }],
  }

  it("shows attached feedback as a chip and sends it after the typed text, with its mentions", () => {
    const ref = createRef<InputComposerHandle>()
    const onSubmit = mock((..._args: unknown[]) => {})
    render(<InputComposer onSubmit={onSubmit} ref={ref} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement

    act(() => { ref.current?.addDesignFeedback(feedback) })
    expect(screen.getByText("Browser comments · 1 comment")).toBeTruthy()
    expect(textarea.value).toBe("")
    expect((screen.getByLabelText("Send message") as HTMLButtonElement).disabled).toBe(false)

    fireEvent.change(textarea, { target: { value: "Please fix" } })
    fireEvent.keyDown(textarea, { key: "Enter" })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    const [message, , mentions] = onSubmit.mock.calls[0] as [string, unknown, string[]]
    expect(message).toBe(composeWithDesignFeedback("Please fix", [feedback]))
    expect(mentions).toEqual(["src/Pricing.tsx#L42-L71"])
    expect(screen.queryByText("Browser comments · 1 comment")).toBeNull()
  })

  it("sends feedback alone, and can remove it", () => {
    const ref = createRef<InputComposerHandle>()
    const onSubmit = mock((..._args: unknown[]) => {})
    const onDesignFeedbackRemoved = mock((..._args: unknown[]) => {})
    render(<InputComposer onSubmit={onSubmit} ref={ref} onDesignFeedbackRemoved={onDesignFeedbackRemoved} />)
    act(() => { ref.current?.addDesignFeedback(feedback) })
    const other = { ...feedback, where: "http://localhost:5173/about" }
    act(() => { ref.current?.addDesignFeedback(other) })
    fireEvent.click(screen.getAllByRole("button", { name: "Remove design feedback" })[0])
    expect(screen.getAllByText("Browser comments · 1 comment")).toHaveLength(1)
    // The removed feedback goes back to its Browser tab rather than away.
    expect(onDesignFeedbackRemoved.mock.calls).toEqual([[feedback]])
    fireEvent.keyDown(screen.getByLabelText("Message input"), { key: "Enter" })
    expect(onSubmit.mock.calls[0][0]).toBe(composeWithDesignFeedback("", [other]))
  })

  it("turns blocks in restored text back into chips", () => {
    const ref = createRef<InputComposerHandle>()
    render(<InputComposer onSubmit={() => {}} ref={ref} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    act(() => { ref.current?.setValue(composeWithDesignFeedback("Undone text", [feedback])) })
    expect(textarea.value).toBe("Undone text")
    expect(screen.getByText("Browser comments · 1 comment")).toBeTruthy()
    act(() => { ref.current?.setValue("") })
    expect(screen.queryByText("Browser comments · 1 comment")).toBeNull()
    act(() => { ref.current?.appendValue(composeWithDesignFeedback("held", [feedback]), { paragraph: true }) })
    expect(textarea.value).toBe("held")
    expect(screen.getByText("Browser comments · 1 comment")).toBeTruthy()
  })
})

describe("InputComposer — plan comments chip", () => {
  const block: PlanCommentsBlock = {
    path: ".agents/plans/ship-it-0000abcd.md",
    revision: 2,
    comments: [{ quote: "Write the migration", text: "Make it reversible." }],
  }
  const more: PlanCommentsBlock = { ...block, comments: [{ quote: "Wire the endpoint", text: "Add a test." }] }

  it("merges added comments into one chip and sends them after the typed text", () => {
    const ref = createRef<InputComposerHandle>()
    const onSubmit = mock((..._args: unknown[]) => {})
    const onPlanCommentsChange = mock((..._args: unknown[]) => {})
    render(<InputComposer onSubmit={onSubmit} ref={ref} onPlanCommentsChange={onPlanCommentsChange} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement

    act(() => { ref.current?.addPlanComments(block) })
    act(() => { ref.current?.addPlanComments(more) })
    expect(screen.getByText("Plan comments · 2 comments")).toBeTruthy()
    expect(screen.getByText("rev 2")).toBeTruthy()
    expect((screen.getByLabelText("Send message") as HTMLButtonElement).disabled).toBe(false)
    expect(onPlanCommentsChange.mock.calls.at(-1)?.[0]).toEqual({ ...block, comments: [...block.comments, ...more.comments] })

    fireEvent.change(textarea, { target: { value: "Also keep the old path" } })
    fireEvent.keyDown(textarea, { key: "Enter" })
    expect(onSubmit.mock.calls[0][0]).toBe(composeWithPlanComments("Also keep the old path", { ...block, comments: [...block.comments, ...more.comments] }))
    expect(screen.queryByText("Plan comments · 2 comments")).toBeNull()
    expect(onPlanCommentsChange.mock.calls.at(-1)?.[0]).toBeNull()
  })

  it("sends the comments alone, and its x hands them back instead of losing them", () => {
    const ref = createRef<InputComposerHandle>()
    const onSubmit = mock((..._args: unknown[]) => {})
    const onPlanCommentsRemoved = mock((..._args: unknown[]) => {})
    render(<InputComposer onSubmit={onSubmit} ref={ref} onPlanCommentsRemoved={onPlanCommentsRemoved} />)
    act(() => { ref.current?.addPlanComments(block) })
    fireEvent.click(screen.getByRole("button", { name: "Put the comments back in the plan" }))
    expect(onPlanCommentsRemoved.mock.calls).toEqual([[block]])
    expect(screen.queryByText("Plan comments · 1 comment")).toBeNull()

    act(() => { ref.current?.addPlanComments(more) })
    fireEvent.keyDown(screen.getByLabelText("Message input"), { key: "Enter" })
    expect(onSubmit.mock.calls[0][0]).toBe(composeWithPlanComments("", more))
  })

  it("brings the chip back for a restored message, beside design feedback", () => {
    const ref = createRef<InputComposerHandle>()
    const onSubmit = mock((..._args: unknown[]) => {})
    render(<InputComposer onSubmit={onSubmit} ref={ref} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    const feedback: DesignFeedback = { where: "http://localhost:5173/", device: "Desktop", items: [{ n: 1, element: "<h1>", text: "", selector: "h1", source: null, html: "<h1>", styles: "", page: null, comment: "Bigger" }] }
    const sent = composeWithPlanComments(composeWithDesignFeedback("Edit me", [feedback]), block)

    act(() => { ref.current?.setValue(sent) })
    expect(textarea.value).toBe("Edit me")
    expect(screen.getByText("Plan comments · 1 comment")).toBeTruthy()
    expect(screen.getByText("Browser comments · 1 comment")).toBeTruthy()
    fireEvent.keyDown(textarea, { key: "Enter" })
    expect(onSubmit.mock.calls[0][0]).toBe(sent)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Interaction mode
// ─────────────────────────────────────────────────────────────────────────────
describe("InputComposer — interaction mode", () => {
  it("shows the mode control on the run deck, always", () => {
    render(
      <InputComposer
        interactionMode="code"
        onInteractionModeChange={() => {}}
        onSubmit={() => {}}
      />,
    )
    const deck = document.querySelector("[data-run-deck]") as HTMLElement
    expect(deck.contains(screen.getByRole("button", { name: "Build. Switch to Plan" }))).toBe(true)
  })

  it("flips modes with Shift+Tab when empty and when containing a draft", async () => {
    const user = userEvent.setup()
    const onInteractionModeChange = mock(() => {})
    render(
      <InputComposer
        interactionMode="code"
        onInteractionModeChange={onInteractionModeChange}
        onSubmit={() => {}}
      />,
    )

    const textarea = screen.getByLabelText("Message input")
    await user.click(textarea)
    await user.keyboard("{Shift>}{Tab}{/Shift}")
    expect(onInteractionModeChange).toHaveBeenCalledWith("plan")
    expect(document.activeElement).toBe(textarea)

    await user.type(textarea, "Keep this draft")
    await user.keyboard("{Shift>}{Tab}{/Shift}")
    expect(onInteractionModeChange).toHaveBeenCalledTimes(2)
    expect((textarea as HTMLTextAreaElement).value).toBe("Keep this draft")
  })

  it("does not flip modes on Shift+Tab when interactionModeDisabled is true", async () => {
    const user = userEvent.setup()
    const onInteractionModeChange = mock(() => {})
    render(
      <InputComposer
        interactionMode="code"
        interactionModeDisabled
        onInteractionModeChange={onInteractionModeChange}
        onSubmit={() => {}}
      />,
    )

    const textarea = screen.getByLabelText("Message input")
    await user.click(textarea)
    await user.type(textarea, "Draft message")
    await user.keyboard("{Shift>}{Tab}{/Shift}")
    expect(onInteractionModeChange).not.toHaveBeenCalled()
  })

  it("lets plain Tab move focus on, without touching the mode", async () => {
    const user = userEvent.setup()
    const onInteractionModeChange = mock(() => {})
    render(
      <InputComposer
        interactionMode="code"
        onInteractionModeChange={onInteractionModeChange}
        onSubmit={() => {}}
      />,
    )

    const textarea = screen.getByLabelText("Message input")
    await user.click(textarea)
    await user.type(textarea, "Draft message")
    await user.keyboard("{Tab}")
    expect(onInteractionModeChange).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(textarea)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Run deck
// ─────────────────────────────────────────────────────────────────────────────
describe("InputComposer — run deck", () => {
  it("keeps the textarea enabled and in the Tab order: the composer never collapses", () => {
    render(<InputComposer onSubmit={() => {}} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    expect(textarea.disabled).toBe(false)
    expect(textarea.tabIndex).toBe(0)
    expect(screen.queryByRole("button", { name: "Expand input bar" })).toBeNull()
  })

  it("puts + and the mode on the left, context and model on the right, then Send", () => {
    render(
      <InputComposer
        onSubmit={() => {}}
        interactionMode="code"
        onInteractionModeChange={() => {}}
        deck={<button type="button">Run chip</button>}
        deckEnd={<button type="button">Context</button>}
      />,
    )
    const deck = document.querySelector("[data-run-deck]") as HTMLElement
    const names = Array.from(deck.querySelectorAll("button")).map((b) => b.getAttribute("aria-label") ?? b.textContent)
    expect(names).toEqual(["Attach file", "Build. Switch to Plan", "Context", "Run chip", "Send message"])
  })

  it("hands the + control actions that start a mention at the caret", async () => {
    const onFileRefsNeeded = mock(() => {})
    let actions: { startToken: (t: "@" | "#") => void; setDraft: (t: string) => void } | null = null
    render(
      <InputComposer
        onSubmit={() => {}}
        onFileRefsNeeded={onFileRefsNeeded}
        renderPlus={(a) => { actions = a; return <button type="button">Add</button> }}
      />,
    )
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: "look at" } })
    textarea.setSelectionRange(7, 7)
    act(() => actions!.startToken("@"))
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
    expect(textarea.value).toBe("look at @")
    expect(onFileRefsNeeded).toHaveBeenCalled()
    expect(screen.queryByRole("button", { name: "Attach file" })).toBeNull()
  })

  it("replaces the draft for a side question", async () => {
    let actions: { setDraft: (t: string) => void } | null = null
    render(<InputComposer onSubmit={() => {}} renderPlus={(a) => { actions = a; return null }} />)
    act(() => actions!.setDraft("/btw "))
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    expect(textarea.value).toBe("/btw ")
  })

  it("opens the file picker from the + control's attach outside the native app", () => {
    let actions: { attach: (kind?: "photos" | "files") => void } | null = null
    render(<InputComposer onSubmit={() => {}} renderPlus={(a) => { actions = a; return null }} />)
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    const click = mock(() => {})
    input.click = click
    act(() => actions!.attach())
    act(() => actions!.attach("photos"))
    expect(click).toHaveBeenCalledTimes(2)
  })

  it("draws no border on the deck controls: only the composer field has one", () => {
    render(<InputComposer onSubmit={() => {}} interactionMode="code" onInteractionModeChange={() => {}} />)
    for (const name of ["Attach file", "Send message"]) {
      expect(screen.getByRole("button", { name }).className.split(" ")).not.toContain("border")
    }
    const pill = document.querySelector("[data-composer-pill]") as HTMLElement
    expect(pill.className.split(" ")).toContain("border")
  })

  it("marks focus with a neutral border step, not a Signal Blue glow", () => {
    // The composer keeps focus nearly all the time, so a blue ring was a
    // standing halo that muddied the warm border in dark mode.
    render(<InputComposer onSubmit={() => {}} />)
    const classes = (document.querySelector("[data-composer-pill]") as HTMLElement).className.split(" ")
    expect(classes).toContain("border-(--color-border)")
    expect(classes).toContain("focus-within:border-(--color-border-strong)")
    expect(classes.some((c) => c.startsWith("focus-within:ring"))).toBe(false)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Height reset after submit
// ─────────────────────────────────────────────────────────────────────────────
describe("InputComposer — height reset after submit", () => {
  function stubScrollHeight(textarea: HTMLTextAreaElement, height: number) {
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, get: () => height })
    return () => Object.defineProperty(textarea, "scrollHeight", { configurable: true, get: () => 0 })
  }

  it("clears multiline content after submit", async () => {
    const user = userEvent.setup()
    render(<InputComposer onSubmit={() => {}} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    const restore = stubScrollHeight(textarea, 72)
    await user.type(textarea, "line one\nline two\nline three")
    act(() => { fireEvent.input(textarea) })
    await user.keyboard("{Enter}")
    restore()
    // Verify the text was cleared after submit (the important behavior)
    expect(textarea.value).toBe("")
  })

  it("collapses the textarea immediately after sending multiline content on mobile", async () => {
    isMobile = true
    render(<InputComposer onSubmit={() => {}} />)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    Object.defineProperty(textarea, "scrollHeight", {
      configurable: true,
      get: () => textarea.value ? 60 : 24,
    })

    fireEvent.change(textarea, { target: { value: "line one\nline two" } })
    await act(async () => { await new Promise((resolve) => requestAnimationFrame(resolve)) })
    expect(textarea.style.height).toBe("60px")

    fireEvent.click(screen.getByRole("button", { name: "Send message" }))

    expect(textarea.value).toBe("")
    expect(textarea.style.height).toBe("auto")
  })

  it("expands the composer to fit a multiline snippet insertion", async () => {
    const user = userEvent.setup()
    render(
      <InputComposer
        onSubmit={() => {}}
        snippetCommands={[{ id: "long", label: "long", description: "" }]}
        onSnippetCommand={async () => "line one\nline two\nline three"}
      />,
    )
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    // Simulates what the browser reports once the multiline body is inserted.
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, get: () => 60 })
    await user.type(textarea, "#long")
    await user.keyboard("{Enter}")
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
    expect(textarea.value).toBe("line one\nline two\nline three")
    expect(textarea.style.height).toBe("60px")
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Paste (clipboard)
// ─────────────────────────────────────────────────────────────────────────────
describe("InputComposer — paste", () => {
  it("adds a pasted image file", () => {
    const caps: AgentCapabilities = { input: { vision: true, document_text: false, audio: false, video: false }, output: { text: true, image: false, audio: false } }
    render(<InputComposer onSubmit={() => {}} capabilities={caps} />)
    const textarea = screen.getByLabelText("Message input")
    const file = new File(["img"], "pasted.png", { type: "image/png" })
    fireEvent.paste(textarea, { clipboardData: { items: [{ kind: "file", type: "image/png", getAsFile: () => file }] } })
    expect(screen.getByRole("img", { name: "pasted.png" })).toBeTruthy()
  })

  it("handles null clipboardData items without crashing", () => {
    render(<InputComposer onSubmit={() => {}} />)
    fireEvent.paste(screen.getByLabelText("Message input"), { clipboardData: { items: null } })
    expect(screen.getByLabelText("Message input")).toBeTruthy()
  })
})
