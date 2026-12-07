/**
 * While the canvas covers the chat it owns the panel: its strip's lead says
 * whose chat it covers, "‹ <chat title>", with what the chat is doing, and
 * that button gives the chat back.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { CanvasCoverLead } from '@/components/AgentChatView/CanvasCoverLead'
import { PhoneReviewBar } from '@/components/WorkspacePanel/PhoneReviewBar'
import { useAgentStore } from '@/stores/useAgentStore'
import { questionCardOf } from '@/stores/useAgentStore/question-state'
import { runOf } from '@/stores/useAgentStore/run-state'

afterEach(() => {
  cleanup()
  useAgentStore.setState({ questionCard: questionCardOf(null), sessionRun: runOf(false) })
})

function renderLead(onBackToChat = () => {}) {
  return render(
    <CanvasCoverLead
      dragHandlers={{}}
      isMacOverlay={false}
      sidebarShown={false}
      os="macos"
      onSidebarToggle={() => {}}
      chatTitle="Fix the login loop"
      onBackToChat={onBackToChat}
    />,
  )
}

describe('CanvasCoverLead', () => {
  it('names the covered chat and gives it back', () => {
    const back = mock(() => {})
    renderLead(back)
    const button = screen.getByRole('button', { name: 'Back to the chat: Fix the login loop' })
    expect(button.textContent).toBe('Fix the login loop')
    fireEvent.click(button)
    expect(back).toHaveBeenCalledTimes(1)
  })

  it('says Running while the chat works, and Needs you while it waits on an answer', () => {
    useAgentStore.setState({ sessionRun: runOf(true) })
    const { rerender, container } = renderLead()
    expect(container.querySelector('[data-cover-chat]')!.textContent).toContain('Running')
    useAgentStore.setState({
      sessionId: 's1',
      questionCard: questionCardOf({ id: 'q', sessionId: 's1', toolCallId: 'c', questions: [], kind: 'plan_review', planRevision: 1 } as never),
    })
    rerender(
      <CanvasCoverLead dragHandlers={{}} isMacOverlay={false} sidebarShown={false} os="macos" onSidebarToggle={() => {}} chatTitle="Fix the login loop" onBackToChat={() => {}} />,
    )
    expect(container.querySelector('[data-cover-chat]')!.textContent).toContain('Needs you')
  })

  it('shows no state while the chat is idle', () => {
    const { container } = renderLead()
    expect(container.querySelector('[data-slot="chip"]')).toBeNull()
  })
})

describe('PhoneReviewBar', () => {
  it('names a phone\'s canvas page for its chat, with the open tab under it', () => {
    render(<PhoneReviewBar phone items={[]} stripShown chatTitle="Fix the login loop" tabTitle="Plan" onRequestClose={() => {}} />)
    expect(screen.getByRole('heading', { name: 'Fix the login loop' })).toBeTruthy()
    expect(screen.getByText('Canvas · Plan')).toBeTruthy()
  })

  it('says Canvas when it has no chat to name', () => {
    render(<PhoneReviewBar phone items={[]} stripShown={false} onRequestClose={() => {}} />)
    expect(screen.getByRole('heading', { name: 'Canvas' })).toBeTruthy()
  })
})
