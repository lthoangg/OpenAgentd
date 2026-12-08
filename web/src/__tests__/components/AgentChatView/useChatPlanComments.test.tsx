/**
 * The chat's side of the Plan tab's comments: Reply in chat puts them in the
 * composer (a phone closes the Review panel), a phone's Send posts them as
 * the next message, the chip's x returns them to the open review, and the
 * composer's chip is published for the Plan tab.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { createRef } from 'react'
import { renderHook } from '@testing-library/react'

import { useChatPlanComments } from '@/components/AgentChatView/useChatPlanComments'
import type { InputComposerHandle } from '@/components/InputComposer'
import { clearPlanReviewDrafts, readPlanReviewDraft, writePlanReviewDraft } from '@/components/PlanReview/plan-comments'
import type { PlanCommentsBlock } from '@/components/PlanReview/plan-comments-block'
import { usePlanCommentsInChat } from '@/components/PlanReview/plan-comments-in-chat'
import { useAgentStore } from '@/stores/useAgentStore'
import type { PendingQuestion } from '@/api/question-types'
import { questionCardOf } from '@/stores/useAgentStore/question-state'

const REVIEW: PendingQuestion = { id: 'q-1', sessionId: 's-1', toolCallId: 'call-1', kind: 'plan_review', planRevision: 2, questions: [] }
const BLOCK: PlanCommentsBlock = { path: '.agents/plans/x.md', revision: 2, comments: [{ quote: 'Step A', text: 'Split it' }] }

function composer() {
  const ref = createRef<InputComposerHandle>()
  const handle = {
    focus: mock(() => {}),
    setValue: () => {},
    appendValue: mock((..._args: unknown[]) => {}),
    addDesignFeedback: () => {},
    addPlanComments: mock((..._args: unknown[]) => {}),
    insertText: () => {},
    setFiles: () => {},
    addFiles: () => {},
    restoreLastSubmission: () => {},
  }
  ;(ref as { current: InputComposerHandle | null }).current = handle
  return { ref, handle }
}

beforeEach(() => {
  clearPlanReviewDrafts()
  usePlanCommentsInChat.setState({ block: null, repliedReview: null })
  useAgentStore.setState({ sessionId: 's-1', questionCard: questionCardOf(REVIEW) })
})

afterEach(() => {
  useAgentStore.setState({ questionCard: questionCardOf(null) })
})

describe('useChatPlanComments', () => {
  it('puts the comments and any old feedback in the composer, closing a phone panel', async () => {
    const { ref, handle } = composer()
    const setWorkspacePanel = mock((..._args: unknown[]) => {})
    const { result } = renderHook(() => useChatPlanComments({ workspace: '/repo', isMobile: true, inputRef: ref, setWorkspacePanel }))
    result.current.handleSendPlanComments({ block: BLOCK, text: ' Old note ' })

    expect(handle.addPlanComments.mock.calls).toEqual([[BLOCK]])
    expect(handle.appendValue.mock.calls).toEqual([['Old note', { paragraph: true }]])
    expect(setWorkspacePanel.mock.calls).toEqual([[null]])
    // Said at once, so the plan in the box's place gives the box back.
    expect(usePlanCommentsInChat.getState().block).toBe(BLOCK)
    // Focus waits for the render that shows the box.
    expect(handle.focus).not.toHaveBeenCalled()
    await new Promise((r) => setTimeout(r, 0))
    expect(handle.focus).toHaveBeenCalledTimes(1)
  })

  it('only focuses the composer on desktop when there is nothing to move', async () => {
    const { ref, handle } = composer()
    const setWorkspacePanel = mock((..._args: unknown[]) => {})
    const { result } = renderHook(() => useChatPlanComments({ workspace: '/repo', isMobile: false, inputRef: ref, setWorkspacePanel }))
    result.current.handleSendPlanComments({ block: null, text: '' })

    expect(handle.addPlanComments).not.toHaveBeenCalled()
    expect(handle.appendValue).not.toHaveBeenCalled()
    expect(setWorkspacePanel).not.toHaveBeenCalled()
    // The box comes back for the open review, so focus has somewhere to land.
    expect(usePlanCommentsInChat.getState().repliedReview).toBe('q-1')
    await new Promise((r) => setTimeout(r, 0))
    expect(handle.focus).toHaveBeenCalledTimes(1)
  })

  it('returns removed comments to the open review, after the ones there', () => {
    const { ref } = composer()
    writePlanReviewDraft('q-1', { comments: [{ id: 'c1', quote: 'Step B', text: 'Keep' }], overall: '' })
    const { result } = renderHook(() => useChatPlanComments({ workspace: '/repo', isMobile: false, inputRef: ref, setWorkspacePanel: () => {} }))
    result.current.handlePlanCommentsRemoved(BLOCK)

    expect(readPlanReviewDraft('q-1').comments.map(({ quote, text }) => ({ quote, text }))).toEqual([
      { quote: 'Step B', text: 'Keep' },
      { quote: 'Step A', text: 'Split it' },
    ])
  })

  it('drops removed comments once the review is closed', () => {
    const { ref } = composer()
    useAgentStore.setState({ questionCard: questionCardOf(null) })
    const { result } = renderHook(() => useChatPlanComments({ workspace: '/repo', isMobile: false, inputRef: ref, setWorkspacePanel: () => {} }))
    result.current.handlePlanCommentsRemoved(BLOCK)
    expect(readPlanReviewDraft('q-1').comments).toEqual([])
  })

  it('publishes the composer chip for the Plan tab', () => {
    const { ref } = composer()
    const { result } = renderHook(() => useChatPlanComments({ workspace: '/repo', isMobile: false, inputRef: ref, setWorkspacePanel: () => {} }))
    result.current.handlePlanCommentsChange(BLOCK)
    expect(usePlanCommentsInChat.getState().block).toBe(BLOCK)
    result.current.handlePlanCommentsChange(null)
    expect(usePlanCommentsInChat.getState().block).toBeNull()
  })

  it('posts the comments as the next message, leaving the composer and the panel alone', async () => {
    const { ref, handle } = composer()
    const setWorkspacePanel = mock((..._args: unknown[]) => {})
    const sent: unknown[][] = []
    const sendMessage = useAgentStore.getState().sendMessage
    useAgentStore.setState({ sendMessage: async (...args: unknown[]) => { sent.push(args); return true } })
    try {
      const { result } = renderHook(() => useChatPlanComments({ workspace: '/repo', isMobile: true, inputRef: ref, setWorkspacePanel }))
      expect(await result.current.handlePostPlanComments(BLOCK)).toBe(true)
      expect(sent).toHaveLength(1)
      expect(String(sent[0]?.[0])).toBe('<plan-comments path=".agents/plans/x.md" revision="2">\n**Comment 1**\n> Step A\n\nSplit it\n</plan-comments>')
      expect((sent[0]![2] as { workspace: string }).workspace).toBe('/repo')
      expect(handle.addPlanComments).not.toHaveBeenCalled()
      expect(setWorkspacePanel).not.toHaveBeenCalled()
    } finally {
      useAgentStore.setState({ sendMessage })
    }
  })

  it('posts nothing without a workspace', async () => {
    const { ref } = composer()
    const { result } = renderHook(() => useChatPlanComments({ workspace: null, isMobile: true, inputRef: ref, setWorkspacePanel: () => {} }))
    expect(await result.current.handlePostPlanComments(BLOCK)).toBe(false)
  })
})
