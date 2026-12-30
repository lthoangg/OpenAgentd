/**
 * The queued-message machine (``stores/useAgentStore/queued-message-state.ts``):
 * its table, and the store refusing a second remove while one is out.
 *
 * Mocks the API client through ./async-fixture; see there for why.
 */
import { describe, it, expect, beforeEach } from "bun:test"
import { mockCancelQueuedAgentMessage, resetAsyncStore } from "./async-fixture"
import { useAgentStore } from "@/stores/useAgentStore"
import { IllegalTransition } from "@/utils/machine"
import { NO_FAILURES, failureOf } from '@/stores/useAgentStore/failure-state'
import {
  NO_QUEUED_CHANGES,
  QUEUED,
  isCancelling,
  markQueuedRead,
  queuedMessageMachine,
  queuedMessageOf,
} from "@/stores/useAgentStore/queued-message-state"

beforeEach(() => {
  resetAsyncStore()
  useAgentStore.setState({ queuedCancels: NO_QUEUED_CHANGES })
})

const queuedMessage = (id: string) => ({ id, sessionId: "s1", content: id })

describe("queued message machine", () => {
  it("lists exactly these moves", () => {
    expect(queuedMessageMachine.moves()).toEqual([
      ["queued", "cancel"],
      ["queued", "discard"],
      ["queued", "read"],
      ["cancelling", "cancelled"],
      ["cancelling", "read"],
      ["cancelling", "cancel_failed"],
      ["cancelled", "read"],
      ["sent", "cancelled"],
      ["sent", "cancel_failed"],
      ["sent", "read"],
    ])
  })

  it("queued → cancelling → cancelled", () => {
    const cancelling = queuedMessageMachine.transition(QUEUED, { type: "cancel" })
    expect(cancelling.kind).toBe("cancelling")
    expect(queuedMessageMachine.transition(cancelling, { type: "cancelled" }).kind).toBe("cancelled")
  })

  it("a message read while its cancel is out is sent, and a late cancelled reply does not undo that", () => {
    const sent = queuedMessageMachine.transition({ kind: "cancelling" }, { type: "read" })
    expect(sent.kind).toBe("sent")
    expect(queuedMessageMachine.transition(sent, { type: "cancelled" })).toBe(sent)
  })

  it("a failed cancel leaves the message queued", () => {
    expect(queuedMessageMachine.transition({ kind: "cancelling" }, { type: "cancel_failed" })).toEqual(QUEUED)
  })

  it("refuses a second cancel while one is out", () => {
    const cancelling = queuedMessageMachine.transition(QUEUED, { type: "cancel" })
    expect(queuedMessageMachine.can(cancelling, { type: "cancel" })).toBe(false)
    expect(() => queuedMessageMachine.transition(cancelling, { type: "cancel" })).toThrow(IllegalTransition)
  })
})

describe("removePendingMessage", () => {
  it("is cancelling from the click until the server answers", async () => {
    let answer!: (cancelled: boolean) => void
    mockCancelQueuedAgentMessage.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    useAgentStore.setState({ _pendingMessages: [queuedMessage("q1")] })

    const removing = useAgentStore.getState().removePendingMessage("q1")
    expect(isCancelling(useAgentStore.getState(), "q1")).toBe(true)
    // The chip stays until the server answers.
    expect(useAgentStore.getState()._pendingMessages).toHaveLength(1)

    answer(true)
    expect(await removing).toBe("cancelled")
    expect(useAgentStore.getState().queuedCancels).toEqual({})
    expect(useAgentStore.getState()._pendingMessages).toHaveLength(0)
  })

  it("sends one cancel for a remove, a call-off and a second click on the same message", async () => {
    let answer!: (cancelled: boolean) => void
    mockCancelQueuedAgentMessage.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    useAgentStore.setState({ _pendingMessages: [queuedMessage("q1")] })

    const first = useAgentStore.getState().removePendingMessage("q1")
    expect(await useAgentStore.getState().removePendingMessage("q1")).toBe("failed")
    expect(await useAgentStore.getState().removePendingMessage("q1")).toBe("failed")
    expect(mockCancelQueuedAgentMessage).toHaveBeenCalledTimes(1)

    answer(true)
    expect(await first).toBe("cancelled")
  })

  it("answers sent when the agent read the message first", async () => {
    mockCancelQueuedAgentMessage.mockImplementation(async () => false)
    useAgentStore.setState({ _pendingMessages: [queuedMessage("q1")] })
    expect(await useAgentStore.getState().removePendingMessage("q1")).toBe("sent")
    expect(useAgentStore.getState().queuedCancels).toEqual({})
  })

  it("answers sent, not cancelled, when the stream spliced the message in while the cancel was out", async () => {
    let answer!: (cancelled: boolean) => void
    mockCancelQueuedAgentMessage.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    useAgentStore.setState({ _pendingMessages: [queuedMessage("q1")] })

    const removing = useAgentStore.getState().removePendingMessage("q1")
    useAgentStore.setState((draft) => {
      markQueuedRead(draft, ["q1"])
      draft._pendingMessages = draft._pendingMessages.filter((m) => m.id !== "q1")
    })
    expect(queuedMessageOf(useAgentStore.getState(), "q1").kind).toBe("sent")

    answer(true)
    expect(await removing).toBe("sent")
  })

  it("a failed cancel leaves it queued and Remove usable again", async () => {
    mockCancelQueuedAgentMessage.mockImplementation(async () => { throw new Error("offline") })
    useAgentStore.setState({ _pendingMessages: [queuedMessage("q1")] })

    expect(await useAgentStore.getState().removePendingMessage("q1")).toBe("failed")
    expect(isCancelling(useAgentStore.getState(), "q1")).toBe(false)
    expect(useAgentStore.getState()._pendingMessages).toHaveLength(1)

    mockCancelQueuedAgentMessage.mockImplementation(async () => true)
    expect(await useAgentStore.getState().removePendingMessage("q1")).toBe("cancelled")
  })

  it("a cancel that fails after the stream took the message in is sent, with no error", async () => {
    let fail!: (e: unknown) => void
    mockCancelQueuedAgentMessage.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject }))
    useAgentStore.setState({ _pendingMessages: [queuedMessage("q1")], failureSlots: NO_FAILURES })

    const removing = useAgentStore.getState().removePendingMessage("q1")
    useAgentStore.setState((draft) => { markQueuedRead(draft, ["q1"]) })
    fail(new Error("offline"))
    expect(await removing).toBe("sent")
    expect(failureOf(useAgentStore.getState(), 'queue')).toBeNull()
  })

  it("forgets every message's state when another session opens", async () => {
    mockCancelQueuedAgentMessage.mockImplementation(async () => true)
    useAgentStore.setState({ sessionId: "s1", _pendingMessages: [queuedMessage("q1")] })
    let answer!: (cancelled: boolean) => void
    mockCancelQueuedAgentMessage.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    const removing = useAgentStore.getState().removePendingMessage("q1")
    expect(isCancelling(useAgentStore.getState(), "q1")).toBe(true)
    useAgentStore.getState().beginResolvedSession("s2", { workspace: "/w" })
    expect(useAgentStore.getState().queuedCancels).toEqual({})
    answer(true)
    // Its text is the caller's to keep: the server no longer has it.
    expect(await removing).toBe("cancelled")
  })
})
