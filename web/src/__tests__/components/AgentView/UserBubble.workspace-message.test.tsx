import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test"
import "@testing-library/jest-dom"
import { render, screen, cleanup } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { AgentView } from "@/components/AgentView"
import { useAgentStore } from "@/stores/useAgentStore"
import { useDisplayPrefsStore } from "@/stores/useDisplayPrefsStore"
import type { ContentBlock } from "@/api/types"

beforeEach(() => {
  useAgentStore.setState({ sessionId: "test-session-123", parentSessionId: null })
  useDisplayPrefsStore.setState({ transcriptStyle: "detailed" })
})

afterEach(cleanup)

const request: ContentBlock = {
  id: "req-1",
  type: "user",
  content: "Create the orders queue.",
  extra: { sent_from: { session_id: "app-session", workspace: "/r/app", workspace_name: "app", session_title: "Orders service", reply: true, hops: 1 } },
  timestamp: new Date(),
}

const reply = (status: string): ContentBlock => ({
  id: `reply-${status}`,
  type: "user",
  content: "Queue URL is sqs://orders.",
  extra: { from_agent: "infra", reply_from: { session_id: "infra-session", workspace: "/r/infra", workspace_name: "infra", status } },
  timestamp: new Date(),
})

describe("AgentView — workspace messages", () => {
  it("shows where a prompt came from and opens the sending session", async () => {
    const onOpenSession = mock(() => {})
    render(<AgentView blocks={[request]} currentBlocks={[]} isWorking={false} onOpenSession={onOpenSession} />)

    expect(screen.getByText("Create the orders queue.")).toBeTruthy()
    const chip = screen.getByRole("button", { name: "Open the sending session in app" })
    expect(chip).toHaveTextContent("From")
    expect(chip).toHaveTextContent("· Orders service")
    expect(chip.className).toContain("pointer-coarse:min-h-9")
    await userEvent.setup().click(chip)
    expect(onOpenSession).toHaveBeenCalledWith("app-session", "/r/app")
    // Another agent's prompt is not the user's to rewind or resend; it is still copyable.
    expect(screen.queryByRole("button", { name: "Edit prompt" })).toBeNull()
    expect(screen.getByRole("button", { name: "Copy prompt" })).toBeTruthy()
  })

  it("offers no Retry on a failed turn another agent started", () => {
    const own: ContentBlock = { id: "own", type: "user", content: "Create the orders queue.", timestamp: new Date() }
    const failed = (prompt: ContentBlock) => <AgentView blocks={[prompt]} currentBlocks={[]} isWorking={false} isError lastError="Provider unavailable" onRetry={() => {}} />
    // Control: the user's own failed prompt offers it.
    const { unmount } = render(failed(own))
    expect(screen.getByRole("button", { name: /Retry/ })).toBeTruthy()
    unmount()
    render(failed(request))
    expect(screen.getByText("Provider unavailable")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull()
  })

  it("draws the prompt's Edit and Copy 28px on a phone, like the answer's footer, keeping a 36px hit area", () => {
    const own: ContentBlock = { id: "own", type: "user", content: "Create the orders queue.", timestamp: new Date() }
    render(<AgentView blocks={[own]} currentBlocks={[]} isWorking={false} />)
    for (const name of ["Edit prompt", "Copy prompt"]) {
      const button = screen.getByRole("button", { name })
      // The shared Button; the phone size sets its own floor so the touch floor keeps it 28px.
      expect(button.getAttribute("data-slot")).toBe("button")
      const classes = button.className.split(/\s+/)
      expect(classes).toContain("max-md:pointer-coarse:size-7")
      expect(classes).toContain("max-md:pointer-coarse:min-h-7!")
      expect(classes).toContain("max-md:pointer-coarse:min-w-7!")
      expect(classes).toContain("touch-hit")
      expect(classes).toContain("relative")
    }
  })

  it("renders the chip as plain text without a navigation handler", () => {
    const { container } = render(<AgentView blocks={[request]} currentBlocks={[]} isWorking={false} />)
    expect(screen.queryByRole("button", { name: /Open the sending session/ })).toBeNull()
    expect(container.querySelector("span[data-sent-from]")).toBeTruthy()
  })

  it("labels a reply and links to the replying session", async () => {
    const onOpenSession = mock(() => {})
    render(<AgentView blocks={[reply("completed")]} currentBlocks={[]} isWorking={false} onOpenSession={onOpenSession} />)

    expect(screen.getByText("Reply")).toBeTruthy()
    expect(screen.queryByText("Report from")).toBeNull()
    await userEvent.setup().click(screen.getByRole("button", { name: "Open infra's session" }))
    expect(onOpenSession).toHaveBeenCalledWith("infra-session", "/r/infra")
  })

  it("keeps a linked reply to one line: no fold, the sender's session holds it", () => {
    render(<AgentView blocks={[reply("completed")]} currentBlocks={[]} isWorking={false} onOpenSession={() => {}} />)

    expect(screen.queryByText("Queue URL is sqs://orders.")).toBeNull()
    expect(screen.queryByRole("button", { name: /Expand reply/ })).toBeNull()
    expect(screen.getByRole("button", { name: "Copy reply" })).toBeTruthy()
  })

  it("folds a reply it cannot link, as before", async () => {
    render(<AgentView blocks={[reply("completed")]} currentBlocks={[]} isWorking={false} />)

    await userEvent.setup().click(screen.getByRole("button", { name: "Expand reply from infra" }))
    expect(screen.getByText("Queue URL is sqs://orders.")).toBeTruthy()
  })

  it("marks a failure notice", () => {
    render(<AgentView blocks={[reply("error")]} currentBlocks={[]} isWorking={false} />)
    expect(screen.getByText("Update · failed")).toBeTruthy()
    expect(screen.getByText("infra")).toBeTruthy()
  })

  it("shows both directions in the reader transcript too: the request's chip and the folded reply's sender", async () => {
    useDisplayPrefsStore.setState({ transcriptStyle: "reader" })
    const onOpenSession = mock(() => {})
    const answer: ContentBlock = { id: "a1", type: "text", content: "Working on it.", timestamp: new Date() }
    render(<AgentView blocks={[request, answer, reply("completed")]} currentBlocks={[]} isWorking={false} onOpenSession={onOpenSession} />)

    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Open the sending session in app" }))
    expect(onOpenSession).toHaveBeenLastCalledWith("app-session", "/r/app")
    // Reader mode folds a reply with the turn's other work: opening the fold shows it.
    await user.click(screen.getByRole("button", { name: /report/ }))
    await user.click(screen.getByRole("button", { name: "Open infra's session" }))
    expect(onOpenSession).toHaveBeenLastCalledWith("infra-session", "/r/infra")
  })
})

describe("AgentView — work a parent session handed to a delegated session", () => {
  const fromParent: ContentBlock = {
    id: "from-parent",
    type: "user",
    content: "Find the flaky test.",
    extra: { sent_from: { session_id: "parent-session", workspace: "/r/app", workspace_name: "app", session_title: "Fix CI", reply: true } },
    timestamp: new Date(),
  }

  it("chips the row with its sender, opens the parent in its workspace, and offers no Edit", async () => {
    useAgentStore.setState({ parentSessionId: "parent-session" })
    const onOpenSession = mock(() => {})
    render(<AgentView blocks={[fromParent]} currentBlocks={[]} isWorking={false} onOpenSession={onOpenSession} />)

    expect(screen.getByText("Find the flaky test.")).toBeTruthy()
    const chip = screen.getByRole("button", { name: "Open the sending session in app" })
    expect(chip).toHaveTextContent("· Fix CI")
    await userEvent.setup().click(chip)
    expect(onOpenSession).toHaveBeenCalledWith("parent-session", "/r/app")
    expect(screen.queryByRole("button", { name: "Edit prompt" })).toBeNull()
    // No legacy lead chip beside it.
    expect(screen.queryByRole("button", { name: "Open the parent agent" })).toBeNull()
  })

  it("lets the user rewind and resend their own prompt in a delegated session", () => {
    useAgentStore.setState({ parentSessionId: "parent-session" })
    const own: ContentBlock = { id: "own", type: "user", content: "Try the other test too.", timestamp: new Date() }
    render(<AgentView blocks={[fromParent, own]} currentBlocks={[]} isWorking={false} onOpenSession={() => {}} />)
    // One Edit: the user's own prompt; the parent's is not theirs to rewind.
    expect(screen.getAllByRole("button", { name: /Edit prompt/ })).toHaveLength(1)
  })
})

describe("AgentView — old sessions: the lead's messages in a subagent", () => {
  const answer: ContentBlock = { id: "ans", type: "text", content: "On it.", timestamp: new Date() }
  const tagged: ContentBlock = {
    id: "lead-1",
    type: "user",
    content: "[Task from Lead]: Find the flaky test.",
    extra: { from_lead: { session_id: "lead-session" } },
    timestamp: new Date(),
  }
  const untagged: ContentBlock = {
    id: "lead-2",
    type: "user",
    content: "[Lead]: Also check CI.",
    timestamp: new Date(),
  }

  it("chips a tagged row, opens the main agent, drops the prefix and offers no Edit", async () => {
    const onOpenSession = mock(() => {})
    render(<AgentView blocks={[tagged, answer]} currentBlocks={[]} isWorking={false} onOpenSession={onOpenSession} />)

    expect(screen.getByText("Find the flaky test.")).toBeTruthy()
    expect(screen.queryByText(/Task from Lead/)).toBeNull()
    const chip = screen.getByRole("button", { name: "Open the parent agent" })
    expect(chip).toHaveTextContent("From the parent agent")
    expect(chip.className).toContain("pointer-coarse:min-h-9")
    await userEvent.setup().click(chip)
    expect(onOpenSession).toHaveBeenCalledWith("lead-session", "")
    // The main agent's prompt is not the user's to rewind, from its row or the answer's footer.
    expect(screen.queryByRole("button", { name: /Edit prompt/ })).toBeNull()
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull()
    // It is still copyable.
    expect(screen.getByRole("button", { name: "Copy prompt" })).toBeTruthy()
  })

  it("keeps Edit prompt on a user's own prompt, once (control for the lead case)", () => {
    const own: ContentBlock = { id: "own", type: "user", content: "Do it.", timestamp: new Date() }
    render(<AgentView blocks={[own, answer]} currentBlocks={[]} isWorking={false} onOpenSession={() => {}} />)
    expect(screen.getAllByRole("button", { name: /Edit prompt/ })).toHaveLength(1)
  })

  it("recognises an older untagged `[Lead]: ` row while the session has a parent", async () => {
    useAgentStore.setState({ parentSessionId: "parent-session" })
    const onOpenSession = mock(() => {})
    render(<AgentView blocks={[untagged]} currentBlocks={[]} isWorking={false} onOpenSession={onOpenSession} />)

    expect(screen.getByText("Also check CI.")).toBeTruthy()
    expect(screen.queryByText(/\[Lead\]/)).toBeNull()
    await userEvent.setup().click(screen.getByRole("button", { name: "Open the parent agent" }))
    expect(onOpenSession).toHaveBeenCalledWith("parent-session", "")
    expect(screen.queryByRole("button", { name: "Edit prompt" })).toBeNull()
  })

  it("leaves a `[Lead]: ` prefix alone in a session with no parent", () => {
    render(<AgentView blocks={[untagged]} currentBlocks={[]} isWorking={false} onOpenSession={() => {}} />)

    expect(screen.getByText("[Lead]: Also check CI.")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Open the parent agent" })).toBeNull()
  })

  it("renders the chip as plain text without a navigation handler", () => {
    const { container } = render(<AgentView blocks={[tagged]} currentBlocks={[]} isWorking={false} />)

    expect(screen.queryByRole("button", { name: "Open the parent agent" })).toBeNull()
    const chip = container.querySelector("span[data-from-lead]")
    // "lead" is this codebase's word; the screen says who sent it.
    expect(chip).toHaveTextContent("From the parent agent")
  })

  it("keeps the lead's row right-aligned like a prompt", () => {
    const { container } = render(<AgentView blocks={[tagged]} currentBlocks={[]} isWorking={false} />)
    expect(container.querySelector("[data-user-bubble]")?.className).toContain("justify-end")
  })
})
