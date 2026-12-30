import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { forwardRef, useEffect, useImperativeHandle } from 'react'
import { AgentChatView } from '@/components/AgentChatView'
import { agentStoreModule, chatAgentState, mockChatViewModules, resolvingSession } from '@/__tests__/helpers/chatview/chat-view-mocks'

let latestOnValueChange: ((value: string) => void) | undefined
let latestOnSlashCommand: ((id: string) => void) | undefined
const setValueMock = mock(() => {})
const setFilesMock = mock(() => {})

mockChatViewModules()
mock.module('@/components/composer/Composer', () => ({
  Composer: forwardRef<
    { setValue: (value: string) => void; setFiles: (files: File[]) => void },
    { onValueChange?: (value: string) => void; onSlashCommand?: (id: string) => void }
  >(function ComposerMock({ onValueChange, onSlashCommand }, ref) {
    useImperativeHandle(ref, () => ({
      setValue: setValueMock,
      setFiles: setFilesMock,
    }))
    useEffect(() => {
      latestOnValueChange = onValueChange
      latestOnSlashCommand = onSlashCommand
      return () => {
        latestOnValueChange = undefined
        latestOnSlashCommand = undefined
      }
    }, [onValueChange, onSlashCommand])
    return null
  }),
}))

mock.module('@/stores/useAgentStore', () => {
  const state = chatAgentState({ sessionId: null as string | null })
  return agentStoreModule(Object.assign(state, resolvingSession(state)), { subscribe: true })
})

const { useAgentStore } = await import('@/stores/useAgentStore')

afterEach(cleanup)

beforeEach(() => {
  setValueMock.mockClear()
  setFilesMock.mockClear()
  latestOnValueChange = undefined
  latestOnSlashCommand = undefined
  useAgentStore.setState({ sessionId: null })
})

describe('AgentChatView session drafts', () => {
  it('clears the draft of a session after /new so it does not reappear on switch-back', () => {
    // Regression: /new forgets the store's session id before the composer's
    // onValueChange('') fires, so the '/new' text was left stored for the
    // originating session and came back on switch-back.
    useAgentStore.setState({ sessionId: 'session-a' })
    const { rerender } = render(<AgentChatView sessionId="session-a" workspace="/repo/project" />)

    // User types '/new' — draft is saved for session-a
    latestOnValueChange?.('/new')

    // User executes the /new slash command. InputComposer calls setValue('')
    // and then onSlashCommand('new'); handleNewSession resets the store
    // (sessionId=null) and opens the draft. The onValueChange('') from
    // setValue('') fires after this (useEffect timing).
    latestOnSlashCommand?.('new')

    // Now simulate the deferred onValueChange('') that InputComposer fires via useEffect.
    latestOnValueChange?.('')

    // A session created later from the draft.
    rerender(<AgentChatView sessionId="new-session" workspace="/repo/project" />)

    // Switch back to session-a — draft must be gone, not '/new'
    rerender(<AgentChatView sessionId="session-a" workspace="/repo/project" />)
    expect(setValueMock).toHaveBeenLastCalledWith('', { mentions: undefined })
  })

  it('keeps a new-session draft per folder across a reload', () => {
    const first = render(<AgentChatView workspace="/repo/draft-reload" />)
    latestOnValueChange?.('half-typed idea')
    first.unmount()

    setValueMock.mockClear()
    render(<AgentChatView workspace="/repo/draft-reload" />)
    expect(setValueMock).toHaveBeenLastCalledWith('half-typed idea', { mentions: undefined })
  })

  it('moves the draft text to the session its first message creates', () => {
    const { rerender } = render(<AgentChatView workspace="/repo/draft-move" />)
    latestOnValueChange?.('follow-up typed while sending')

    // The first POST /agent/chat returns the new id.
    useAgentStore.setState({ sessionId: 'created-from-draft' })
    rerender(<AgentChatView sessionId="created-from-draft" workspace="/repo/draft-move" />)
    expect(setValueMock).toHaveBeenLastCalledWith('follow-up typed while sending', { mentions: undefined })

    // The folder's draft is empty again for the next new session.
    useAgentStore.setState({ sessionId: null })
    setValueMock.mockClear()
    rerender(<AgentChatView workspace="/repo/draft-move" />)
    expect(setValueMock).toHaveBeenLastCalledWith('', { mentions: undefined })
  })

  it('restores the unsent draft when switching back to a previous session', () => {
    const { rerender } = render(<AgentChatView sessionId="session-a" workspace="/repo/project" />)

    expect(setValueMock).toHaveBeenLastCalledWith('', { mentions: undefined })
    latestOnValueChange?.('draft for a')

    rerender(<AgentChatView sessionId="session-b" workspace="/repo/project" />)
    expect(setValueMock).toHaveBeenLastCalledWith('', { mentions: undefined })
    latestOnValueChange?.('draft for b')

    rerender(<AgentChatView sessionId="session-a" workspace="/repo/project" />)
    expect(setValueMock).toHaveBeenLastCalledWith('draft for a', { mentions: undefined })
  })

  // The mocked lead agent has no model: nothing could run yet.
  it('puts the model setup card on the draft screen instead of the banner', () => {
    render(<AgentChatView workspace="/repo/needs-model" />)
    expect(screen.getByTestId('model-setup-card')).toBeTruthy()
    expect(screen.queryByText('Connect a model to start chatting')).toBeNull()
  })

  it('keeps the setup banner in an open session', () => {
    useAgentStore.setState({ sessionId: 'session-needs-model' })
    render(<AgentChatView sessionId="session-needs-model" workspace="/repo/needs-model" />)
    expect(screen.getByText('Connect a model to start chatting')).toBeTruthy()
    expect(screen.queryByTestId('model-setup-card')).toBeNull()
  })
})
