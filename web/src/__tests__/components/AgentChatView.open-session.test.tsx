/**
 * A ``workspace`` tool card asks the chat, by event, to open the other end
 * of a workspace message: the chat remembers that workspace as the last one
 * and navigates to the session. A request of another shape is ignored.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render } from '@testing-library/react'
import { forwardRef, useImperativeHandle } from 'react'
import type React from 'react'
import { AgentChatView } from '@/components/AgentChatView'
import { OPEN_SESSION_EVENT } from '@/utils/workspace-messages'
import { agentStoreModule, chatAgentState, mockChatViewModules } from '@/__tests__/helpers/chatview/chat-view-mocks'

const navigations: unknown[] = []
const savedWorkspaces: string[] = []
mock.module('framer-motion', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
mockChatViewModules({
  '@tanstack/react-router': () => ({
    useNavigate: () => (to: unknown) => { navigations.push(to); return Promise.resolve() },
  }),
  // Selector-aware on purpose: components read this store as
  // ``useToastStore((s) => s.push)``, so a mock that ignores the selector hands
  // back the state object where a function is expected.
  '@/stores/useToastStore': () => ({
    useToastStore: (selector: (s: { push: () => void }) => unknown) => selector({ push: () => {} }),
  }),
  '@/utils/workspace': () => ({ saveLastWorkspace: (workspace: string) => { savedWorkspaces.push(workspace) }, removeWorkspace: () => {}, workspaceLabel: (workspace: string) => workspace, sameWorkspacePath: (a: string, b: string) => a === b, getChatWorkspaceEntry: () => null, setChatWorkspaceEntry: () => {} }),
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
      restoreLastSubmission: () => {},
    }))
    return (
      <button type="button" onClick={() => void onSubmit('hello team')}>
        submit
      </button>
    )
  }),
}))

mock.module('@/stores/useAgentStore', () => agentStoreModule(chatAgentState({ sendMessage: async () => true })))

afterEach(cleanup)
beforeEach(() => {
  navigations.length = 0
  savedWorkspaces.length = 0
})

const open = (detail: unknown) => act(() => {
  window.dispatchEvent(new CustomEvent(OPEN_SESSION_EVENT, { detail }))
})

describe('AgentChatView opening another session by event', () => {
  it("goes to the session and remembers its workspace", () => {
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
    navigations.length = 0
    open({ sessionId: 'other-session', workspace: '/repo/other' })
    expect(savedWorkspaces).toEqual(['/repo/other'])
    expect(navigations).toEqual([{ to: '/$sessionId', params: { sessionId: 'other-session' } }])
  })

  it('ignores a request that names no session', () => {
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
    navigations.length = 0
    open({ workspace: '/repo/other' })
    expect(savedWorkspaces).toEqual([])
    expect(navigations).toEqual([])
  })
})
