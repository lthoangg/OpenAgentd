/**
 * The canvas over a narrow chat (centre under 740 px) or maximized covers the
 * whole chat, composer included: one panel at a time, so a plan or question
 * answers in one place. Wide enough, it covers nothing.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, fireEvent, screen } from '@testing-library/react'
import { forwardRef, useImperativeHandle } from 'react'
import type React from 'react'
import { AgentChatView } from '@/components/AgentChatView'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { agentStoreModule, chatAgentState, mockChatViewModules } from '@/__tests__/helpers/chatview/chat-view-mocks'

let centerWidth = 1200
mock.module('@/hooks/use-element-width', () => ({
  useElementWidthSelect: <T,>(_ref: unknown, select: (width: number) => T) => select(centerWidth),
  useElementWidth: () => centerWidth,
}))

const setValueMock = mock(() => {})
const setFilesMock = mock(() => {})
const addFilesMock = mock(() => {})

mockChatViewModules({
  '@/components/AgentView': () => ({ AgentView: () => <button type="button">Transcript content</button> }),
  '@/components/WorkspacePanel': () => ({
    WorkspacePanel: ({ onClose }: { onClose: () => void }) => (
      <aside data-testid="coding-workspace-panel">
        <button type="button" onClick={onClose}>Close workspace panel</button>
      </aside>
    ),
  }),
  'framer-motion': () => ({
    AnimatePresence: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="presence-boundary">{children}</div>
    ),
  }),
  '@/components/AgentChatView/AgentChatHeader': () => ({
    AgentChatHeader: ({ onWorkspaceFiles }: { onWorkspaceFiles: () => void }) => (
      <button type="button" onClick={onWorkspaceFiles}>Toggle workspace panel</button>
    ),
  }),
  '@/components/composer/Composer': () => ({
    Composer: forwardRef<
      { setValue: (value: string) => void; setFiles: (files: File[]) => void; addFiles: (files: File[]) => void },
      unknown
    >(function ComposerMock(_, ref) {
      useImperativeHandle(ref, () => ({
        setValue: setValueMock,
        setFiles: setFilesMock,
        addFiles: addFilesMock,
      }))
      return <textarea aria-label="Message input" />
    }),
  }),
  '@/stores/useAgentStore': () => agentStoreModule(chatAgentState()),
})

afterEach(() => {
  cleanup()
  act(() => { useLayoutStore.setState({ dockMaximized: false }) })
})
beforeEach(() => {
  centerWidth = 1200
})

async function openDock() {
  render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
  fireEvent.click(screen.getByRole('button', { name: 'Toggle workspace panel' }))
  await screen.findByTestId('coding-workspace-panel')
}

const transcriptInert = () => screen.getByRole('button', { name: 'Transcript content', hidden: true }).closest('[inert]') !== null
const composerInert = () => screen.getByRole('textbox', { name: 'Message input', hidden: true }).closest('[inert]') !== null

describe('Review panel over the chat', () => {
  it('leaves transcript and composer alone beside a wide chat', async () => {
    await openDock()
    expect(transcriptInert()).toBe(false)
    expect(composerInert()).toBe(false)
  })

  it('covers the whole chat over a narrow chat, composer included', async () => {
    centerWidth = 600
    await openDock()
    expect(transcriptInert()).toBe(true)
    expect(composerInert()).toBe(true)
  })

  it('covers the whole chat when maximized', async () => {
    centerWidth = 600
    await openDock()
    await act(async () => { useLayoutStore.setState({ dockMaximized: true }) })
    expect(transcriptInert()).toBe(true)
    expect(composerInert()).toBe(true)
  })
})
