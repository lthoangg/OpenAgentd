/**
 * The chat's side of the Browser tab, as the Review panel and the composer
 * see it: the agent (or a tool card) opening a page opens the panel on it,
 * and a design-feedback chip removed from the composer goes back to its
 * Browser tab's comments, opening that tab.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, screen } from '@testing-library/react'
import { forwardRef, useImperativeHandle } from 'react'
import type React from 'react'
import { AgentChatView } from '@/components/AgentChatView'
import { useReturnedFeedbackStore } from '@/stores/useReturnedFeedbackStore'
import { OPEN_PREVIEW_EVENT } from '@/components/Preview/preview-events'
import { previewsAvailable } from '@/api/preview'
import type { DesignFeedback } from '@/lib/design-feedback'
import { agentStoreModule, chatAgentState, mockChatViewModules } from '@/__tests__/helpers/chatview/chat-view-mocks'

let composerProps: { onDesignFeedbackRemoved?: (feedback: DesignFeedback) => void } = {}

const centerWidth = 1200
mock.module('@/hooks/use-element-width', () => ({
  useElementWidthSelect: <T,>(_ref: unknown, select: (width: number) => T) => select(centerWidth),
  useElementWidth: () => centerWidth,
}))

const setValueMock = mock(() => {})
const setFilesMock = mock(() => {})
const addFilesMock = mock(() => {})

mock.module('framer-motion', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="presence-boundary">{children}</div>
  ),
}))
mock.module('@/components/composer/Composer', () => ({
  Composer: forwardRef<
    { setValue: (value: string) => void; setFiles: (files: File[]) => void; addFiles: (files: File[]) => void },
    unknown
  >(function ComposerMock(props, ref) {
    composerProps = props as { onDesignFeedbackRemoved?: (feedback: DesignFeedback) => void }
    useImperativeHandle(ref, () => ({
      setValue: setValueMock,
      setFiles: setFilesMock,
      addFiles: addFilesMock,
    }))
    return <textarea aria-label="Message input" />
  }),
}))

mockChatViewModules({
  '@/components/AgentView': () => ({ AgentView: () => <button type="button">Transcript content</button> }),
  '@/components/WorkspacePanel': () => ({
    WorkspacePanel: ({ open, previewRequest }: { open: boolean; previewRequest: { target: { kind: string; url?: string; path?: string }; key: number; focusOnly?: boolean } | null }) => (
      <aside data-testid="coding-workspace-panel" data-open={open ? '' : undefined}>
        {previewRequest ? `${previewRequest.target.url ?? previewRequest.target.path}${previewRequest.focusOnly ? ' (focus only)' : ''}` : 'no preview'}
      </aside>
    ),
  }),
  '@/components/AgentChatView/AgentChatHeader': () => ({
    AgentChatHeader: ({ onWorkspaceFiles }: { onWorkspaceFiles: () => void }) => (
      <button type="button" onClick={onWorkspaceFiles}>Toggle workspace panel</button>
    ),
  }),
  '@/stores/useAgentStore': () => agentStoreModule(chatAgentState()),
}, { real: ['@/stores/useUIStore'] })

afterEach(() => {
  cleanup()
  act(() => { useReturnedFeedbackStore.setState({ items: [] }) })
})

const feedback: DesignFeedback = { where: 'http://localhost:5173/pricing', device: 'Desktop', items: [] }

describe('AgentChatView and the Browser tab', () => {
  it('runs where previews can be reached', () => {
    expect(previewsAvailable()).toBe(true)
  })

  it('opens the Review panel on a page the agent opens', async () => {
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
    expect(screen.queryByTestId('coding-workspace-panel')).toBeNull()
    act(() => {
      window.dispatchEvent(new CustomEvent(OPEN_PREVIEW_EVENT, { detail: { kind: 'url', url: 'http://localhost:3000/' } }))
    })
    const panel = await screen.findByTestId('coding-workspace-panel')
    expect(panel.hasAttribute('data-open')).toBe(true)
    expect(panel.textContent).toBe('http://localhost:3000/')
  })

  it('ignores an open request that names no page', async () => {
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
    act(() => {
      window.dispatchEvent(new CustomEvent(OPEN_PREVIEW_EVENT, { detail: { kind: 'nothing' } }))
    })
    expect(screen.queryByTestId('coding-workspace-panel')).toBeNull()
  })

  it('gives a removed feedback chip back to its Browser tab and shows that tab', async () => {
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
    act(() => { composerProps.onDesignFeedbackRemoved?.(feedback) })
    expect(useReturnedFeedbackStore.getState().items).toEqual([{ workspace: '/repo/project', feedback }])
    const panel = await screen.findByTestId('coding-workspace-panel')
    expect(panel.textContent).toBe('http://localhost:5173/pricing (focus only)')
  })
})
