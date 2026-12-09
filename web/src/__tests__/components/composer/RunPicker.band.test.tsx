/**
 * The run picker's band and its phone sheet (mockups, decisions 1 and 5):
 * on a desktop the band under the list is titled "For <model>" and follows
 * the row the keys highlight (not the pointer), and the account list opens
 * beside the panel so the panel never grows; in the phone sheet the account
 * is a group in the list and Thinking is pinned at the foot, naming its model.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import type { ProviderInfo, StoredCredential } from '@/api/client'
import type { ModelCatalogEntry } from '@/api/types'
import { LEVEL_SAVE_DELAY_MS, RunPicker } from '@/components/composer/RunPicker'
import type { RunSettings } from '@/components/composer/useRunSettings'
import { resetHoverIntent } from '@/hooks/use-hover-intent'
import { queryKeys } from '@/queries'
import { useAgentStore } from '@/stores/useAgentStore'
import type { RunSettingsPatch } from '@/stores/useAgentStore/types'

afterEach(() => {
  cleanup()
  resetHoverIntent()
})

const setRun = mock(async (_patch: unknown) => true)

beforeEach(() => {
  setRun.mockClear()
  window.localStorage.clear()
  useAgentStore.setState({ setSessionRunSettings: setRun as (patch: RunSettingsPatch) => Promise<boolean> })
})

function model(id: string, levels: string[] = ['low', 'medium', 'high']): ModelCatalogEntry {
  const [provider, name] = id.split(':')
  return { id, provider, model: name, vision: false, output_image: false, output_video: false, thinking_levels: levels, summary_trigger_tokens: 0, fast_mode: false }
}

function credential(id: string, label: string, extra: Partial<StoredCredential> = {}): StoredCredential {
  return { id, label, disabled: false, kind: 'oauth', hint: null, settings: {}, status: 'ready', in_use: false, cooldown_until: null, cooldown_reason: null, ...extra }
}

const accounts = [credential('work', 'Work'), credential('home', 'Home', { status: 'cooling_down' })]
const providerInfo = { id: 'anthropic', label: 'Anthropic', stored_credentials: accounts, supports_credential_usage: false } as ProviderInfo

function settings(over: Partial<RunSettings> = {}): RunSettings {
  return {
    agentName: 'code',
    agentModel: 'anthropic:sonnet',
    agentThinkingLevel: null,
    model: 'anthropic:sonnet',
    provider: 'anthropic',
    thinkingLevel: 'medium',
    models: [model('anthropic:sonnet'), model('anthropic:opus', ['low', 'high', 'xhigh']), model('openai:gpt-5', ['minimal', 'high'])],
    modelsLoading: false,
    providerInfo,
    accounts,
    credentialId: 'work',
    pinnedAccount: accounts[0],
    inUseAccount: accounts[0],
    ...over,
  }
}

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(queryKeys.settings.providers(), { providers: [{ id: 'anthropic', label: 'Claude' }, { id: 'openai', label: 'OpenAI' }] })
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>)
}

const search = () => screen.getByRole('searchbox', { name: 'Search models' })
const band = () => document.querySelector('[data-run-picker-footer]') as HTMLElement
const thinking = () => screen.getByRole('radiogroup', { name: /^Thinking for / })
const levelNames = () => within(thinking()).getAllByRole('radio').map((r) => r.textContent)
const checkedLevel = () => within(thinking()).getAllByRole('radio').find((r) => r.getAttribute('aria-checked') === 'true')?.textContent

describe('RunPicker band (desktop)', () => {
  it('is titled For and the model it sets', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    expect(within(band()).getByText('For').nextElementSibling?.textContent).toBe('anthropic:sonnet')
  })

  it('follows the row the arrows highlight, without saving anything', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    fireEvent.keyDown(search(), { key: 'ArrowDown' })
    expect(thinking().getAttribute('aria-label')).toBe('Thinking for anthropic:opus')
    expect(levelNames()).toEqual(['Default', 'Low', 'High', 'Extra high'])
    // medium is not one of opus's levels: picking it would fall back to its own.
    expect(checkedLevel()).toBe('Default')
    expect(setRun).not.toHaveBeenCalled()
  })

  it('stays on its model while the pointer crosses the list on its way down', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    const gpt = screen.getByRole('option', { name: /gpt-5/ })
    fireEvent.mouseMove(gpt, { clientX: 20, clientY: 80 })
    fireEvent.mouseMove(gpt, { clientX: 22, clientY: 84 })
    expect(thinking().getAttribute('aria-label')).toBe('Thinking for anthropic:sonnet')
  })

  it("picks the band's model first when a level is clicked for it", async () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    fireEvent.keyDown(search(), { key: 'ArrowDown' })
    fireEvent.click(within(thinking()).getByRole('radio', { name: 'Extra high' }))
    expect(setRun).toHaveBeenCalledWith({ model: 'anthropic:opus', thinkingLevel: null })
    expect(screen.getByRole('option', { name: /opus/ }).getAttribute('aria-selected')).toBe('true')
    await act(async () => { await new Promise((r) => setTimeout(r, LEVEL_SAVE_DELAY_MS + 50)) })
    expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: 'xhigh' })
  })

  it('opens the account list beside the panel, and Escape closes only that list', async () => {
    const onDone = mock(() => {})
    wrap(<RunPicker settings={settings()} focus="model" onDone={onDone} />)
    const row = screen.getByRole('button', { name: /^Account/ })
    expect(row.textContent).toContain('Work')
    fireEvent.click(row)
    const menu = document.querySelector('[data-run-account-menu]') as HTMLElement
    expect(menu).toBeTruthy()
    expect(band().contains(within(menu).getByRole('radiogroup', { name: 'Anthropic account' }))).toBe(true)
    // Beside the panel: positioned out of the band's flow, so nothing under it moves.
    expect(menu.className).toContain('absolute')
    const keyed = within(menu).getByRole('radio', { name: /Home/ })
    fireEvent.keyDown(keyed, { key: 'Escape' })
    expect(document.querySelector('[data-run-account-menu]')).toBeNull()
    expect(onDone).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(row)
  })

  it('closes the account list once an account is picked, keeping the picker open', () => {
    const onDone = mock(() => {})
    wrap(<RunPicker settings={settings()} focus="model" onDone={onDone} />)
    fireEvent.click(screen.getByRole('button', { name: /^Account/ }))
    fireEvent.click(within(document.querySelector('[data-run-account-menu]') as HTMLElement).getByRole('radio', { name: /Home/ }))
    expect(setRun).toHaveBeenLastCalledWith({ credentialId: 'home' })
    expect(document.querySelector('[data-run-account-menu]')).toBeNull()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('closes the account list on a press elsewhere in the picker', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /^Account/ }))
    fireEvent.pointerDown(search())
    expect(document.querySelector('[data-run-account-menu]')).toBeNull()
  })
})

describe('RunPicker phone sheet', () => {
  it('is titled Model', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} touch />)
    expect(screen.getByRole('heading', { name: 'Model' })).toBeTruthy()
  })

  it('lists the accounts as a group under the models, with nothing to open', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} touch />)
    expect(screen.queryByRole('button', { name: /^Account/ })).toBeNull()
    const group = screen.getByRole('radiogroup', { name: 'Anthropic account' })
    expect(within(group).getByRole('radio', { name: /Work/ }).getAttribute('aria-checked')).toBe('true')
    expect(group.textContent).toContain('Cooling down')
    fireEvent.click(within(group).getByRole('radio', { name: /Home/ }))
    expect(setRun).toHaveBeenLastCalledWith({ credentialId: 'home' })
    // The account group comes before the pinned Thinking footer.
    expect(group.compareDocumentPosition(band()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('pins Thinking at the foot, naming the model it sets, at touch size', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} touch />)
    expect(band().textContent).toContain('Thinking for')
    expect(within(band()).getByText('anthropic:sonnet')).toBeTruthy()
    expect(band().contains(thinking())).toBe(true)
    expect(within(thinking()).getAllByRole('radio')[0].className).toContain('phone:min-h-(--phone-control)')
  })
})
