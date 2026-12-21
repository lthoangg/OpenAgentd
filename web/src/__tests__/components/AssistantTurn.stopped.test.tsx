import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AssistantTurn } from '@/components/AssistantTurnFooter'
import { useAgentStore } from '@/stores/useAgentStore'
import type { ContentBlock } from '@/api/types'

const initial = useAgentStore.getState()
let sent: Array<{ content: string; workspace: string }> = []

beforeEach(() => {
  sent = []
  useAgentStore.setState({
    _workspace: '/repo',
    sendMessage: async (content, _files, options) => {
      sent.push({ content, workspace: options.workspace })
      return true
    },
  })
})
afterEach(() => {
  cleanup()
  useAgentStore.setState(initial, true)
})

const stopped: ContentBlock[] = [
  { id: 't0', type: 'text', content: 'Working on it' },
  { id: 'c1', type: 'tool', content: '', toolName: 'shell', toolDone: true, turnInterrupted: true },
]

function renderTurn(blocks: ContentBlock[], { trailing = true, working = false } = {}) {
  return render(
    <AssistantTurn
      blocks={blocks}
      startIndex={0}
      finalizedCount={blocks.length}
      isWorking={working}
      isTrailingTurn={trailing}
      totalBlocks={blocks.length}
      renderBlock={({ block }) => <div>{block.content}</div>}
    />,
  )
}

describe('AssistantTurn — a stopped turn', () => {
  it('says it stopped, and Resume on the last turn sends "Continue"', async () => {
    renderTurn(stopped)
    expect(screen.getByRole('note', { name: 'Stopped' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => expect(sent).toEqual([{ content: 'Continue', workspace: '/repo' }]))
  })

  it('keeps the mark but offers no Resume once another prompt followed', () => {
    renderTurn(stopped, { trailing: false })
    expect(screen.getByRole('note', { name: 'Stopped' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull()
  })

  it('shows nothing on a turn that finished, or one still running', () => {
    renderTurn([{ id: 't0', type: 'text', content: 'Done.' }])
    expect(screen.queryByRole('note', { name: 'Stopped' })).toBeNull()
    cleanup()
    renderTurn(stopped, { working: true })
    expect(screen.queryByRole('note', { name: 'Stopped' })).toBeNull()
  })
})
