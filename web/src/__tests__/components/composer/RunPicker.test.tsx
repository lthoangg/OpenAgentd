/**
 * The run picker: model, thinking level and account for the next message,
 * each saved on the session as it is picked. Models on the first page; a
 * model's levels and accounts on a second page it opens.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import type { ProviderInfo, ProviderUsageResponse, StoredCredential } from '@/api/client'
import type { ModelCatalogEntry } from '@/api/types'
import { RunPicker } from '@/components/composer/RunPicker'
import type { RunSettings } from '@/components/composer/useRunSettings'
import { resetHoverIntent } from '@/hooks/use-hover-intent'
import { queryKeys } from '@/queries'
import { useAgentStore } from '@/stores/useAgentStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import type { RunSettingsPatch } from '@/stores/useAgentStore/types'

afterEach(() => {
  cleanup()
  resetHoverIntent()
})

const setRun = mock(async (_patch: unknown) => true)
const lastPatch = (i = 0) => setRun.mock.calls[i][0] as RunSettingsPatch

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

function settings(over: Partial<RunSettings> = {}): RunSettings {
  return {
    agentName: 'code',
    agentModel: 'anthropic:sonnet',
    agentThinkingLevel: 'medium',
    model: 'anthropic:sonnet',
    provider: 'anthropic',
    thinkingLevel: 'medium',
    models: [model('anthropic:sonnet'), model('anthropic:opus'), model('openai:gpt-5', ['minimal', 'high'])],
    modelsLoading: false,
    providerInfo: undefined,
    accounts: null,
    credentialId: null,
    pinnedAccount: null,
    inUseAccount: null,
    ...over,
  }
}

function wrap(node: ReactNode) {
  // The providers list is loaded, as in the app: headings use its display names.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(queryKeys.settings.providers(), {
    providers: [
      { id: 'anthropic', label: 'Claude' },
      { id: 'openai', label: 'OpenAI' },
      { id: 'agy', label: 'Antigravity' },
    ],
  })
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>)
}

async function frame() {
  await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
}

const search = () => screen.getByRole('searchbox', { name: 'Search models' })
const levelList = () => screen.getByRole('listbox', { name: /^Thinking for / })
const levelNames = () => Array.from(levelList().querySelectorAll('[role="option"]')).map((o) => o.textContent)

/** The account picker (the running model's page) with each account's usage already in the cache, so no request goes out. */
function renderAccounts(usageByAccount: Record<string, ProviderUsageResponse['limits']>) {
  const accounts = Object.keys(usageByAccount).map((id) => credential(id, id[0].toUpperCase() + id.slice(1)))
  const providerInfo = { id: 'openai', label: 'OpenAI', stored_credentials: accounts, supports_credential_usage: true } as ProviderInfo
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  for (const [id, limits] of Object.entries(usageByAccount)) {
    client.setQueryData(queryKeys.settings.providerUsage('openai', id), { provider: 'openai', limits } satisfies ProviderUsageResponse)
  }
  render(
    <QueryClientProvider client={client}>
      <RunPicker settings={settings({ accounts, providerInfo, model: 'openai:gpt-5', provider: 'openai', thinkingLevel: null })} focus="thinking" onDone={() => {}} />
    </QueryClientProvider>,
  )
  return (id: string) => screen.getByRole('radio', { name: new RegExp(id, 'i') })
}

