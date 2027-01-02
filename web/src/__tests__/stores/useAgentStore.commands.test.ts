import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { agentStream } from '../helpers/agent-stream'
import type { AgentCommandResponse } from '@/api/types'
import { isAwaitingRestartOutput, isRunLive, runOf } from '@/stores/useAgentStore/run-state'
import { SETTINGS_CONFIRMED } from '@/stores/useAgentStore/run-settings-state'
import { linkOf } from '@/stores/useAgentStore/link-state'
import { REVERT_LIVE, hiddenTail, revertBoundaryTime, revertedAt, revertedCountOf, revertedMessagesOf } from '@/stores/useAgentStore/revert-state'
import { NO_FAILURES, failureOf } from '@/stores/useAgentStore/failure-state'

const postAgentCommand = mock(async (): Promise<AgentCommandResponse> => ({
  status: 'accepted',
  session_id: 'session-1',
  command: 'compact',
}))
const postAgentChat = mock(async () => ({ status: 'accepted', session_id: 'session-1' }))
const sessionHistory = mock(async () => { throw new Error('not used') })
const updateSessionRunSettings = mock(async (..._args: unknown[]): Promise<Record<string, unknown>> => { throw new Error('not used') })

mock.module('@/api/client', () => ({
  cancelQueuedMessage: mock(async () => {}),
  postAgentChat,
  postAgentCommand,
  updateSessionRunSettings,
  sessionHistory,
  sessionHistorySince: mock(async () => { throw new Error('not used') }),
  agentStatus: mock(async () => { throw new Error('not used') }),
  agentStream: mock(() => {}),
}))

const { useAgentStore } = await import('@/stores/useAgentStore')

beforeEach(() => {
  postAgentCommand.mockClear()
  postAgentChat.mockClear()
  sessionHistory.mockClear()
  postAgentCommand.mockImplementation(async () => ({
    status: 'accepted', session_id: 'session-1', command: 'compact',
  }))
  postAgentChat.mockImplementation(async () => ({ status: 'accepted', session_id: 'session-1' }))
  useAgentStore.setState({
    agentStreams: {},
    leadName: null,
    agentNames: [],
    liveAgentNames: null,
    sessionId: null,
    sessionRun: runOf(false),
    streamLink: linkOf(false),
    failureSlots: NO_FAILURES,
    pendingDraft: null,
    _workspace: null,
    revertState: REVERT_LIVE,
    _pendingMessages: [],
    _sessionGeneration: 0,
    cacheInvalidations: [],
    _abortController: null,
    _reconnectTimer: null,
  })
})

describe('compactAgent', () => {
  it('commits the visible branch and clears redo state after undo', async () => {
    const visible = { id: 'visible', type: 'text' as const, content: 'first answer' }
    const reverted = { id: 'reverted', type: 'user' as const, content: 'second' }
    useAgentStore.setState({
      sessionId: 'session-1',
      leadName: 'lead',
      agentNames: ['lead'],
      revertState: revertedAt(1234, false, { lead: [reverted] }),
      agentStreams: {
        lead: agentStream({ blocks: [visible] }),
      },
    })

    await useAgentStore.getState().compactAgent()

    expect(postAgentCommand).toHaveBeenCalledWith('compact', 'session-1')
    const state = useAgentStore.getState()
    expect(revertBoundaryTime(state.revertState)).toBeNull()
    expect(state.agentStreams.lead.blocks).toEqual([visible])
    expect(hiddenTail(state.revertState, 'lead')).toEqual([])
    expect(revertedCountOf(state.revertState, 'lead')).toBe(0)
    expect(revertedMessagesOf(state.revertState, 'lead')).toEqual([])
  })
})

