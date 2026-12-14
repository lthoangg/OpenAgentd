/** The run chip's menus: which the run has, and how the keys step through them. */
import { describe, expect, it } from 'bun:test'

import type { ProviderInfo, StoredCredential } from '@/api/client'
import type { ModelCatalogEntry } from '@/api/types'
import { runMenuFor, runMenuNeighbour, runMenus, runMenuStep } from '@/components/composer/run-menus'
import type { RunSettings } from '@/components/composer/useRunSettings'

function model(id: string, levels: string[]): ModelCatalogEntry {
  const [provider, name] = id.split(':')
  return { id, provider, model: name, vision: false, output_image: false, output_video: false, thinking_levels: levels, summary_trigger_tokens: 0, fast_mode: false }
}

const accounts = [{ id: 'a' }, { id: 'b' }] as StoredCredential[]
const providerInfo = { id: 'anthropic', label: 'Claude' } as ProviderInfo

function settings(over: Partial<RunSettings> = {}): RunSettings {
  return {
    agentName: 'code', agentModel: 'anthropic:sonnet', agentThinkingLevel: null,
    model: 'anthropic:sonnet', provider: 'anthropic', thinkingLevel: null,
    models: [model('anthropic:sonnet', ['low', 'high']), model('local:qwen', [])], modelsLoading: false,
    providerInfo: undefined, accounts: null, credentialId: null, pinnedAccount: null, inUseAccount: null,
    ...over,
  }
}

describe('runMenus', () => {
  it('lists the model, then thinking when the model has levels, then accounts when there is a choice', () => {
    expect(runMenus(settings())).toEqual(['model', 'thinking'])
    expect(runMenus(settings({ accounts, providerInfo }))).toEqual(['model', 'thinking', 'account'])
    expect(runMenus(settings({ model: 'local:qwen' }))).toEqual(['model'])
    // The placeholder list carries no levels yet.
    expect(runMenus(settings({ modelsLoading: true }))).toEqual(['model'])
  })

  it('opens a menu the run does not have as the model menu', () => {
    expect(runMenuFor(settings(), 'thinking')).toBe('thinking')
    expect(runMenuFor(settings(), 'account')).toBe('model')
    expect(runMenuFor(settings({ model: 'local:qwen' }), 'thinking')).toBe('model')
  })

  it('lets a step past a menu the run lacks go on to the next one it has that way', () => {
    const noLevels = settings({ model: 'local:qwen', accounts, providerInfo })
    expect(runMenuNeighbour('model', 1)).toBe('thinking')
    expect(runMenuNeighbour('model', -1)).toBe('account')
    expect(runMenuFor(noLevels, 'thinking', 1)).toBe('account')
    expect(runMenuFor(noLevels, 'thinking', -1)).toBe('model')
    expect(runMenuFor(settings({ model: 'local:qwen' }), 'account', -1)).toBe('model')
  })

  it('steps through the menus and wraps at the ends', () => {
    const all = settings({ accounts, providerInfo })
    expect(runMenuStep(all, 'model', 1)).toBe('thinking')
    expect(runMenuStep(all, 'account', 1)).toBe('model')
    expect(runMenuStep(all, 'model', -1)).toBe('account')
    expect(runMenuStep(settings({ model: 'local:qwen' }), 'model', 1)).toBe('model')
  })
})
