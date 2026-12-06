import { describe, expect, it } from 'bun:test'
import { latestHeadline } from '@/components/AgentChatView/TurnHeadline'
import type { AgentStoreState } from '@/stores/useAgentStore'

const state = (status: string, blocks: object[], currentBlocks: object[] = []) =>
  ({ leadName: 'lead', agentStreams: { lead: { status, blocks, currentBlocks } } }) as unknown as AgentStoreState

describe('latestHeadline', () => {
  it('is the first sentence of the latest finished answer', () => {
    expect(latestHeadline(state('idle', [
      { id: 'u', type: 'user', content: 'fix rounding' },
      { id: 't', type: 'text', content: 'Totals and tax now round to cents. Money is integer cents.' },
    ]))).toBe('Totals and tax now round to cents.')
  })

  it('is nothing while a turn runs or after a new prompt', () => {
    const answered = [{ id: 'u', type: 'user', content: 'go' }, { id: 't', type: 'text', content: 'Done.' }]
    expect(latestHeadline(state('working', answered))).toBeNull()
    expect(latestHeadline(state('idle', [...answered, { id: 'u2', type: 'user', content: 'again' }]))).toBeNull()
  })
})
