/**
 * The run chip on a desktop: model, thinking level and account are parts of
 * their own, each opening its own menu above it, and the keys move between
 * the menus as in a menu bar. Driven through the real store and
 * ``useRunSettings``, so a pick shows in the next menu at once.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { ProviderInfo, StoredCredential } from '@/api/client'
import type { ModelCatalogEntry } from '@/api/types'
import { RunChip } from '@/components/composer/RunChip'
import { useRunSettings } from '@/components/composer/useRunSettings'
import { resetHoverIntent } from '@/hooks/use-hover-intent'
import { queryKeys } from '@/queries'
import { agentRegistryQueryOptions } from '@/queries/agent-registry'
import { isOverlayOpen, runPickerFocusOf } from '@/stores/overlay-state'
import { useAgentStore } from '@/stores/useAgentStore'
import { useUIStore } from '@/stores/useUIStore'

const WORKSPACE = '/repo'

function model(id: string, levels: string[] = ['low', 'high']): ModelCatalogEntry {
  const [provider, name] = id.split(':')
  return { id, provider, model: name, vision: false, output_image: false, output_video: false, thinking_levels: levels, summary_trigger_tokens: 0 }
}

function credential(id: string, label: string): StoredCredential {
  return { id, label, disabled: false, kind: 'oauth', hint: null, settings: {}, status: 'ready', backup: false, next: false, cooldown_until: null, cooldown_reason: null }
}

function provider(id: string, label: string, accounts: StoredCredential[]): ProviderInfo {
  return { id, label, stored_credentials: accounts, supports_multiple_credentials: true, supports_credential_usage: false } as unknown as ProviderInfo
}

function Harness() {
  const settings = useRunSettings(WORKSPACE)
  return (
    <div>
      <textarea aria-label="Message input" />
      <RunChip settings={settings} />
    </div>
  )
}

function mount(models = [model('anthropic:sonnet'), model('codex:gpt-5'), model('local:qwen', [])]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(queryKeys.settings.providers(), {
    providers: [
      provider('anthropic', 'Claude', [credential('c1', 'Claude Work'), credential('c2', 'Claude Home')]),
      provider('codex', 'Codex', [credential('x1', 'Codex Team'), credential('x2', 'Codex Personal')]),
      provider('local', 'Local', []),
    ],
  })
  client.setQueryData(queryKeys.agentFiles.registry(), { models })
  client.setQueryData(agentRegistryQueryOptions(WORKSPACE).queryKey, { agents: [{ name: 'code', model: 'anthropic:sonnet', thinking_level: 'high' }] })
  render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  )
}

const part = (name: 'model' | 'thinking' | 'account') => document.querySelector(`[data-run-chip-part="${name}"]`) as HTMLElement | null
const openMenu = () => (isOverlayOpen(useUIStore.getState(), 'runPicker') ? runPickerFocusOf(useUIStore.getState().uiOverlay) : null)
// The menus load lazily (lib/lazy-surface): wait for them the first time.
const search = () => screen.findByRole('searchbox', { name: 'Search models' }) as Promise<HTMLInputElement>
const thinking = () => screen.findByRole('radiogroup', { name: /^Thinking for / })
const accounts = () => screen.findByRole('radiogroup', { name: /account$/ })

async function frame() {
  await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
}

beforeEach(() => {
  window.localStorage.clear()
  globalThis.fetch = mock(async () => new Response('{}')) as unknown as typeof fetch
  useAgentStore.setState({ sessionId: null, sessionModel: null, sessionThinkingLevel: null, sessionCredentialId: null })
  useUIStore.getState().closeAll()
})

afterEach(() => {
  cleanup()
  resetHoverIntent()
})

describe('RunChip menus (desktop)', () => {
  it('names model, level and account as parts of their own, each with its own name', () => {
    mount()
    expect(part('model')?.getAttribute('aria-label')).toMatch(/^Model anthropic:sonnet\. Change \((⌘|Ctrl\+)\.\)$/)
    expect(part('thinking')?.getAttribute('aria-label')).toMatch(/^Thinking High\. Change \((⌘⇧|Ctrl\+Shift\+)\.\)$/)
    expect(part('account')?.getAttribute('aria-label')).toBe('Account Claude Work. Change')
  })

  it('opens each menu from its own part, one at a time', async () => {
    mount()
    fireEvent.click(part('thinking')!)
    expect(openMenu()).toBe('thinking')
    expect(await screen.findByRole('dialog', { name: 'Thinking level' })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Model' })).toBeNull()

    fireEvent.mouseDown(part('account')!)
    fireEvent.click(part('account')!)
    expect(openMenu()).toBe('account')
    expect(await screen.findByRole('dialog', { name: 'Account' })).toBeTruthy()
    expect((await accounts()).getAttribute('aria-label')).toBe('Claude account')
  })

  it('sets a model and its level from the keyboard: search, →, a digit', async () => {
    mount()
    act(() => useUIStore.getState().openRunPicker('model'))
    await frame()
    fireEvent.change(await search(), { target: { value: 'gpt' } })
    fireEvent.keyDown(await search(), { key: 'ArrowRight' })
    expect(useAgentStore.getState().sessionModel).toBe('codex:gpt-5')
    expect(openMenu()).toBe('thinking')
    expect((await thinking()).getAttribute('aria-label')).toBe('Thinking for codex:gpt-5')
    fireEvent.keyDown(await thinking(), { key: '1' })
    expect(useAgentStore.getState().sessionThinkingLevel).toBe('low')
    expect(openMenu()).toBeNull()
  })

  it("shows the new provider's accounts once its model is picked", async () => {
    mount()
    act(() => useUIStore.getState().openRunPicker('model'))
    fireEvent.click(within(await screen.findByRole('listbox', { name: 'Models' })).getByRole('option', { name: /gpt-5/ }))
    expect(openMenu()).toBeNull()
    expect(part('account')?.textContent).toContain('Codex Team')
    fireEvent.click(part('account')!)
    expect((await accounts()).getAttribute('aria-label')).toBe('Codex account')
    fireEvent.click(within(await accounts()).getByRole('radio', { name: /Codex Personal/ }))
    expect(useAgentStore.getState().sessionCredentialId).toBe('x2')
    expect(openMenu()).toBeNull()
  })

  it("steps from the model menu to the new model's next menu, not the old one's", async () => {
    // gpt-5 has no levels here, so → from its search lands on Codex's accounts.
    mount([model('anthropic:sonnet'), model('codex:gpt-5', []), model('local:qwen', [])])
    act(() => useUIStore.getState().openRunPicker('model'))
    fireEvent.change(await search(), { target: { value: 'gpt' } })
    fireEvent.keyDown(await search(), { key: 'ArrowRight' })
    expect((await accounts()).getAttribute('aria-label')).toBe('Codex account')
    expect(useAgentStore.getState().sessionModel).toBe('codex:gpt-5')
  })

  it('moves between the menus with ← and →, wrapping at the ends', async () => {
    mount()
    act(() => useUIStore.getState().openRunPicker('thinking'))
    fireEvent.keyDown(await thinking(), { key: 'ArrowRight' })
    expect(openMenu()).toBe('account')
    fireEvent.keyDown(await accounts(), { key: 'ArrowRight' })
    expect(openMenu()).toBe('model')
    fireEvent.keyDown(await search(), { key: 'ArrowLeft' })
    expect(openMenu()).toBe('account')
  })

  it('keeps the menus open while moving between them, and Escape closes them', async () => {
    mount()
    act(() => useUIStore.getState().openRunPicker('thinking'))
    await screen.findByRole('dialog', { name: 'Thinking level' })
    act(() => useUIStore.getState().openRunPicker('account'))
    expect(await screen.findByRole('dialog', { name: 'Account' })).toBeTruthy()
    expect(openMenu()).toBe('account')
    await accounts()
    await frame()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(openMenu()).toBeNull()
  })

  it('has no thinking part for a model without levels, and opens the model menu for it instead', async () => {
    mount()
    act(() => { void useAgentStore.getState().setSessionRunSettings({ model: 'local:qwen' }) })
    expect(part('thinking')).toBeNull()
    expect(part('account')).toBeNull()
    act(() => useUIStore.getState().openRunPicker('thinking'))
    expect(await screen.findByRole('dialog', { name: 'Model' })).toBeTruthy()
  })

  it('names no missing model while the agent is still being read', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
    render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>)
    expect(part('model')!.getAttribute('aria-label')).toMatch(/^Model loading\. /)
    expect(document.querySelector('[data-run-chip]')!.textContent).not.toContain('No model')

    act(() => client.setQueryData(agentRegistryQueryOptions(WORKSPACE).queryKey, { agents: [{ name: 'code', model: null, thinking_level: null }] } as never))
    expect(await screen.findByText('No model')).toBeTruthy()
  })
})
