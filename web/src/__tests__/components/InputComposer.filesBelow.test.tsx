import { describe, it, expect, afterEach } from "bun:test"
import { render, screen, cleanup } from "@testing-library/react"
import { InputComposer, type InputComposerProps } from "@/components/InputComposer"
import { renderComposer } from "@/__tests__/helpers/comp-am/composer"

afterEach(cleanup)

// Helper to check if node `a` precedes node `b` in DOM order
function precedes(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
}

// Helper to find the file preview wrapper by walking up from a text node
function findPreviewWrapper(textElement: HTMLElement): HTMLElement | null {
  let current: HTMLElement | null = textElement
  while (current) {
    const className = current.className
    if (typeof className === "string" && (className.includes("flex-nowrap") || className.includes("mt-3") || className.includes("mb-3"))) {
      return current
    }
    current = current.parentElement
  }
  return null
}

// Helper to find the input pill wrapper (the one with the relative class that contains the input container)
function findInputPillWrapper(): HTMLElement | null {
  const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
  if (!textarea) return null
  // Walk up: textarea → input container (flex div) → input pill wrapper (relative div)
  return textarea.parentElement?.parentElement ?? null
}

/** Renders the composer with `props` and uploads `files` through its hidden file input. */
async function uploadInto(props: Partial<InputComposerProps>, files: File | File[]) {
  const { user } = renderComposer(props)
  await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, files)
}

/** Whether `el` or one of its ancestors carries `cls`. */
function hasAncestorClass(el: HTMLElement, cls: string): boolean {
  for (let current: HTMLElement | null = el; current; current = current.parentElement) {
    if (typeof current.className === "string" && current.className.includes(cls)) return true
  }
  return false
}

describe("InputComposer.filesBelow", () => {
  it("renders file preview above input by default (filesBelow=false)", async () => {
    await uploadInto({}, new File(["test content"], "notes.txt", { type: "text/plain" }))

    // Wait for file to appear
    const fileText = await screen.findByText("notes.txt")
    const previewWrapper = findPreviewWrapper(fileText)
    const inputPillWrapper = findInputPillWrapper()

    expect(previewWrapper).toBeTruthy()
    expect(inputPillWrapper).toBeTruthy()
    // Preview should precede input pill wrapper in DOM order
    expect(precedes(previewWrapper!, inputPillWrapper!)).toBe(true)
  })

  it("renders file preview below input when filesBelow={true}", async () => {
    await uploadInto({ filesBelow: true }, new File(["test content"], "notes.txt", { type: "text/plain" }))

    // Wait for file to appear
    const fileText = await screen.findByText("notes.txt")
    const previewWrapper = findPreviewWrapper(fileText)
    const inputPillWrapper = findInputPillWrapper()

    expect(previewWrapper).toBeTruthy()
    expect(inputPillWrapper).toBeTruthy()
    // Preview should follow input pill wrapper in DOM order
    expect(precedes(inputPillWrapper!, previewWrapper!)).toBe(true)
  })

  it("applies mb-3 margin class when filesBelow={false}", async () => {
    await uploadInto({ filesBelow: false }, new File(["test content"], "notes.txt", { type: "text/plain" }))

    const fileText = await screen.findByText("notes.txt")
    expect(hasAncestorClass(fileText, "mb-3")).toBe(true)
  })

  it("applies mt-3 margin class when filesBelow={true}", async () => {
    await uploadInto({ filesBelow: true }, new File(["test content"], "notes.txt", { type: "text/plain" }))

    const fileText = await screen.findByText("notes.txt")
    expect(hasAncestorClass(fileText, "mt-3")).toBe(true)
  })

  it("renders previews row with flex-nowrap and w-max classes", async () => {
    const file1 = new File(["content1"], "file1.txt", { type: "text/plain" })
    const file2 = new File(["content2"], "file2.txt", { type: "text/plain" })
    await uploadInto({}, [file1, file2])

    // Find the inner row by looking for the element with flex-nowrap
    await screen.findByText("file1.txt")
    let rowElement: HTMLElement | null = null
    const allDivs = document.querySelectorAll("div")
    for (const div of allDivs) {
      const className = div.className
      if (typeof className === "string" && className.includes("flex-nowrap") && className.includes("w-max")) {
        rowElement = div
        break
      }
    }

    expect(rowElement).toBeTruthy()
    expect(rowElement!.className).toContain("flex-nowrap")
    expect(rowElement!.className).toContain("w-max")
  })

  it("wraps previews in a horizontally scrollable container", async () => {
    await uploadInto({}, new File(["test"], "test.txt", { type: "text/plain" }))

    await screen.findByText("test.txt")
    let scrollContainer: HTMLElement | null = null
    const allDivs = document.querySelectorAll("div")
    for (const div of allDivs) {
      const className = div.className
      if (typeof className === "string" && className.includes("overflow-x-auto")) {
        scrollContainer = div
        break
      }
    }

    expect(scrollContainer).toBeTruthy()
    expect(scrollContainer!.className).toContain("overflow-x-auto")
  })

  it("wraps each preview item in shrink-0 container", async () => {
    const files = [
      new File(["1"], "file1.txt", { type: "text/plain" }),
      new File(["2"], "file2.txt", { type: "text/plain" }),
      new File(["3"], "file3.txt", { type: "text/plain" }),
    ]
    await uploadInto({}, files)

    await screen.findByText("file1.txt")
    const shrinkWrappers = document.querySelectorAll("div[class*='shrink-0']")
    // Count shrink-0 wrappers that are direct parents of FileCard or ImageAttachment
    let count = 0
    for (const wrapper of shrinkWrappers) {
      const child = wrapper.firstElementChild
      if (child && (child.className.includes("group") || child.tagName === "IMG")) {
        count++
      }
    }
    expect(count).toBe(3)
  })

  it("renders the message input", () => {
    const onSubmit = () => {}
    render(<InputComposer onSubmit={onSubmit} />)

    const textarea = screen.getByLabelText("Message input")
    expect(textarea).toBeTruthy()
  })

  it("maintains DOM order: input → preview when filesBelow={true}", async () => {
    await uploadInto({ filesBelow: true }, new File(["test"], "test.txt", { type: "text/plain" }))

    const fileText = await screen.findByText("test.txt")
    const previewWrapper = findPreviewWrapper(fileText)
    const textarea = screen.getByLabelText("Message input") as HTMLTextAreaElement
    const inputContainer = textarea.parentElement
    const inputPillWrapper = findInputPillWrapper()

    expect(previewWrapper).toBeTruthy()
    expect(inputContainer).toBeTruthy()
    expect(inputPillWrapper).toBeTruthy()

    // Order: input pill wrapper → preview
    expect(precedes(inputPillWrapper!, previewWrapper!)).toBe(true)
  })
})
