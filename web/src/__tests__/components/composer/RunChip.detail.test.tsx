/**
 * The run chip under the Detail setting: Full and Simple both name the
 * model, the thinking level and the account. Simple folds the transcript,
 * not the settings the next message runs with.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { RunChip } from '@/components/composer/RunChip'
import type { RunSettings } from '@/components/composer/useRunSettings'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'

afterEach(() => {
  cleanup()
  useDisplayPrefsStore.setState({ transcriptStyle: 'detailed' })
})

function settings(): RunSettings {
  return {
    agentName: 'code', agentModel: 'openai:gpt-6-luna', agentThinkingLevel: null,
    model: 'openai:gpt-6-luna', provider: 'openai', thinkingLevel: 'low',
    models: [], modelsLoading: false, providerInfo: undefined,
    accounts: null, credentialId: null, pinnedAccount: null,
    inUseAccount: { id: 'cred-1', label: 'work' } as RunSettings['inUseAccount'],
  }
}

function renderChip(overrides: Partial<RunSettings> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  render(<QueryClientProvider client={client}><RunChip settings={{ ...settings(), ...overrides }} /></QueryClientProvider>)
  return screen.getByRole('button', { name: /^Model / })
}

const part = (name: 'thinking' | 'account') => document.querySelector(`[data-run-chip-part="${name}"]`)

describe('RunChip and the Detail setting', () => {
  it('in Full names the model, the thinking level and the account', () => {
    const chip = renderChip()
    expect(chip.textContent).toContain('gpt-6-luna')
    expect(part('thinking')?.textContent).toBe('Low')
    expect(part('account')?.textContent).toBe('work')
  })

  it('in Simple still names the model, the thinking level and the account', () => {
    useDisplayPrefsStore.setState({ transcriptStyle: 'reader' })
    const chip = renderChip()
    expect(chip.textContent).toContain('gpt-6-luna')
    expect(part('thinking')?.getAttribute('aria-label')).toMatch(/^Thinking Low\. Change/)
    expect(part('account')?.getAttribute('aria-label')).toBe('Account work. Change')
  })

  it('reads "No model" on a new install, never an empty model', () => {
    const chip = renderChip({ model: null, agentModel: null, thinkingLevel: null, inUseAccount: null })

    expect(chip.textContent).toBe('No model')
    expect(chip.getAttribute('aria-label')).toContain('Model not set')
    expect(part('thinking')).toBeNull()
    expect(part('account')).toBeNull()
  })
})
