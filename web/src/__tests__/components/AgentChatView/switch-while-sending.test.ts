/**
 * Send and Stop belong to the session they were pressed in: opening another
 * one while the server has not answered changes neither where they go nor
 * what the other session shows. Runs the real store over a stubbed server.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'

mock.module('@/lib/haptics', () => ({ haptic: mock(() => {}), outcomeHapticFeedback: mock(() => {}) }))

type Answer = { status: string; session_id: string; message_id?: string }
interface Post { message: string | null; sessionId: string | null; interrupt: boolean; model: string | null | undefined; answer: (a: Answer) => void; fail: (e: Error) => void }
const posts: Post[] = []
const postAgentChat = mock((...args: unknown[]) => new Promise<Answer>((answer, fail) => {
  const [message, sessionId, interrupt, , , model] = args as [string | null, string | null, boolean, string, unknown, string | null]
  posts.push({ message, sessionId, interrupt, model, answer, fail })
}))
const cancels: Array<(cancelled: boolean) => void> = []
const cancelQueuedMessage = mock(() => new Promise<boolean>((resolve) => { cancels.push(resolve) }))
const realClient = { ...(await import('@/api/client')) }
mock.module('@/api/client', () => ({ ...realClient, postAgentChat, cancelQueuedMessage, pauseSessionGoal: async () => {} }))

const { useAgentStore } = await import('@/stores/useAgentStore')
const { useToastStore } = await import('@/stores/useToastStore')
const { runOf, isRunLive } = await import('@/stores/useAgentStore/run-state')
const { failureOf } = await import('@/stores/useAgentStore/failure-state')
const { deliverFromComposer, stopTurn, pushStoppedToast, sendHeldNow, takeHeldForComposer } = await import('@/components/AgentChatView/heldMessages')
const { composerHandle } = await import('@/__tests__/helpers/chatview/composer-handle')

const INITIAL = useAgentStore.getState()
const store = () => useAgentStore.getState()
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const connectStream = mock(() => new AbortController())
const loadSession = mock(async () => {})

/** What the composer on screen was given back. */
let returned: string[] = []
const composer = composerHandle({
  appendValue: (text) => { returned.push(text) },
  restoreLastSubmission: () => { returned.push('last submission') },
})

const open = (id: string | null) => {
  if (id === null) store().newSession()
  store().beginResolvedSession(id, { workspace: '/repo' })
}
const running = () => useAgentStore.setState({ sessionRun: runOf(true) })
const queue = (id: string, sessionId: string, content: string) =>
  useAgentStore.setState({ _pendingMessages: [{ id, sessionId, content, submittedAt: 1, heldUntilTurnEnd: true }] })

beforeEach(() => {
  posts.length = 0
  cancels.length = 0
  returned = []
  connectStream.mockClear()
  loadSession.mockClear()
  useToastStore.setState({ toasts: [] })
  useAgentStore.setState({ ...INITIAL, leadName: 'lead', connectStream, loadSession } as never, true)
  open('A')
})
afterEach(() => { useAgentStore.setState(INITIAL, true) })

describe('sending, then opening another session', () => {
  it('leaves the session on screen alone when the answer arrives', async () => {
    const sent = deliverFromComposer('/repo', composer, { content: 'for A' })
    open('B')
    posts[0].answer({ status: 'accepted', session_id: 'A', message_id: 'm1' })
    await sent

    expect(store().sessionId).toBe('B')
    expect(isRunLive(store().sessionRun)).toBe(false)
    expect(store().agentStreams.lead.currentBlocks).toEqual([])
    expect(connectStream).not.toHaveBeenCalled()
    void deliverFromComposer('/repo', composer, { content: 'for B' })
    expect(posts[1].sessionId).toBe('B')
  })

  it('leaves it alone when a steer is queued', async () => {
    running()
    const sent = deliverFromComposer('/repo', composer, { content: 'steer A' })
    open('B')
    posts[0].answer({ status: 'queued', session_id: 'A', message_id: 'm1' })
    await sent
    expect(store().sessionId).toBe('B')
    expect(store()._pendingMessages).toEqual([])
  })

  it('keeps a message that failed for the session it was written in', async () => {
    const file = new File(['x'], 'a.png')
    const sent = deliverFromComposer('/repo', composer, { content: 'for A', files: [file], mentions: ['a.ts'] })
    open('B')
    posts[0].fail(new Error('offline'))
    await sent

    expect(returned).toEqual([])
    expect(failureOf(store(), 'send')).toBeNull()
    expect(takeHeldForComposer('B')).toEqual([])
    expect(takeHeldForComposer('A')).toEqual([{ content: 'for A', files: [file], mentions: ['a.ts'] }])
    expect(useToastStore.getState().toasts).toHaveLength(1)
  })

  it('reads the session again when it was left and opened again meanwhile', async () => {
    const sent = deliverFromComposer('/repo', composer, { content: 'for A' })
    open('B')
    open('A')
    posts[0].answer({ status: 'accepted', session_id: 'A', message_id: 'm1' })
    await sent
    expect(loadSession).toHaveBeenCalledWith('A', '/repo')
  })

  it('does not take a new chat over', async () => {
    open(null)
    const sent = deliverFromComposer('/repo', composer, { content: 'new' })
    open('B')
    posts[0].answer({ status: 'accepted', session_id: 'N', message_id: 'm1' })
    await sent
    expect(store().sessionId).toBe('B')
  })
})

