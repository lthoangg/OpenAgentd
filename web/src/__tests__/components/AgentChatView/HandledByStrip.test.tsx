import { describe, it, expect, afterEach, mock } from "bun:test"
import "@testing-library/jest-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, cleanup } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { HandledByStrip } from "@/components/AgentChatView/HandledByStrip"
import { queryKeys } from "@/queries/keys"

afterEach(cleanup)

const sender = { session_id: "app-session", workspace: "/r/app", title: "Orders API" }

function withClient(ui: React.ReactElement, parent?: { id: string; title: string }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  if (parent) client.setQueryData(queryKeys.session.sessions.detail(parent.id), { id: parent.id, title: parent.title })
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>
}

describe("HandledByStrip", () => {
  it("names the agent handling the session and opens its session", async () => {
    const onOpen = mock(() => {})
    render(<HandledByStrip sentFrom={sender} onOpenSession={onOpen} />)

    const strip = screen.getByRole("status")
    expect(strip).toHaveTextContent("Handled by the agent in app")
    expect(strip).toHaveTextContent("Orders API")
    await userEvent.setup().click(screen.getByRole("button", { name: "Open the session handling this, in app" }))
    expect(onOpen).toHaveBeenCalledWith("app-session", "/r/app")
  })

  it("shows nothing for a session the user started", () => {
    const { container } = render(<HandledByStrip sentFrom={null} onOpenSession={() => {}} />)
    expect(container.firstChild).toBeNull()
  })

  it("names the parent of a delegated session by its title and opens it", async () => {
    const onOpenParent = mock(() => {})
    render(withClient(
      <HandledByStrip sentFrom={null} parentSessionId="parent-1" onOpenSession={() => {}} onOpenParent={onOpenParent} />,
      { id: "parent-1", title: "Fix the flaky test" },
    ))

    expect(screen.getByRole("status")).toHaveTextContent("Started by Fix the flaky test")
    await userEvent.setup().click(screen.getByRole("button", { name: "Open the session that started this: Fix the flaky test" }))
    expect(onOpenParent).toHaveBeenCalledTimes(1)
  })

  it("still offers the way back before the parent's title is known", async () => {
    const onOpenParent = mock(() => {})
    render(withClient(<HandledByStrip sentFrom={null} parentSessionId="parent-2" onOpenSession={() => {}} onOpenParent={onOpenParent} />))

    await userEvent.setup().click(screen.getByRole("button", { name: "Open the session that started this" }))
    expect(onOpenParent).toHaveBeenCalledTimes(1)
  })

  it("says which workspace a session from another workspace came from, not just its parent", () => {
    render(withClient(<HandledByStrip sentFrom={sender} parentSessionId="app-session" onOpenSession={() => {}} onOpenParent={() => {}} />))

    expect(screen.getAllByRole("status")).toHaveLength(1)
    expect(screen.getByRole("status")).toHaveTextContent("Handled by the agent in app")
  })
})
