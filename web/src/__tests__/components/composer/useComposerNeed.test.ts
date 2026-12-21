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
    expect(runStoppedError(state('idle', [{ id: 'u', type: 'user', content: 'go' }, providerError]))).toMatchObject({
      id: 'e1',
      message: 'The model provider refused the request: rate limit reached.',
      detail: '429 · anthropic',
      switchFirst: false,
      resetsAt: null,
    })
  })

  it('leads a hosted model refusal with another model, with its reset time and no raw code', () => {
    const capped = {
      id: 'e2', type: 'provider_status', content: '',
      extra: { status: 'error', title: 'Hosted model', message: "The hosted model's allowance is used up. Pick another model to keep working now.", code: 'usage_limit_reached', resets_at: 1797783068 },
    } as unknown as ContentBlock
    const stopped = runStoppedError(state('idle', [{ id: 'u', type: 'user', content: 'go' }, capped]))
    expect(stopped).toMatchObject({ id: 'e2', detail: null, switchFirst: true, resetsAt: 1797783068 })
    expect(stopped?.copyText).toContain('usage_limit_reached')
    for (const code of ['model_access_required', 'hosted_model_off', 'hosted_model_unavailable', 'allowance_ended']) {
      const refused = { ...capped, extra: { ...capped.extra, code, resets_at: undefined } } as unknown as ContentBlock
      expect(runStoppedError(state('idle', [refused]))).toMatchObject({ detail: null, switchFirst: true, resetsAt: null })
    }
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
