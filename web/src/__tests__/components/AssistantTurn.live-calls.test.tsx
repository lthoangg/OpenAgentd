/**
 * A finished turn is still while the running turn streams: a tool call
 * opening in the live turn re-renders only the turn it is in.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, render, screen } from '@testing-library/react'
import { Profiler } from 'react'
import { AssistantTurn } from '@/components/AssistantTurnFooter'
import { useAgentStore } from '@/stores/useAgentStore'
import { createDefaultAgentStream } from '@/stores/useAgentStore/defaults'
import { runOf } from '@/stores/useAgentStore/run-state'
import type { ContentBlock } from '@/api/types'

const FINISHED: ContentBlock[] = [{ id: 'old-1', type: 'text', content: 'an earlier answer' }]

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.resolve() }, configurable: true, writable: true })
  useAgentStore.setState({
    sessionId: 's1',
    leadName: 'lead',
    sessionRun: runOf(true),
    agentStreams: { lead: { ...createDefaultAgentStream(), status: 'working', currentBlocks: [] } },
  })
})
afterEach(() => {
  cleanup()
  useAgentStore.setState({ sessionId: null, sessionRun: runOf(false) })
})

describe('AssistantTurn: live tool calls', () => {
  it('does not re-render a finished turn when the running turn opens a tool call', () => {
    let renders = 0
    render(
      <Profiler id="finished" onRender={() => { renders += 1 }}>
        <AssistantTurn
          blocks={FINISHED}
          startIndex={0}
          finalizedCount={FINISHED.length}
          isWorking
          isTrailingTurn={false}
          totalBlocks={0}
          reader
          renderBlock={({ block }) => <div>{block.content}</div>}
        />
      </Profiler>,
    )
    const before = renders
    act(() => {
      useAgentStore.setState((s) => {
        s.agentStreams.lead.currentBlocks = [{ id: 'live-tool', type: 'tool', content: '', toolName: 'shell', toolCallId: 'call-live' }]
      })
    })
    expect(renders - before).toBe(0)
  })

  it('keeps a card that waits on the user out of the fold in an earlier turn of the running turn', () => {
    // A steer split the running turn: its ask_human call is in the turn
    // before the last, still waiting, with no question opened for it yet.
    const ask: ContentBlock = { id: 'ask-block', type: 'tool', content: 'the question card', toolName: 'ask_human', toolCallId: 'ask-1' }
    const blocks: ContentBlock[] = [
      { id: 'step', type: 'tool', content: 'a finished step', toolName: 'shell', toolCallId: 'sh-1', toolDone: true, toolResult: 'ok' },
      ask,
    ]
    useAgentStore.setState((s) => {
      s.agentStreams.lead.currentBlocks = [...blocks, { id: 'steer', type: 'user', content: 'also do this' }]
    })
    render(
      <AssistantTurn
        blocks={blocks}
        startIndex={0}
        finalizedCount={0}
        isWorking
        isTrailingTurn={false}
        totalBlocks={0}
        reader
        renderBlock={({ block }) => <div>{block.content}</div>}
      />,
    )
    expect(screen.getByText('the question card')).toBeTruthy()
  })

  it('does not re-render an earlier turn holding a waiting card when an unrelated tool call opens', () => {
    const ask: ContentBlock = { id: 'ask-block', type: 'tool', content: 'the question card', toolName: 'ask_human', toolCallId: 'ask-1' }
    useAgentStore.setState((s) => {
      s.agentStreams.lead.currentBlocks = [ask]
    })
    let renders = 0
    render(
      <Profiler id="earlier" onRender={() => { renders += 1 }}>
        <AssistantTurn
          blocks={[ask]}
          startIndex={0}
          finalizedCount={0}
          isWorking
          isTrailingTurn={false}
          totalBlocks={0}
          reader
          renderBlock={({ block }) => <div>{block.content}</div>}
        />
      </Profiler>,
    )
    const before = renders
    act(() => {
      useAgentStore.setState((s) => {
        s.agentStreams.lead.currentBlocks = [ask, { id: 'live-tool', type: 'tool', content: '', toolName: 'shell', toolCallId: 'call-live' }]
      })
    })
    expect(renders - before).toBe(0)
  })
})