describe('RunPicker', () => {
  describe('account quota', () => {
    it('shows every window of the main limit in % used, as Settings → Models does', () => {
      const row = renderAccounts({
        work: [{ primary: { used_percent: 12, window_minutes: 300 }, secondary: { used_percent: 64, window_minutes: 10_080 } }],
        home: [],
      })
      expect(row('Work').textContent).toContain('5h 12% · 7d 64%')
      expect(row('Home').textContent).not.toContain('%')
    })

    it('puts the limit that was hit in red and one close to it in orange, with reset times in the tooltip', () => {
      const now = Date.now() / 1000
      renderAccounts({
        work: [{ primary: { used_percent: 100, window_minutes: 300, resets_at: now + 3 * 3600 }, secondary: { used_percent: 92, window_minutes: 10_080 } }],
        home: [],
      })
      expect(screen.getByText('5h 100%').className).toContain('text-(--color-error)')
      expect(screen.getByText('7d 92%').className).toContain('text-(--accent-orange-text)')
      const title = screen.getByText('5h 100%').closest('[data-account-usage]')?.getAttribute('title') ?? ''
      expect(title).toMatch(/^5-hour limit reached, resets in [23]h/)
      expect(title).toContain('Weekly limit 92% used')
    })

    it("keeps another model's limit out of the row, in the tooltip", () => {
      renderAccounts({
        work: [
          { limit_id: 'codex', primary: { used_percent: 20, window_minutes: 300 } },
          { limit_id: 'spark', limit_name: 'GPT-5.3-Codex-Spark', primary: { used_percent: 100, window_minutes: 300 } },
        ],
        home: [],
      })
      const usage = screen.getByText('5h 20%').closest('[data-account-usage]') as HTMLElement
      expect(usage.textContent).toBe('5h 20%')
      expect(usage.getAttribute('title')).toContain('GPT-5.3-Codex-Spark 5-hour limit reached')
    })

    it('shows a spend cap on an Enterprise account with no windows', () => {
      const row = renderAccounts({
        work: [{ plan_type: 'enterprise', spend: { reached: false, currency: 'USD', limit: 50, used: 38, remaining: 12, used_percent: 76 } }],
        home: [{ primary: { used_percent: 10 } }],
      })
      expect(row('Work').textContent).toContain('$38.00 of $50.00 used')
    })

    it('shows credits beside the windows, and an empty account in red', () => {
      const row = renderAccounts({
        work: [{ primary: { used_percent: 30, window_minutes: 300 }, credits: { has_credits: true, unlimited: false, balance: '$84.50' } }],
        home: [{ credits: { has_credits: true, unlimited: true, balance: null } }],
        spare: [{ credits: { has_credits: false, unlimited: false, balance: null } }],
      })
      expect(row('Work').textContent).toContain('5h 30% · $84.50 left')
      expect(row('Home').textContent).toContain('Unlimited')
      expect(screen.getByText('No credits left').className).toContain('text-(--color-error)')
      expect(row('Spare').textContent).toContain('No credits left')
    })

    it('says Limit reached in the error tone, between the label and the check', () => {
      const row = renderAccounts({ work: [{ spend: { reached: true } }], home: [] })
      const state = screen.getByText('Limit reached')
      expect(state.className).toContain('text-(--color-error)')
      const parts = Array.from(row('Work').children)
      expect(parts[0].textContent).toBe('Work')
      expect(parts[1].contains(state)).toBe(true)
    })

    // A Codex account whose credits ran out still runs on its plan's windows.
    it('shows the windows and empty credits in orange, not red, when only the credits are spent', () => {
      const row = renderAccounts({
        work: [{ primary: { used_percent: 20, window_minutes: 300 }, credits: { has_credits: false, unlimited: false, balance: null }, spend: { reached: true } }],
        home: [],
      })
      expect(row('Work').textContent).toContain('5h 20% · No credits left')
      expect(screen.queryByText('Limit reached')).toBeNull()
      expect(screen.getByText('No credits left').className).toContain('text-(--accent-orange-text)')
    })

    it('hides empty credits a plan without credits reports beside windows with room, and truncates a long balance', () => {
      renderAccounts({
        work: [{ primary: { used_percent: 20, window_minutes: 300 }, credits: { has_credits: false, unlimited: false, balance: '0' } }],
        home: [{ credits: { has_credits: true, unlimited: true, balance: 'Unlimited until the end of the billing period' } }],
      })
      expect((screen.getByText('5h 20%').closest('[data-account-usage]') as HTMLElement).textContent).toBe('5h 20%')
      const long = screen.getByText('Unlimited until the end of the billing period').closest('[data-account-usage]') as HTMLElement
      expect(long.className).toContain('truncate')
      expect(long.getAttribute('title')).toBe('Credits: Unlimited until the end of the billing period')
    })
  })

  it("lists every model by its name under its provider's heading and marks the one that runs", () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    const options = screen.getAllByRole('option')
    expect(options.map((o) => o.textContent?.replace(/default$/, ''))).toEqual(['sonnet', 'opus', 'gpt-5'])
    expect(options[0].getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('Claude')).toBeTruthy()
    expect(screen.getByText('OpenAI')).toBeTruthy()
    expect(screen.queryByText('anthropic')).toBeNull()
  })

  it('opens on the model that runs, not the first row', () => {
    wrap(<RunPicker settings={settings({ model: 'openai:gpt-5', provider: 'openai' })} focus="model" onDone={() => {}} />)
    const highlighted = screen.getAllByRole('option').filter((o) => o.hasAttribute('data-highlighted'))
    expect(highlighted.map((o) => o.textContent)).toEqual(['gpt-5'])
    expect(document.getElementById(search().getAttribute('aria-activedescendant') ?? '')?.textContent).toBe('gpt-5')
  })

  it('lights only the row the keys mark: a parked pointer never lights a second, on either page', () => {
    // ``oa-menu-item-keyed`` turns off the CSS hover highlight (index.css), as in the palette.
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    for (const option of screen.getAllByRole('option')) expect(option.className).toContain('oa-menu-item-keyed')
    fireEvent.keyDown(search(), { key: 'Enter' })
    for (const option of within(levelList()).getAllByRole('option')) expect(option.className).toContain('oa-menu-item-keyed')
  })

  it('saves the highlighted model with Enter and opens its levels, without closing', async () => {
    const onDone = mock(() => {})
    wrap(<RunPicker settings={settings({ model: 'anthropic:opus' })} focus="model" onDone={onDone} />)
    fireEvent.keyDown(search(), { key: 'Enter' })
    expect(lastPatch().model).toBe('anthropic:opus')
    expect(onDone).not.toHaveBeenCalled()
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(levelList().getAttribute('aria-label')).toBe('Thinking for anthropic:opus')
    // The keys go to the level list.
    await frame()
    expect(document.activeElement).toBe(levelList())
  })

  it('opens the highlighted model\'s levels with → once the caret is at the end of the search', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    const input = search() as HTMLInputElement
    fireEvent.change(input, { target: { value: 'gpt' } })
    // Mid-query, → only moves the caret.
    input.setSelectionRange(1, 1)
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    expect(setRun).not.toHaveBeenCalled()
    input.setSelectionRange(3, 3)
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    expect(lastPatch().model).toBe('openai:gpt-5')
    expect(levelNames()).toEqual(["Defaultmodel's own level", 'Minimal', 'High'])
  })

  it('marks the models that open a page with a chevron', () => {
    wrap(<RunPicker settings={settings({ models: [model('anthropic:sonnet'), model('local:qwen', [])] })} focus="model" onDone={() => {}} />)
    expect(screen.getByRole('option', { name: /sonnet/ }).querySelector('[data-opens-page]')).not.toBeNull()
    expect(screen.getByRole('option', { name: /qwen/ }).querySelector('[data-opens-page]')).toBeNull()
  })

  it('picks a model with no levels and one account and closes', () => {
    const onDone = mock(() => {})
    wrap(<RunPicker settings={settings({ models: [model('anthropic:sonnet'), model('local:qwen', [])] })} focus="model" onDone={onDone} />)
    fireEvent.click(screen.getByRole('option', { name: /qwen/ }))
    expect(lastPatch().model).toBe('local:qwen')
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('listbox', { name: /^Thinking for / })).toBeNull()
  })

  it('picks a level with ↑/↓ and Enter, saves it and closes', () => {
    const onDone = mock(() => {})
    wrap(<RunPicker settings={settings()} focus="model" onDone={onDone} />)
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    // Opens on the level kept from the last model.
    const highlighted = () => levelList().querySelector('[data-highlighted]')?.textContent
    expect(highlighted()).toBe('Medium')
    fireEvent.keyDown(levelList(), { key: 'ArrowDown' })
    expect(highlighted()).toBe('High')
    fireEvent.keyDown(levelList(), { key: 'Enter' })
    expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: 'high' })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('goes back to the models with ← or Backspace, keeping the search and the model highlighted', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    fireEvent.change(search(), { target: { value: 'o' } })
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    fireEvent.keyDown(levelList(), { key: 'ArrowLeft' })
    expect((search() as HTMLInputElement).value).toBe('o')
    expect(screen.getAllByRole('option').filter((o) => o.hasAttribute('data-highlighted')).map((o) => o.textContent)).toEqual(['opusClaude'])

    fireEvent.keyDown(search(), { key: 'Enter' })
    fireEvent.keyDown(levelList(), { key: 'Backspace' })
    expect(screen.getByRole('searchbox', { name: 'Search models' })).toBeTruthy()
  })

  it('goes back from the back chip, which names the model', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Back to models (anthropic:opus)' }))
    expect(screen.getByRole('listbox', { name: 'Models' })).toBeTruthy()
  })

  it('puts the caret at the end of the kept search on the way back, so → opens the page again', async () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    fireEvent.change(search(), { target: { value: 'opus' } })
    fireEvent.keyDown(search(), { key: 'Enter' })
    fireEvent.keyDown(levelList(), { key: 'ArrowLeft' })
    await frame()
    const input = search() as HTMLInputElement
    expect(document.activeElement).toBe(input)
    expect([input.selectionStart, input.selectionEnd]).toEqual([4, 4])
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    expect(levelList().getAttribute('aria-label')).toBe('Thinking for anthropic:opus')
  })

  it('opens on the running model\'s levels from /think', () => {
    wrap(<RunPicker settings={settings({ thinkingLevel: 'high', agentThinkingLevel: null })} focus="thinking" onDone={() => {}} />)
    expect(levelList().getAttribute('aria-label')).toBe('Thinking for anthropic:sonnet')
    expect(screen.getByRole('option', { name: /High/ }).getAttribute('aria-selected')).toBe('true')
  })

  it('keeps page 1\'s height on the levels page, so the popover does not jump', () => {
    const { container } = wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    const root = container.querySelector('[data-run-picker]') as HTMLElement
    root.getBoundingClientRect = () => ({ height: 300 }) as DOMRect
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    expect((container.querySelector('[data-run-picker-page="levels"]') as HTMLElement).style.minHeight).toBe('300px')
  })

  it('taps a level in the phone sheet to pick it and close, on a full-height row', () => {
    const onDone = mock(() => {})
    wrap(<RunPicker settings={settings()} focus="model" onDone={onDone} touch />)
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    const low = screen.getByRole('option', { name: /Low/ })
    expect(low.className).toContain('min-h-(--phone-control)')
    fireEvent.click(low)
    expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: 'low' })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('has no Reset to default or Make default', () => {
    wrap(<RunPicker settings={settings({ model: 'anthropic:opus' })} focus="model" onDone={() => {}} />)
    expect(screen.queryByRole('button', { name: /Reset to default/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Make default/ })).toBeNull()
    fireEvent.keyDown(search(), { key: 'Enter' })
    expect(screen.queryByRole('button', { name: /Reset to default/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Make default/ })).toBeNull()
  })

  it('drops the provider: prefix from rows: the model part is all a row shows', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    expect(screen.queryByText('anthropic:')).toBeNull()
    expect(screen.getByRole('listbox', { name: 'Models' }).textContent).not.toContain(':')
    const line = screen.getAllByRole('option')[0].querySelector('.font-mono') as HTMLElement
    expect(line.textContent).toBe('sonnet')
    expect(line.className).toContain('h-[1lh]')
  })

  it('saves another model on the session and keeps a level it supports', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    expect(setRun).toHaveBeenCalledWith({ model: 'anthropic:opus', thinkingLevel: 'medium' })
  })

  it('moves to Auto when the model comes from another provider', () => {
    wrap(<RunPicker settings={settings({ credentialId: 'work' })} focus="model" onDone={() => {}} />)
    fireEvent.click(screen.getByRole('option', { name: /gpt-5/ }))
    expect(setRun).toHaveBeenCalledWith({ model: 'openai:gpt-5', thinkingLevel: null, credentialId: null })
  })

  it('stores the agent default as no override', () => {
    wrap(<RunPicker settings={settings({ model: 'anthropic:opus' })} focus="model" onDone={() => {}} />)
    fireEvent.click(screen.getByRole('option', { name: /sonnet/ }))
    expect(lastPatch().model).toBeNull()
  })

  it('searches, and Enter picks the match and opens its levels', async () => {
    const onDone = mock(() => {})
    wrap(<RunPicker settings={settings()} focus="model" onDone={onDone} />)
    await frame()
    expect(document.activeElement).toBe(search())
    fireEvent.change(search(), { target: { value: 'gpt' } })
    fireEvent.keyDown(search(), { key: 'Enter' })
    expect(lastPatch().model).toBe('openai:gpt-5')
    expect(onDone).not.toHaveBeenCalled()
    expect(levelList().getAttribute('aria-label')).toBe('Thinking for openai:gpt-5')
  })

  // The palette, Settings' model field and the @ picker all match loosely.
  it('finds a model by a loose query, as the other pickers do', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search models' }), { target: { value: 'gpt5' } })

    // Ranked results have no heading: the provider's name trails the row.
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['gpt-5OpenAI'])
  })

  it('ranks the closest match first, in one list without provider headings, so Enter picks it', () => {
    const onDone = mock(() => {})
    const models = [model('agy:antigravity-claude-opus-4-6-thinking'), model('anthropic:sonnet'), model('anthropic:opus')]
    wrap(<RunPicker settings={settings({ models })} focus="model" onDone={onDone} />)

    fireEvent.change(search(), { target: { value: 'opus' } })

    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['opusClaude', 'antigravity-claude-opus-4-6-thinkingAntigravity'])
    // No provider headings in ranked results.
    expect(document.querySelector('[role="listbox"] .select-none')).toBeNull()
    fireEvent.keyDown(search(), { key: 'Enter' })
    expect(lastPatch().model).toBe('anthropic:opus')
  })

  // The picker opens upward from the chip: a list that shrank as a search
  // narrowed it moved the search field down under the typing.
  it('keeps the list as tall as it was while a search narrows it', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    const list = screen.getByRole('listbox', { name: 'Models' })
    list.getBoundingClientRect = () => ({ height: 240 }) as DOMRect

    fireEvent.change(search(), { target: { value: 'g' } })
    fireEvent.change(search(), { target: { value: 'gpt' } })
    expect(list.style.minHeight).toBe('240px')

    fireEvent.change(search(), { target: { value: '' } })
    expect(list.style.minHeight).toBe('')
  })

  it('offers no "Default" level on the agent\'s model while the agent sets one: its level is the default', () => {
    wrap(<RunPicker settings={settings()} focus="thinking" onDone={() => {}} />)
    expect(levelNames()).toEqual(['Low', 'Mediumdefault', 'High'])
  })

  it('stores the agent\'s own level on its model as no override', () => {
    wrap(<RunPicker settings={settings({ thinkingLevel: 'high' })} focus="thinking" onDone={() => {}} />)
    fireEvent.click(screen.getByRole('option', { name: /Medium/ }))
    expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: null })
  })

  it('names every level in full on its row', () => {
    wrap(<RunPicker settings={settings({ models: [model('anthropic:sonnet', ['low', 'medium', 'high', 'xhigh', 'max'])] })} focus="thinking" onDone={() => {}} />)
    expect(levelNames()).toEqual(['Low', 'Mediumdefault', 'High', 'Extra high', 'Max'])
  })

  it('checks a Default row when no thinking level is set, so the page always shows what is in effect', () => {
    wrap(<RunPicker settings={settings({ thinkingLevel: null, agentThinkingLevel: null })} focus="thinking" onDone={() => {}} />)
    expect(levelNames()).toEqual(["Defaultmodel's own level", 'Low', 'Medium', 'High'])
    expect(screen.getByRole('option', { name: /Default/ }).getAttribute('aria-selected')).toBe('true')
  })

  it('goes back to the model\'s own level from Default once a level was picked', () => {
    wrap(<RunPicker settings={settings({ thinkingLevel: 'high', agentThinkingLevel: null })} focus="thinking" onDone={() => {}} />)
    expect(screen.getByRole('option', { name: /High/ }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('option', { name: /Default/ }))
    expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: null })
  })

  it('has no Auto row: picking an account locks it, and a cooling account says so', () => {
    const accounts = [credential('work', 'Work'), credential('home', 'Home', { status: 'cooling_down' })]
    const providerInfo = { id: 'anthropic', label: 'Anthropic', stored_credentials: accounts, supports_credential_usage: false } as ProviderInfo
    wrap(<RunPicker settings={settings({ accounts, providerInfo, credentialId: 'work', pinnedAccount: accounts[0], inUseAccount: accounts[0] })} focus="thinking" onDone={() => {}} />)

    const group = screen.getByRole('radiogroup', { name: 'Anthropic account' })
    expect(screen.getByRole('radio', { name: /Work/ }).getAttribute('aria-checked')).toBe('true')
    expect(group.textContent).toContain('Cooling down')
    expect(screen.queryByRole('radio', { name: /Auto/ })).toBeNull()
    expect(group.querySelector('[data-in-use]')).toBeNull()

    fireEvent.click(screen.getByRole('radio', { name: /Home/ }))
    expect(setRun).toHaveBeenLastCalledWith({ credentialId: 'home' })
  })

  it('checks the account in use when nothing is locked', () => {
    const accounts = [credential('work', 'Work'), credential('home', 'Home', { in_use: true })]
    const providerInfo = { id: 'anthropic', label: 'Anthropic', stored_credentials: accounts, supports_credential_usage: false } as ProviderInfo
    wrap(<RunPicker settings={settings({ accounts, providerInfo, inUseAccount: accounts[1] })} focus="thinking" onDone={() => {}} />)
    expect(screen.getByRole('radio', { name: /Home/ }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('radio', { name: /Work/ }).getAttribute('aria-checked')).toBe('false')
  })

  it('marks the account a locked session moved to as in use, and says it goes back', () => {
    const accounts = [credential('work', 'Work', { status: 'cooling_down' }), credential('home', 'Home')]
    const providerInfo = { id: 'anthropic', label: 'Anthropic', stored_credentials: accounts, supports_credential_usage: false } as ProviderInfo
    wrap(<RunPicker settings={settings({ accounts, providerInfo, credentialId: 'work', pinnedAccount: accounts[0], inUseAccount: accounts[1] })} focus="thinking" onDone={() => {}} />)
    expect(screen.getByRole('radio', { name: /Work/ }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('radio', { name: /Home/ }).querySelector('[data-in-use]')?.textContent).toBe('in use')
    expect(screen.getByText('Back on Work when its limit resets.')).toBeTruthy()
  })

  it('offers Reconnect for a signed-out account, opening Settings → Models', () => {
    const openSettings = mock((..._args: unknown[]) => {})
    const original = useSettingsStore.getState().openSettings
    useSettingsStore.setState({ openSettings })
    try {
      const onDone = mock(() => {})
      const accounts = [credential('work', 'Work', { status: 'needs_reconnect' })]
      const providerInfo = { id: 'anthropic', label: 'Anthropic', stored_credentials: accounts, supports_credential_usage: false } as ProviderInfo
      wrap(<RunPicker settings={settings({ accounts, providerInfo })} focus="thinking" onDone={onDone} />)

      fireEvent.click(screen.getByRole('button', { name: 'Reconnect Work…' }))
      expect(openSettings).toHaveBeenCalledWith('models')
      expect(onDone).toHaveBeenCalledTimes(1)
    } finally {
      useSettingsStore.setState({ openSettings: original })
    }
  })

  it('has no Recent group, even after models were used', () => {
    window.localStorage.setItem('oa.recentModels.v1', JSON.stringify(['openai:gpt-5']))
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    expect(screen.queryByText('Recent')).toBeNull()
  })

  it('brings back the same list after a model is clicked: the row under the pointer stays the one picked', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    const before = screen.getAllByRole('option').map((o) => o.textContent)
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    fireEvent.keyDown(levelList(), { key: 'ArrowLeft' })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(before)
    expect(screen.queryByText('Recent')).toBeNull()
  })

  it('keeps the keyboard in the search after a mouse pick, so Enter and the arrows still work', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    // A row takes no focus on press (WebKit would drop it on the body).
    expect(fireEvent.mouseDown(screen.getByRole('option', { name: /opus/ }))).toBe(false)
  })

  // As in the palette: a list that opens, filters or scrolls under a parked
  // pointer sends a mouse move without the mouse moving.
  it('leaves the highlight to the keyboard while the pointer rests on a row', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    const highlighted = () => screen.getAllByRole('option').filter((o) => o.hasAttribute('data-highlighted')).map((o) => o.textContent)
    fireEvent.mouseMove(document.body, { clientX: 30, clientY: 30 })

    fireEvent.mouseMove(screen.getByRole('option', { name: /gpt-5/ }), { clientX: 30, clientY: 30 })
    // Still the running model (its row also says "default").
    expect(highlighted()).toEqual(['sonnetdefault'])

    fireEvent.mouseMove(screen.getByRole('option', { name: /gpt-5/ }), { clientX: 32, clientY: 34 })
    expect(highlighted()).toEqual(['gpt-5'])
  })

  it('keeps the highlight on the same model when the list changes under it', () => {
    const { rerender } = wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    fireEvent.mouseMove(screen.getByRole('option', { name: /opus/ }), { clientX: 20, clientY: 60 })
    const client = new QueryClient()
    rerender(
      <QueryClientProvider client={client}>
        <RunPicker settings={settings({ models: [model('openai:gpt-5'), model('anthropic:sonnet'), model('anthropic:opus')] })} focus="model" onDone={() => {}} />
      </QueryClientProvider>,
    )
    const highlighted = screen.getAllByRole('option').filter((o) => o.hasAttribute('data-highlighted'))
    expect(highlighted.map((o) => o.textContent)).toEqual(['opus'])
  })

  it('keeps the level while the model list is still loading and the new model\'s levels are unknown, and closes', () => {
    const onDone = mock(() => {})
    const loading = settings({ modelsLoading: true, models: [model('anthropic:sonnet', []), model('anthropic:opus', [])] })
    wrap(<RunPicker settings={loading} focus="model" onDone={onDone} />)
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    expect(setRun).toHaveBeenCalledWith({ model: 'anthropic:opus', thinkingLevel: 'medium' })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('marks the model list busy while it is still loading, and not once it has loaded', () => {
    const loading = settings({ modelsLoading: true, models: [model('anthropic:opus', [])] })
    const view = wrap(<RunPicker settings={loading} focus="model" onDone={() => {}} />)
    expect(screen.getByRole('listbox', { name: 'Models' }).getAttribute('aria-busy')).toBe('true')
    view.unmount()
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    expect(screen.getByRole('listbox', { name: 'Models' }).hasAttribute('aria-busy')).toBe(false)
  })

  it('does not pin the agent\'s own level when going back to the agent\'s model', () => {
    wrap(<RunPicker settings={settings({ model: 'anthropic:opus' })} focus="model" onDone={() => {}} />)
    fireEvent.click(screen.getByRole('option', { name: /sonnet/ }))
    expect(setRun).toHaveBeenCalledWith({ model: null, thinkingLevel: null })
  })

  it('opens /think on the models when the running model has nothing to pick', () => {
    wrap(<RunPicker settings={settings({ models: [model('anthropic:sonnet', [])] })} focus="thinking" onDone={() => {}} />)
    expect(screen.queryByRole('listbox', { name: /^Thinking for / })).toBeNull()
    expect(screen.getByRole('listbox', { name: 'Models' })).toBeTruthy()
  })
})
