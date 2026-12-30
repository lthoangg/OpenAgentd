/**
 * The composer clears optimistically the moment a message is submitted. When
 * the send turns out to have failed, the caller restores what was cleared —
 * otherwise the text and its attachments are gone for good.
 */
import { describe, it, expect, afterEach, mock } from "bun:test"
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react"
import { createRef, StrictMode, useEffect, useRef } from "react"
import { InputComposer, type InputComposerHandle } from "@/components/InputComposer"

mock.module("lucide-react", () => new Proxy({}, { get: () => () => null }))

afterEach(cleanup)

function setup() {
  const ref = createRef<InputComposerHandle>()
  const submissions: { content: string; files?: File[] }[] = []
  render(
    <InputComposer
      ref={ref}
      onSubmit={(content, files) => { submissions.push({ content, files }) }}
    />,
  )
  return { ref, submissions }
}

function textarea(): HTMLTextAreaElement {
  return screen.getByLabelText("Message input") as HTMLTextAreaElement
}

function type(text: string) {
  fireEvent.change(textarea(), { target: { value: text } })
}

function submit() {
  fireEvent.keyDown(textarea(), { key: "Enter" })
}

function dropFile(file: File) {
  const pill = textarea().closest("div")!.parentElement!.parentElement!
  fireEvent.drop(pill, { dataTransfer: { types: ["Files"], files: [file] } })
}

describe("InputComposer draft restore after a failed send", () => {
  it("clears the composer on submit", () => {
    setup()
    type("hello team")

    submit()

    expect(textarea().value).toBe("")
  })

  it("puts the text back when the send is reported as failed", () => {
    const { ref } = setup()
    type("hello team")
    submit()

    act(() => ref.current!.restoreLastSubmission())

    expect(textarea().value).toBe("hello team")
  })

  it("puts the attachments back when the send is reported as failed", () => {
    const { ref } = setup()
    dropFile(new File(["hi"], "notes.md", { type: "text/markdown" }))
    type("look at this")
    submit()
    expect(screen.queryByText("notes.md")).toBeNull()

    act(() => ref.current!.restoreLastSubmission())

    expect(screen.getByText("notes.md")).not.toBeNull()
  })

  it("does not clobber a draft the user already started typing", () => {
    const { ref } = setup()
    type("first message")
    submit()
    type("second message")

    act(() => ref.current!.restoreLastSubmission())

    expect(textarea().value).toBe("second message")
  })

  it("restores at most once per submission", () => {
    const { ref } = setup()
    type("hello team")
    submit()

    act(() => ref.current!.restoreLastSubmission())
    type("")
    act(() => ref.current!.restoreLastSubmission())

    expect(textarea().value).toBe("")
  })

  it("does nothing when there is no submission to restore", () => {
    const { ref } = setup()

    act(() => ref.current!.restoreLastSubmission())

    expect(textarea().value).toBe("")
  })
})

describe("InputComposer drafts keep their @file mentions", () => {
  it("reports them with the text, and sends the files of a restored draft", () => {
    const ref = createRef<InputComposerHandle>()
    const drafts: Array<[string, readonly string[]]> = []
    const sent: Array<string[] | undefined> = []
    render(
      <InputComposer
        ref={ref}
        onValueChange={(value, mentions) => { drafts.push([value, mentions]) }}
        onSubmit={(_content, _files, mentions) => { sent.push(mentions) }}
      />,
    )
    act(() => ref.current!.appendValue("read @src/a.ts ", { mentions: ["src/a.ts"] }))
    expect(drafts.at(-1)).toEqual(["read @src/a.ts ", ["src/a.ts"]])

    act(() => ref.current!.setValue(""))
    expect(drafts.at(-1)).toEqual(["", []])
    act(() => ref.current!.setValue("read @src/a.ts ", { mentions: ["src/a.ts"] }))
    submit()
    expect(sent).toEqual([["src/a.ts"]])
  })

  it("keeps the mentions of a draft restored while the box is mounting", () => {
    const sent: Array<string[] | undefined> = []
    function Chat() {
      const ref = useRef<InputComposerHandle>(null)
      const restored = useRef(false)
      useEffect(() => {
        if (restored.current) return
        restored.current = true
        ref.current!.setValue("read @src/a.ts ", { mentions: ["src/a.ts"] })
      }, [])
      return <InputComposer ref={ref} onSubmit={(_content, _files, mentions) => { sent.push(mentions) }} />
    }
    render(<StrictMode><Chat /></StrictMode>)
    submit()
    expect(sent).toEqual([["src/a.ts"]])
  })

  it("does not carry a mention over to text set without it", () => {
    const ref = createRef<InputComposerHandle>()
    const sent: Array<string[] | undefined> = []
    render(<InputComposer ref={ref} onSubmit={(_content, _files, mentions) => { sent.push(mentions) }} />)
    act(() => ref.current!.appendValue("@src/a.ts ", { mentions: ["src/a.ts"] }))
    act(() => ref.current!.setValue("typed @src/a.ts"))
    submit()
    expect(sent).toEqual([undefined])
  })
})
