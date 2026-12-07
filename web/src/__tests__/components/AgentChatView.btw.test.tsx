/**
 * ``/btw <question>`` from the composer is a side question, never a chat
 * message: it asks in the session and opens its side questions. Without a
 * session, or with attachments, it is refused with a toast and the draft is
 * put back in the composer.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { forwardRef, useImperativeHandle } from 'react'
import type React from 'react'
import { AgentChatView } from '@/components/AgentChatView'
import { useAgentStore } from '@/stores/useAgentStore'
import { useBtwStore } from '@/stores/useBtwStore'
import { agentStoreModule, chatAgentState, mockChatViewModules } from '@/__tests__/helpers/chatview/chat-view-mocks'

const setValueMock = mock((..._args: unknown[]) => {})
const setFilesMock = mock((..._args: unknown[]) => {})
const toasts: Array<{ title: string }> = []
const sentMessages: string[] = []
let submission: { content: string; files?: File[] } = { content: '' }

mock.module('framer-motion', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
mockChatViewModules({
  // Selector-aware on purpose: components read this store as
  // ``useToastStore((s) => s.push)``, so a mock that ignores the selector hands
  // back the state object where a function is expected.
  '@/stores/useToastStore': () => ({
    useToastStore: (selector: (s: { push: (toast: { title: string }) => void }) => unknown) => selector({ push: (toast) => { toasts.push(toast) } }),
  }),
})

// Stands in for the composer: a submit button that fires ``onSubmit`` exactly
// as the real bar does, plus the restore entry point under test.
mock.module('@/components/composer/Composer', () => ({
  Composer: forwardRef<
    Record<string, (...args: never[]) => void>,
    { onSubmit: (content: string, files?: File[], mentions?: string[]) => void | Promise<void> }
  >(function ComposerMock({ onSubmit }, ref) {
    useImperativeHandle(ref, () => ({
      focus: () => {},
      setValue: setValueMock,
      appendValue: () => {},
      insertText: () => {},
      setFiles: setFilesMock,
      addFiles: () => {},
      restoreLastSubmission: () => {},
    }))
    return (
      <button type="button" onClick={() => void onSubmit(submission.content, submission.files)}>
        submit
      </button>
    )
  }),
}))

mock.module('@/stores/useAgentStore', () => agentStoreModule(chatAgentState({
  sendMessage: async (content: string) => {
    sentMessages.push(content)
    return true
  },
})))

const asked: Array<[string, string]> = []
const realAsk = useBtwStore.getState().ask

afterEach(() => {
  cleanup()
  useBtwStore.setState({ ask: realAsk })
  useAgentStore.setState({ sessionId: 'test-session' })
})
beforeEach(() => {
  setValueMock.mockClear()
  setFilesMock.mockClear()
  toasts.length = 0
  sentMessages.length = 0
  asked.length = 0
  useBtwStore.setState({ ask: async (sessionId, question) => { asked.push([sessionId, question]) } })
})

function submit(content: string, files?: File[]) {
  submission = { content, files }
  fireEvent.click(screen.getByText('submit'))
}

describe('AgentChatView /btw from the composer', () => {
  it('asks the side question in the session and sends nothing to the chat', async () => {
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
    submit('/btw why is the build slow?')
    await waitFor(() => expect(asked).toEqual([['test-session', 'why is the build slow?']]))
    expect(sentMessages).toEqual([])
    expect(toasts).toEqual([])
  })

  it('refuses attachments with a toast and puts the question and files back', async () => {
    const file = new File(['x'], 'shot.png', { type: 'image/png' })
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
    submit('/btw what is this?', [file])
    await waitFor(() => expect(setValueMock).toHaveBeenCalledWith('/btw what is this?'))
    expect(setFilesMock).toHaveBeenCalledWith([file])
    expect(toasts.map((t) => t.title)).toEqual(["Side questions can't include attachments"])
    expect(asked).toEqual([])
    expect(sentMessages).toEqual([])
  })

  it('asks for a conversation first while no session is loaded, and puts the question back', async () => {
    useAgentStore.setState({ sessionId: null })
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
    submit('/btw anything?')
    await waitFor(() => expect(setValueMock).toHaveBeenCalledWith('/btw anything?'))
    expect(toasts.map((t) => t.title)).toEqual(['Start a conversation first'])
    expect(asked).toEqual([])
    expect(sentMessages).toEqual([])
  })

  it('sends anything else as a chat message', async () => {
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
    submit('hello team')
    await waitFor(() => expect(sentMessages).toEqual(['hello team']))
    expect(asked).toEqual([])
  })
})