describe('retryRun', () => {
  const error = { id: 'e1', type: 'provider_status' as const, content: 'Out of usage', extra: { status: 'error', message: 'Out of usage', category: 'provider' } }
  const work = [
    { id: 'm1', type: 'user' as const, content: 'build it' },
    { id: 't1', type: 'tool' as const, content: '', toolName: 'patch', toolDone: true },
  ]
  const stopped = () => useAgentStore.setState({
    sessionId: 'session-1',
    leadName: 'lead',
    agentNames: ['lead'],
    sessionModel: 'openai:gpt-5',
    sessionThinkingLevel: 'high',
    sessionCredentialId: null,
    runSettingsState: SETTINGS_CONFIRMED,
    agentStreams: { lead: agentStream({ blocks: [...work, error], status: 'error', lastError: 'Out of usage' }) },
  })

  it('continues the run: no undo, no second prompt, and the work so far stays', async () => {
    stopped()
    await useAgentStore.getState().retryRun()

    expect(postAgentCommand.mock.calls as unknown[][]).toEqual([['continue', 'session-1']])
    expect(postAgentChat).not.toHaveBeenCalled()
    const state = useAgentStore.getState()
    // The error is over; the same one again is a new card.
    expect(state.agentStreams.lead.blocks).toEqual(work)
    expect(state.agentStreams.lead.status).toBe('working')
    expect(isRunLive(state.sessionRun)).toBe(true)
    expect(isAwaitingRestartOutput(state)).toBe(true)
  })

  it('puts the error back when the server refuses', async () => {
    stopped()
    postAgentCommand.mockImplementation(async () => { throw new Error('offline') })
    await useAgentStore.getState().retryRun()

    const state = useAgentStore.getState()
    expect(state.agentStreams.lead.blocks).toEqual([...work, error])
    expect([state.agentStreams.lead.status, state.agentStreams.lead.lastError]).toEqual(['error', 'Out of usage'])
    expect(isRunLive(state.sessionRun)).toBe(false)
    expect(failureOf(state, 'run')).toMatchObject({ title: "Couldn't retry" })
  })

  it('waits for a model switch that is still being saved', async () => {
    stopped()
    const saves: Array<() => void> = []
    updateSessionRunSettings.mockImplementation((_sid, body) => new Promise((resolve) => {
      saves.push(() => resolve({ model: null, thinking_level: null, credential_id: null, ...(body as object) }))
    }))
    void useAgentStore.getState().setSessionRunSettings({ model: 'anthropic:claude' })
    const retry = useAgentStore.getState().retryRun()
    await Promise.resolve()
    expect(postAgentCommand).not.toHaveBeenCalled()

    saves.forEach((save) => save())
    await retry
    expect(useAgentStore.getState().sessionModel).toBe('anthropic:claude')
    expect(postAgentCommand).toHaveBeenCalledTimes(1)
  })

  it('does nothing while a turn runs', async () => {
    stopped()
    useAgentStore.setState({ sessionRun: runOf(true) })
    await useAgentStore.getState().retryRun()
    expect(postAgentCommand).not.toHaveBeenCalled()
  })
})

describe('commands completing after session navigation', () => {
  const commands = ['compactAgent', 'retryRun', 'undoAgent', 'redoAgent', 'redoAllAgent'] as const
  for (const command of commands) {
    for (const outcome of ['success', 'failure', 'nothing-to-redo'] as const) {
      for (const nextSession of ['session-2', 'session-1']) {
        it(`${command} ignores stale ${outcome} after switching to ${nextSession}`, async () => {
          let resolve!: (response: AgentCommandResponse) => void
          let reject!: (error: Error) => void
          const pending = new Promise<AgentCommandResponse>((res, rej) => {
            resolve = res
            reject = rej
          })
          postAgentCommand.mockImplementation(() => pending)
          useAgentStore.setState({ sessionId: 'session-1', _workspace: '/first' })
          const action = useAgentStore.getState()[command]()
          const nextState = {
            sessionId: nextSession,
            _sessionGeneration: 1,
            _workspace: '/second',
            revertState: revertedAt(1234, false, { lead: [{ id: 'hidden', type: 'user', content: 'second turn' }] }),
            sessionRun: runOf(false),
            streamLink: linkOf(false),
            failureSlots: NO_FAILURES,
            pendingDraft: { content: 'second draft', attachments: [] },
            agentStreams: {
              lead: agentStream(),
            },
          }
          useAgentStore.setState(nextState)
          if (outcome === 'success') {
            resolve({
              status: 'accepted', session_id: 'session-1', command: 'undo',
              changed_paths: { added: [], modified: ['file.txt'], removed: [] },
            })
          } else {
            reject(new Error(outcome === 'failure' ? 'request failed' : 'No undone message to redo'))
          }
          expect(await action).toBeUndefined()
          expect(useAgentStore.getState()).toMatchObject(nextState)
          if (outcome === 'success' && command !== 'compactAgent' && command !== 'retryRun') {
            expect(useAgentStore.getState().cacheInvalidations).toEqual([
              { kind: 'coding_workspace_paths', workspace: '/first', paths: ['file.txt'] },
            ])
          }
        })
      }
    }
  }

  it('stop does not navigate back to the stopped session', async () => {
    let resolve!: (response: { status: string; session_id: string }) => void
    const pending = new Promise<{ status: string; session_id: string }>((res) => { resolve = res })
    postAgentChat.mockImplementation(() => pending)
    useAgentStore.setState({
      sessionId: 'session-1', _workspace: '/first', sessionRun: runOf(true),
    })
    const action = useAgentStore.getState().stopAgent()
    useAgentStore.setState({ sessionId: 'session-2', _workspace: '/second', _sessionGeneration: 1 })
    resolve({ status: 'accepted', session_id: 'session-1' })
    await action
    expect(useAgentStore.getState().sessionId).toBe('session-2')
    expect(sessionHistory).not.toHaveBeenCalled()
  })
})
