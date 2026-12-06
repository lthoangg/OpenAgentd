/** What takes the composer's place: the open question, a plan to approve, or the error a run stopped on. */
import { describe, expect, it } from 'bun:test'
import { runStoppedError } from '@/components/composer/useComposerNeed'
import type { AgentStoreState } from '@/stores/useAgentStore'
import type { ContentBlock } from '@/api/types'

function state(status: string, blocks: Partial<ContentBlock>[], lastError: string | null = null): AgentStoreState {
  return {
    leadName: 'lead',
    agentStreams: { lead: { status, lastError, blocks: blocks as ContentBlock[], currentBlocks: [] } },
  } as unknown as AgentStoreState
}

const providerError = { id: 'e1', type: 'provider_status', content: 'rate limit reached', extra: { status: 'error', message: 'The model provider refused the request: rate limit reached.', status_code: 429, provider: 'anthropic' } } as unknown as ContentBlock

describe('runStoppedError', () => {
  it('names the provider error a finished turn ended on, with its raw detail', () => {
    expect(runStoppedError(state('idle', [{ id: 'u', type: 'user', content: 'go' }, providerError]))).toEqual({
      id: 'e1',
      message: 'The model provider refused the request: rate limit reached.',
      detail: '429 · anthropic',
    })
  })

  it('takes the run error when no block shows it', () => {
    expect(runStoppedError(state('error', [{ id: 'u', type: 'user', content: 'go' }], 'Connection reset'))).toMatchObject({ message: 'Connection reset', detail: null })
  })

  it('is nothing while the run goes, after a good turn, or once a new prompt follows the error', () => {
    expect(runStoppedError(state('working', [providerError]))).toBeNull()
    expect(runStoppedError(state('idle', [{ id: 't', type: 'text', content: 'done' }]))).toBeNull()
    expect(runStoppedError(state('idle', [providerError, { id: 'u2', type: 'user', content: 'again' }]))).toBeNull()
  })
})
