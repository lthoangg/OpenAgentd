import { describe, it, expect, beforeEach, afterEach } from "bun:test"
import "@testing-library/jest-dom"
import { render, screen, cleanup } from "@testing-library/react"
import { AgentView } from "@/components/AgentView"
import { useAgentStore } from "@/stores/useAgentStore"
import { useDisplayPrefsStore } from "@/stores/useDisplayPrefsStore"
import type { ContentBlock } from "@/api/types"

beforeEach(() => {
  useAgentStore.setState({ sessionId: "test-session-123", parentSessionId: null })
  useDisplayPrefsStore.setState({ transcriptStyle: "detailed" })
})

afterEach(cleanup)

const prompt = (extra?: Record<string, unknown>): ContentBlock => ({
  id: "p1",
  type: "user",
  content: "/impeccable polish the header",
  ...(extra ? { extra } : {}),
  timestamp: new Date(),
})

describe("AgentView — a prompt that ran a skill", () => {
  it("shows the prompt as typed under the skill it ran", () => {
    render(<AgentView blocks={[prompt({ skill: { name: "hoangstack/build", arguments: "polish the header" } })]} currentBlocks={[]} isWorking={false} />)
    expect(screen.getByText("/impeccable polish the header")).toBeTruthy()
    const chip = document.querySelector("[data-skill-run]")
    expect(chip).toHaveTextContent("Skill")
    expect(chip).toHaveTextContent("hoangstack:build")
    // Still the user's own prompt: it can be edited and resent.
    expect(screen.getByRole("button", { name: "Copy prompt" })).toBeTruthy()
  })

  it("shows no chip on a prompt that ran none", () => {
    render(<AgentView blocks={[prompt()]} currentBlocks={[]} isWorking={false} />)
    expect(document.querySelector("[data-skill-run]")).toBeNull()
  })
})
