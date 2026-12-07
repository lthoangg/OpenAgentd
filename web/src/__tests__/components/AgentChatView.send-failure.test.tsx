/**
 * A failed send must hand the draft back to the composer. The composer clears
 * optimistically on submit, so without this wiring the message and its
 * attachments are destroyed by any network/validation failure.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { forwardRef, useImperativeHandle } from 'react'
import type React from 'react'
import { AgentChatView } from '@/components/AgentChatView'
import { agentStoreModule, chatAgentState, mockChatViewModules } from '@/__tests__/helpers/chatview/chat-view-mocks'

const restoreLastSubmissionMock = mock(() => {})
let sendSucceeds = true
const sentMessages: string[] = []

mock.module('framer-motion', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
mockChatViewModules({
  // Selector-aware on purpose: components read this store as
  // ``useToastStore((s) => s.push)``, so a mock that ignores the selector hands
  // back the state object where a function is expected.
  '@/stores/useToastStore': () => ({
    useToastStore: (selector: (s: { push: () => void }) => unknown) => selector({ push: () => {} }),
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
      setValue: () => {},
      appendValue: () => {},
      insertText: () => {},
      setFiles: () => {},
      addFiles: () => {},
      restoreLastSubmission: restoreLastSubmissionMock,
    }))
    return (
      <button type="button" onClick={() => void onSubmit('hello team')}>
        submit
      </button>
    )
  }),
}))

mock.module('@/stores/useAgentStore', () => agentStoreModule(chatAgentState({
  sendMessage: async (content: string) => {
    sentMessages.push(content)
    return sendSucceeds
  },
})))

afterEach(cleanup)
beforeEach(() => {
  restoreLastSubmissionMock.mockClear()
  sentMessages.length = 0
  sendSucceeds = true
})

describe('AgentChatView send failure', () => {
  it('restores the draft when the send is rejected', async () => {
    sendSucceeds = false
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)

    fireEvent.click(screen.getByText('submit'))

    await waitFor(() => expect(restoreLastSubmissionMock).toHaveBeenCalledTimes(1))
  })

  it('leaves the cleared composer alone when the send succeeds', async () => {
    sendSucceeds = true
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)

    fireEvent.click(screen.getByText('submit'))

    await waitFor(() => expect(sentMessages).toEqual(['hello team']))
    expect(restoreLastSubmissionMock).not.toHaveBeenCalled()
  })
})