describe('Stop, then opening another session', () => {
  it('Stop & send goes to the session it was pressed in, with its model', async () => {
    running()
    useAgentStore.setState({ sessionModel: 'p:a' })
    const sent = deliverFromComposer('/repo', composer, { content: 'instead' }, 'interrupt')
    await flush()
    expect(posts[0]).toMatchObject({ sessionId: 'A', interrupt: true })
    open('B')
    useAgentStore.setState({ sessionModel: 'p:b' })
    posts[0].answer({ status: 'interrupted', session_id: 'A' })
    await flush()
    expect(posts[1]).toMatchObject({ sessionId: 'A', message: 'instead', model: 'p:a' })
    posts[1].answer({ status: 'accepted', session_id: 'A', message_id: 'm1' })
    await sent
    expect(store().sessionId).toBe('B')
  })

  it('stops the session it was pressed in and keeps its queued text for it', async () => {
    running()
    queue('q1', 'A', 'then deploy')
    const stopped = stopTurn(composer)
    open('B')
    running()
    cancels[0](true)
    await flush()
    expect(posts[0]).toMatchObject({ sessionId: 'A', interrupt: true })
    posts[0].answer({ status: 'interrupted', session_id: 'A' })
    await stopped

    expect(isRunLive(store().sessionRun)).toBe(true)
    expect(returned).toEqual([])
    expect(takeHeldForComposer('A').map((m) => m.content)).toEqual(['then deploy'])
  })

  it('Resume on the notice continues the session that was stopped', async () => {
    pushStoppedToast('/repo', () => composer)
    open('B')
    useToastStore.getState().toasts[0].action!.onAction()
    await flush()
    expect(posts[0]).toMatchObject({ sessionId: 'A', message: 'Continue' })
    posts[0].answer({ status: 'accepted', session_id: 'A', message_id: 'm1' })
  })

  it('Send now goes to the session the message was held in', async () => {
    running()
    queue('q1', 'A', 'now')
    const sent = sendHeldNow(store()._pendingMessages[0])
    open('B')
    cancels[0](true)
    await flush()
    expect(posts[0]).toMatchObject({ sessionId: 'A', message: 'now' })
    posts[0].fail(new Error('offline'))
    expect(await sent).toBe('unsent')
  })
})

describe('messages typed before a new chat has its session', () => {
  it('go to the one session the first starts, in order', async () => {
    open(null)
    const all = ['one', 'two', 'three'].map((content) => deliverFromComposer('/repo', composer, { content }))
    await flush()
    expect(posts.map((p) => p.message)).toEqual(['one'])
    posts[0].answer({ status: 'accepted', session_id: 'N', message_id: 'm1' })
    await flush()
    expect(posts.map((p) => [p.message, p.sessionId])).toEqual([['one', null], ['two', 'N'], ['three', 'N']])
    posts[1].answer({ status: 'queued', session_id: 'N', message_id: 'm2' })
    posts[2].answer({ status: 'queued', session_id: 'N', message_id: 'm3' })
    await Promise.all(all)
    expect(store()._pendingMessages.map((m) => m.content)).toEqual(['two', 'three'])
  })

  it('come back in order when the first fails, and a retry starts the session', async () => {
    open(null)
    const all = ['one', 'two'].map((content) => deliverFromComposer('/repo', composer, { content }))
    posts[0].fail(new Error('offline'))
    await Promise.all(all)
    expect(posts).toHaveLength(1)
    expect(takeHeldForComposer('draft:/repo').map((m) => m.content)).toEqual(['one', 'two'])
    void deliverFromComposer('/repo', composer, { content: 'again' })
    expect(posts[1]).toMatchObject({ message: 'again', sessionId: null })
  })
})
