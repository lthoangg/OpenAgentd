/**
 * The run picker: model, thinking level and account for the next message,
 * each saved on the session as it is picked, in one pane: the models, then a
 * footer with the checked model's Thinking and Account. Every part works from
 * the keyboard alone.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import type { ProviderInfo, ProviderUsageResponse, StoredCredential } from '@/api/client'
import type { ModelCatalogEntry } from '@/api/types'
import { LEVEL_SAVE_DELAY_MS, RunPicker } from '@/components/composer/RunPicker'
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
const thinking = () => screen.getByRole('radiogroup', { name: /^Thinking for / })
const levelNames = () => within(thinking()).getAllByRole('radio').map((r) => r.textContent)
const checkedLevel = () => within(thinking()).getAllByRole('radio').find((r) => r.getAttribute('aria-checked') === 'true')?.textContent
const highlighted = () => screen.getAllByRole('option').filter((o) => o.hasAttribute('data-highlighted')).map((o) => o.textContent)
/** Past the wait after the last arrow press, when a level saves. */
async function levelSettles() {
  await act(async () => { await new Promise((r) => setTimeout(r, LEVEL_SAVE_DELAY_MS + 50)) })
}

/** The account list (the footer's Account row, opened) with each account's usage already in the cache, so no request goes out. */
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
  fireEvent.click(screen.getByRole('button', { name: /^Account/ }))
  return (id: string) => screen.getByRole('radio', { name: new RegExp(id, 'i') })
}

