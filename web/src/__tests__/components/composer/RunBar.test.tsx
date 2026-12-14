/**
 * The phone's run bar above the composer: what step the agent is on and for
 * how long (mockup J4 4.1). Only while the lead agent is working.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, screen } from '@testing-library/react'

mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => true }))

import { PhoneStatusLine, RunBar, runBarLabel } from '@/components/composer/RunBar'
import { useAgentStore } from '@/stores/useAgentStore'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { runOf } from '@/stores/useAgentStore/run-state'
import { questionCardOf } from '@/stores/useAgentStore/question-state'
import { useApprovalStore } from '@/stores/useApprovalStore'

afterEach(() => {
  cleanup()
  useAgentStore.setState({ leadName: null, agentStreams: {}, sessionRun: runOf(false), pinnedPrompt: null, sessionId: null, questionCard: questionCardOf(null) })
  useApprovalStore.setState({ open: {} })
  useDisplayPrefsStore.setState({ transcriptStyle: 'detailed' })
})

describe('runBarLabel', () => {
  it('counts the steps and the time as m:ss', () => {
    expect(runBarLabel(0, 4_000)).toBe('Running · 0:04')
    expect(runBarLabel(7, 192_000)).toBe('Running · step 7 · 3:12')
  })

  it('in Simple says Working, as the fold in the transcript does, with the time and no step', () => {
    expect(runBarLabel(0, 4_000, true)).toBe('Working · 0:04')
    expect(runBarLabel(7, 192_000, true)).toBe('Working · 3:12')
  })
})

describe('RunBar', () => {
  const stream = (status: string, tools: number) => ({
    blocks: [],
    currentBlocks: Array.from({ length: tools }, (_, i) => ({ id: `t${i}`, type: 'tool', content: '' })),
    currentText: '',
    currentThinking: '',
    status,
    usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0 },
  })
  const startedAgo = (ms: number) => runOf(true, Date.now() - ms)

  it('shows the step and elapsed time while working', () => {
    useAgentStore.setState({ leadName: 'lead', sessionRun: startedAgo(65_000), agentStreams: { lead: stream('working', 3) as never } })
    render(<RunBar />)
    expect(screen.getByText(/^Running · step 3 · 1:0\d$/)).toBeTruthy()
  })

  it('shows Working and the elapsed time with the Detail setting on Simple', () => {
    useDisplayPrefsStore.setState({ transcriptStyle: 'reader' })
    useAgentStore.setState({ leadName: 'lead', sessionRun: startedAgo(65_000), agentStreams: { lead: stream('working', 3) as never } })
    render(<RunBar />)
    expect(screen.getByText(/^Working · 1:0\d$/)).toBeTruthy()
    expect(screen.queryByText(/step/)).toBeNull()
  })

  it('is gone when the agent is not working', () => {
    useAgentStore.setState({ leadName: 'lead', sessionRun: startedAgo(65_000), agentStreams: { lead: stream('working', 1) as never } })
    const { container } = render(<RunBar />)
    act(() => { useAgentStore.setState({ sessionRun: runOf(false), agentStreams: { lead: stream('idle', 1) as never } }) })
    // It closes with a slide and leaves the page once that has run.
    expect(container.querySelector('[data-slot="collapsible"]')?.getAttribute('data-state')).toBe('closed')
  })

  it('is not on the page at all before the first run', () => {
    const { container } = render(<RunBar />)
    expect(container.innerHTML).toBe('')
  })

  it('opens with a slide, not at once, when a run starts', () => {
    useAgentStore.setState({ leadName: 'lead', sessionRun: runOf(false), agentStreams: { lead: stream('idle', 0) as never } })
    const { container } = render(<RunBar />)
    act(() => { useAgentStore.setState({ sessionRun: startedAgo(1_000), agentStreams: { lead: stream('working', 0) as never } }) })
    expect(container.querySelector('[data-slot="collapsible"]')?.getAttribute('data-state')).toBe('open')
  })

  describe('while something waits for the person', () => {
    const approval = {
      approvalId: 'a-1', sessionId: 's-1', toolCallId: 't-1', inScript: false, agent: 'lead', tool: 'shell',
      subject: 'ls', arguments: null, reasons: [], alwaysRule: null, waiting: 0,
    }
    const question = { id: 'q-1', sessionId: 's-1', toolCallId: 't-2', questions: [], createdAt: new Date() }

    it('reads Waiting for you while an approval is open, though the turn is held', () => {
      useAgentStore.setState({ sessionId: 's-1', leadName: 'lead', sessionRun: startedAgo(5_000), agentStreams: { lead: stream('working', 2) as never } })
      useApprovalStore.setState({ open: { 's-1': approval } })
      render(<RunBar />)
      expect(screen.getByText('Waiting for you')).toBeTruthy()
      expect(screen.queryByText(/Running/)).toBeNull()
    })

    it('reads Waiting for you while a question is open, though the run is not working', () => {
      useAgentStore.setState({ sessionId: 's-1', leadName: 'lead', sessionRun: runOf(false), agentStreams: { lead: stream('waiting_input', 2) as never }, questionCard: questionCardOf(question as never) })
      render(<RunBar />)
      expect(screen.getByText('Waiting for you')).toBeTruthy()
    })

    it('goes back to Running when the approval is answered', () => {
      useAgentStore.setState({ sessionId: 's-1', leadName: 'lead', sessionRun: startedAgo(5_000), agentStreams: { lead: stream('working', 2) as never } })
      useApprovalStore.setState({ open: { 's-1': approval } })
      render(<RunBar />)
      act(() => { useApprovalStore.setState({ open: {} }) })
      expect(screen.getByText(/^Running · step 2 · /)).toBeTruthy()
    })

    it('ignores an approval that waits in another session', () => {
      useAgentStore.setState({ sessionId: 's-2', leadName: 'lead', sessionRun: startedAgo(5_000), agentStreams: { lead: stream('working', 2) as never } })
      useApprovalStore.setState({ open: { 's-1': approval } })
      render(<RunBar />)
      expect(screen.getByText(/^Running · step 2 · /)).toBeTruthy()
    })
  })

  describe('counts every tool call of the running turn, wherever its blocks sit', () => {
    const user = (id: string) => ({ id, type: 'user', content: 'go' })
    const tool = (id: string) => ({ id, type: 'tool', content: '' })
    const text = (id: string) => ({ id, type: 'text', content: 'done' })
    const compaction = (id: string) => ({ id, type: 'compaction', content: 'summary' })
    const working = (blocks: unknown[], currentBlocks: unknown[]) => ({ ...stream('working', 0), blocks, currentBlocks })
    const renderWith = (blocks: unknown[], currentBlocks: unknown[]) => {
      useAgentStore.setState({ leadName: 'lead', sessionRun: startedAgo(65_000), agentStreams: { lead: working(blocks, currentBlocks) as never } })
      render(<RunBar />)
    }

    it('after a resume moved the persisted calls into the stored rows', () => {
      renderWith([user('u1'), tool('a'), tool('b'), tool('c')], [tool('d')])
      expect(screen.getByText(/^Running · step 4 · /)).toBeTruthy()
    })

    it('after a reload, with every call so far in the stored rows', () => {
      renderWith([user('u1'), tool('a'), tool('b'), tool('c'), tool('d'), tool('e')], [])
      expect(screen.getByText(/^Running · step 5 · /)).toBeTruthy()
    })

    it('across a compaction partway through the turn', () => {
      renderWith([user('u1'), tool('a'), tool('b'), compaction('c1')], [tool('c')])
      expect(screen.getByText(/^Running · step 3 · /)).toBeTruthy()
    })

    it('not the calls of an earlier, finished turn', () => {
      renderWith([user('u1'), tool('a'), tool('b'), text('t1')], [user('u2'), tool('c')])
      expect(screen.getByText(/^Running · step 1 · /)).toBeTruthy()
    })
  })

  describe("times the running turn from its prompt, not from the run's own start mark", () => {
    // A reload or a resume sets the run's mark to the moment it reconnected.
    const reconnectedJustNow = () => Date.now()
    const ago = (ms: number) => new Date(Date.now() - ms)
    const user = (id: string, at?: Date) => ({ id, type: 'user', content: 'go', ...(at ? { timestamp: at } : {}) })
    const tool = (id: string) => ({ id, type: 'tool', content: '' })
    const compaction = (id: string) => ({ id, type: 'compaction', content: 'summary' })
    const renderWith = (blocks: unknown[], currentBlocks: unknown[], turnStartedAt: number | null = reconnectedJustNow()) => {
      const lead = { ...stream('working', 0), blocks, currentBlocks }
      useAgentStore.setState({ leadName: 'lead', sessionRun: runOf(true, turnStartedAt), agentStreams: { lead: lead as never } })
      render(<RunBar />)
    }

    it('after a reload, with the prompt in the stored rows', () => {
      renderWith([user('u1', ago(192_000)), tool('a'), tool('b')], [])
      expect(screen.getByText(/^Running · step 2 · 3:1\d$/)).toBeTruthy()
    })

    it('after a reload whose loaded page starts past the prompt, from the pinned prompt', () => {
      useAgentStore.setState({ pinnedPrompt: user('u1', ago(192_000)) as never })
      renderWith([tool('a'), tool('b')], [])
      expect(screen.getByText(/^Running · step 2 · 3:1\d$/)).toBeTruthy()
    })

    it('after a resume, with the prompt stored and new calls live', () => {
      renderWith([user('u1', ago(192_000)), tool('a')], [tool('b')])
      expect(screen.getByText(/^Running · step 2 · 3:1\d$/)).toBeTruthy()
    })

    it('across a compaction partway through the turn', () => {
      renderWith([user('u1', ago(192_000)), tool('a'), compaction('c1'), tool('b')], [])
      expect(screen.getByText(/^Running · step 2 · 3:1\d$/)).toBeTruthy()
    })

    it("falls back to the stream's mark when the prompt has no time", () => {
      renderWith([user('u1'), tool('a')], [], Date.now() - 65_000)
      expect(screen.getByText(/^Running · step 1 · 1:0\d$/)).toBeTruthy()
    })
  })
})

describe('PhoneStatusLine', () => {
  it('takes no room while nothing is in it', () => {
    const { container } = render(<PhoneStatusLine>{null}</PhoneStatusLine>)
    const line = container.querySelector('[data-phone-status-line]') as HTMLElement
    expect(line.className).toContain('empty:hidden')
  })
})