describe('RunPicker', () => {
  describe('account quota', () => {
    it('shows every window of the main limit in % used, as Settings → Model providers does', () => {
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
    expect(highlighted()).toEqual(['gpt-5'])
    expect(document.getElementById(search().getAttribute('aria-activedescendant') ?? '')?.textContent).toBe('gpt-5')
  })

  it('lights only the row the keys mark: a parked pointer never lights a second', () => {
    // ``oa-menu-item-keyed`` turns off the CSS hover highlight (index.css), as in the palette.
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    for (const option of screen.getAllByRole('option')) expect(option.className).toContain('oa-menu-item-keyed')
  })

  it('has no second page and no chevrons: nothing drills in', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    expect(document.querySelector('[data-opens-page]')).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    expect(screen.getByRole('listbox', { name: 'Models' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Back to models/ })).toBeNull()
  })

  describe('Thinking footer', () => {
    it("shows the checked model's levels, the agent's own level as its default", () => {
      wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
      expect(thinking().getAttribute('aria-label')).toBe('Thinking for anthropic:sonnet')
      expect(levelNames()).toEqual(['Low', 'Medium', 'High'])
      expect(checkedLevel()).toBe('Medium')
      expect(within(thinking()).getByRole('radio', { name: "Medium, the agent's default" })).toBeTruthy()
    })

    it('leads with Default when nothing sets a level, checked while none is set', () => {
      wrap(<RunPicker settings={settings({ thinkingLevel: null, agentThinkingLevel: null })} focus="model" onDone={() => {}} />)
      expect(levelNames()).toEqual(['Default', 'Low', 'Medium', 'High'])
      expect(checkedLevel()).toBe('Default')
      expect(within(thinking()).getByRole('radio', { name: "Default, the model's own level" })).toBeTruthy()
    })

    it('names every level in full on its segment', () => {
      wrap(<RunPicker settings={settings({ models: [model('anthropic:sonnet', ['low', 'medium', 'high', 'xhigh', 'max'])] })} focus="model" onDone={() => {}} />)
      expect(levelNames()).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Max'])
      expect(within(thinking()).getByRole('radio', { name: 'Extra high' })).toBeTruthy()
    })

    it('follows a model clicked while the picker is open, which stays open', () => {
      const onDone = mock(() => {})
      wrap(<RunPicker settings={settings()} focus="model" onDone={onDone} />)
      fireEvent.click(screen.getByRole('option', { name: /gpt-5/ }))
      expect(onDone).not.toHaveBeenCalled()
      expect(thinking().getAttribute('aria-label')).toBe('Thinking for openai:gpt-5')
      // medium is not one of gpt-5's levels: back to its own.
      expect(levelNames()).toEqual(['Default', 'Minimal', 'High'])
      expect(checkedLevel()).toBe('Default')
    })

    it('saves a clicked level once the wait is over, and keeps the picker open', async () => {
      const onDone = mock(() => {})
      wrap(<RunPicker settings={settings({ thinkingLevel: 'high', agentThinkingLevel: null })} focus="model" onDone={onDone} />)
      fireEvent.click(within(thinking()).getByRole('radio', { name: 'Low' }))
      expect(checkedLevel()).toBe('Low')
      expect(setRun).not.toHaveBeenCalled()
      await levelSettles()
      expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: 'low' })
      expect(onDone).not.toHaveBeenCalled()
    })

    it("stores the agent's own level, and Default, as no override", async () => {
      wrap(<RunPicker settings={settings({ thinkingLevel: 'high' })} focus="model" onDone={() => {}} />)
      fireEvent.click(within(thinking()).getByRole('radio', { name: /^Medium/ }))
      await levelSettles()
      expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: null })
    })

    it('picks by position with a digit and closes with Enter, sending the level at once', () => {
      const onDone = mock(() => {})
      wrap(<RunPicker settings={settings({ thinkingLevel: null, agentThinkingLevel: null })} focus="model" onDone={onDone} />)
      const group = thinking()
      fireEvent.keyDown(group, { key: '3' })
      expect(checkedLevel()).toBe('High')
      fireEvent.keyDown(group, { key: 'Enter' })
      expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: 'high' })
      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it('sends a level still waiting when the picker goes away (Esc, a click outside)', () => {
      const view = wrap(<RunPicker settings={settings({ thinkingLevel: null, agentThinkingLevel: null })} focus="model" onDone={() => {}} />)
      fireEvent.click(within(thinking()).getByRole('radio', { name: 'Low' }))
      expect(setRun).not.toHaveBeenCalled()
      view.unmount()
      expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: 'low' })
    })

    it('opens /think with the keys on the checked level', async () => {
      wrap(<RunPicker settings={settings({ thinkingLevel: 'high', agentThinkingLevel: null })} focus="thinking" onDone={() => {}} />)
      await frame()
      expect(document.activeElement).toBe(within(thinking()).getByRole('radio', { name: 'High' }))
    })

    it('shows no Thinking for a model without levels', () => {
      wrap(<RunPicker settings={settings({ models: [model('anthropic:sonnet', [])] })} focus="thinking" onDone={() => {}} />)
      expect(screen.queryByRole('radiogroup', { name: /^Thinking for / })).toBeNull()
      expect(screen.getByRole('listbox', { name: 'Models' })).toBeTruthy()
    })
  })

  describe('keyboard only', () => {
    it('starts in the search, and Enter picks the highlighted model and closes', async () => {
      const onDone = mock(() => {})
      wrap(<RunPicker settings={settings()} focus="model" onDone={onDone} />)
      await frame()
      expect(document.activeElement).toBe(search())
      fireEvent.change(search(), { target: { value: 'gpt' } })
      fireEvent.keyDown(search(), { key: 'Enter' })
      expect(lastPatch().model).toBe('openai:gpt-5')
      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it('closes on Enter without saving again when the highlighted model already runs', () => {
      const onDone = mock(() => {})
      wrap(<RunPicker settings={settings()} focus="model" onDone={onDone} />)
      fireEvent.keyDown(search(), { key: 'Enter' })
      expect(setRun).not.toHaveBeenCalled()
      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it("steps the highlighted model's level with ⌥→ from the search, picking the model first", async () => {
      wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
      fireEvent.change(search(), { target: { value: 'opus' } })
      fireEvent.keyDown(search(), { key: 'ArrowRight', altKey: true })
      expect(setRun).toHaveBeenCalledWith({ model: 'anthropic:opus', thinkingLevel: 'medium' })
      expect(thinking().getAttribute('aria-label')).toBe('Thinking for anthropic:opus')
      expect(checkedLevel()).toBe('High')
      await levelSettles()
      expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: 'high' })
    })

    it('sends one save for several arrow presses, the last level', async () => {
      wrap(<RunPicker settings={settings({ thinkingLevel: null, agentThinkingLevel: null })} focus="model" onDone={() => {}} />)
      for (let i = 0; i < 3; i++) fireEvent.keyDown(search(), { key: 'ArrowRight', altKey: true })
      expect(checkedLevel()).toBe('High')
      await levelSettles()
      expect(setRun.mock.calls).toEqual([[{ thinkingLevel: 'high' }]])
    })

    it('steps down with ⌥← and stops at the ends', async () => {
      wrap(<RunPicker settings={settings({ thinkingLevel: 'low', agentThinkingLevel: null })} focus="model" onDone={() => {}} />)
      fireEvent.keyDown(search(), { key: 'ArrowLeft', altKey: true })
      fireEvent.keyDown(search(), { key: 'ArrowLeft', altKey: true })
      expect(checkedLevel()).toBe('Default')
    })

    it('tells a screen reader the level ⌥→ picked, since focus stays in the search', () => {
      wrap(<RunPicker settings={settings({ thinkingLevel: 'low', agentThinkingLevel: null })} focus="model" onDone={() => {}} />)
      fireEvent.keyDown(search(), { key: 'ArrowRight', altKey: true })
      expect(screen.getByRole('status').textContent).toBe('Thinking: Medium')
    })

    it('saves model and level with Enter after ⌥→, at once', () => {
      const onDone = mock(() => {})
      wrap(<RunPicker settings={settings()} focus="model" onDone={onDone} />)
      fireEvent.change(search(), { target: { value: 'opus' } })
      fireEvent.keyDown(search(), { key: 'ArrowRight', altKey: true })
      fireEvent.keyDown(search(), { key: 'Enter' })
      expect(setRun.mock.calls.map((call) => call[0])).toEqual([{ model: 'anthropic:opus', thinkingLevel: 'medium' }, { thinkingLevel: 'high' }])
      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it('leaves a plain → to the caret', () => {
      wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
      fireEvent.change(search(), { target: { value: 'gpt' } })
      fireEvent.keyDown(search(), { key: 'ArrowRight' })
      expect(setRun).not.toHaveBeenCalled()
    })

    it('says the list keys in the search and the footer keys at the foot, on a desktop only', () => {
      const view = wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
      expect(document.querySelector('[data-run-picker-search-hint]')?.textContent).toBe('↑↓↵')
      expect(document.querySelector('[data-run-picker-hint]')?.textContent).toMatch(/^(⌥|Alt\+)←→thinkingEscclose$/)
      view.unmount()
      wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} touch />)
      expect(document.querySelector('[data-run-picker-hint]')).toBeNull()
      expect(document.querySelector('[data-run-picker-search-hint]')).toBeNull()
    })
  })

  it('picks a model with no levels and one account and closes', () => {
    const onDone = mock(() => {})
    wrap(<RunPicker settings={settings({ models: [model('anthropic:sonnet'), model('local:qwen', [])] })} focus="model" onDone={onDone} />)
    fireEvent.click(screen.getByRole('option', { name: /qwen/ }))
    expect(lastPatch().model).toBe('local:qwen')
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('draws full-height rows in the phone sheet', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} touch />)
    expect(screen.getByRole('option', { name: /opus/ }).className).toContain('min-h-(--phone-control)')
  })

  it('has no Reset to default or Make default', () => {
    wrap(<RunPicker settings={settings({ model: 'anthropic:opus' })} focus="model" onDone={() => {}} />)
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

  it('does not pin the agent\'s own level when going back to the agent\'s model', () => {
    wrap(<RunPicker settings={settings({ model: 'anthropic:opus' })} focus="model" onDone={() => {}} />)
    fireEvent.click(screen.getByRole('option', { name: /sonnet/ }))
    expect(setRun).toHaveBeenCalledWith({ model: null, thinkingLevel: null })
  })

  it('puts the session back when a model save is refused', async () => {
    useAgentStore.setState({ setSessionRunSettings: (async () => false) as (patch: RunSettingsPatch) => Promise<boolean> })
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('option', { name: /sonnet/ }).getAttribute('aria-selected')).toBe('true')
  })

  it('keeps a newer pick when an older save is refused after it', async () => {
    const answers: Array<(ok: boolean) => void> = []
    useAgentStore.setState({
      setSessionRunSettings: ((_patch: RunSettingsPatch) => new Promise<boolean>((resolve) => { answers.push(resolve) })) as (patch: RunSettingsPatch) => Promise<boolean>,
    })
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    fireEvent.click(screen.getByRole('option', { name: /gpt-5/ }))
    await act(async () => { answers[0](false) })
    expect(screen.getByRole('option', { name: /gpt-5/ }).getAttribute('aria-selected')).toBe('true')
  })

  // The palette, Settings' model field and the @ picker all match loosely.
  it('finds a model by a loose query, as the other pickers do', () => {
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
    fireEvent.change(search(), { target: { value: 'gpt5' } })
    // Ranked results have no heading: the provider's name trails the row.
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['gpt-5OpenAI'])
  })

  it('ranks the closest match first, in one list without provider headings, so Enter picks it', () => {
    const onDone = mock(() => {})
    const models = [model('agy:antigravity-claude-opus-4-6-thinking'), model('anthropic:sonnet'), model('anthropic:opus')]
    wrap(<RunPicker settings={settings({ models })} focus="model" onDone={onDone} />)
    fireEvent.change(search(), { target: { value: 'opus' } })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['opusClaude', 'antigravity-claude-opus-4-6-thinkingAntigravity'])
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

  describe('Account footer', () => {
    const open = () => fireEvent.click(screen.getByRole('button', { name: /^Account/ }))

    it('has no Auto row: picking an account locks it, and a cooling account says so', () => {
      const accounts = [credential('work', 'Work'), credential('home', 'Home', { status: 'cooling_down' })]
      const providerInfo = { id: 'anthropic', label: 'Anthropic', stored_credentials: accounts, supports_credential_usage: false } as ProviderInfo
      wrap(<RunPicker settings={settings({ accounts, providerInfo, credentialId: 'work', pinnedAccount: accounts[0], inUseAccount: accounts[0] })} focus="model" onDone={() => {}} />)
      expect(screen.getByRole('button', { name: /^Account/ }).textContent).toContain('Work')
      open()
      const group = screen.getByRole('radiogroup', { name: 'Anthropic account' })
      expect(within(group).getByRole('radio', { name: /Work/ }).getAttribute('aria-checked')).toBe('true')
      expect(group.textContent).toContain('Cooling down')
      expect(screen.queryByRole('radio', { name: /Auto/ })).toBeNull()
      expect(group.querySelector('[data-in-use]')).toBeNull()
      fireEvent.click(within(group).getByRole('radio', { name: /Home/ }))
      expect(setRun).toHaveBeenLastCalledWith({ credentialId: 'home' })
    })

    it('checks the account in use when nothing is locked', () => {
      const accounts = [credential('work', 'Work'), credential('home', 'Home', { in_use: true })]
      const providerInfo = { id: 'anthropic', label: 'Anthropic', stored_credentials: accounts, supports_credential_usage: false } as ProviderInfo
      wrap(<RunPicker settings={settings({ accounts, providerInfo, inUseAccount: accounts[1] })} focus="model" onDone={() => {}} />)
      open()
      expect(screen.getByRole('radio', { name: /Home/ }).getAttribute('aria-checked')).toBe('true')
      expect(screen.getByRole('radio', { name: /Work/ }).getAttribute('aria-checked')).toBe('false')
    })

    it('marks the account a locked session moved to as in use, and says it goes back', () => {
      const accounts = [credential('work', 'Work', { status: 'cooling_down' }), credential('home', 'Home')]
      const providerInfo = { id: 'anthropic', label: 'Anthropic', stored_credentials: accounts, supports_credential_usage: false } as ProviderInfo
      wrap(<RunPicker settings={settings({ accounts, providerInfo, credentialId: 'work', pinnedAccount: accounts[0], inUseAccount: accounts[1] })} focus="model" onDone={() => {}} />)
      open()
      expect(screen.getByRole('radio', { name: /Work/ }).getAttribute('aria-checked')).toBe('true')
      expect(screen.getByRole('radio', { name: /Home/ }).querySelector('[data-in-use]')?.textContent).toBe('In use')
      expect(screen.getByText('Back on Work when its limit resets.')).toBeTruthy()
    })

    it('opens by itself with Reconnect for a signed-out account, opening Settings → Model providers', () => {
      const openSettings = mock((..._args: unknown[]) => {})
      const original = useSettingsStore.getState().openSettings
      useSettingsStore.setState({ openSettings })
      try {
        const onDone = mock(() => {})
        const accounts = [credential('work', 'Work', { status: 'needs_reconnect' }), credential('home', 'Home')]
        const providerInfo = { id: 'anthropic', label: 'Anthropic', stored_credentials: accounts, supports_credential_usage: false } as ProviderInfo
        wrap(<RunPicker settings={settings({ accounts, providerInfo })} focus="model" onDone={onDone} />)
        fireEvent.click(screen.getByRole('button', { name: 'Reconnect Work…' }))
        expect(openSettings).toHaveBeenCalledWith('models')
        expect(onDone).toHaveBeenCalledTimes(1)
      } finally {
        useSettingsStore.setState({ openSettings: original })
      }
    })
  })

  it('has no Recent group, even after models were used', () => {
    window.localStorage.setItem('oa.recentModels.v1', JSON.stringify(['openai:gpt-5']))
    wrap(<RunPicker settings={settings()} focus="model" onDone={() => {}} />)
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
    expect(highlighted()).toEqual(['opus'])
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
})
