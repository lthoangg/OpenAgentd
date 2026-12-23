/**
 * The run chip's account menu: the provider's accounts with their quota, as
 * radios. A click or Enter picks and closes; the arrows sideways and Tab move
 * to the neighbouring run menu.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import type { ProviderInfo, ProviderUsageResponse, StoredCredential } from '@/api/client'
import { RunAccountMenu } from '@/components/composer/RunAccountMenu'
import type { RunSettings } from '@/components/composer/useRunSettings'
import { queryKeys } from '@/queries'
import { useAgentStore } from '@/stores/useAgentStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import type { RunSettingsPatch } from '@/stores/useAgentStore/types'

afterEach(cleanup)

const setRun = mock(async (_patch: unknown) => true)

beforeEach(() => {
  setRun.mockClear()
  useAgentStore.setState({ setSessionRunSettings: setRun as (patch: RunSettingsPatch) => Promise<boolean> })
})

function credential(id: string, label: string, extra: Partial<StoredCredential> = {}): StoredCredential {
  return { id, label, disabled: false, kind: 'oauth', hint: null, settings: {}, status: 'ready', backup: false, next: false, cooldown_until: null, cooldown_reason: null, ...extra }
}

function settings(over: Partial<RunSettings> = {}): RunSettings {
  return {
    agentName: 'code',
    agentModel: 'anthropic:sonnet',
    agentThinkingLevel: null,
    model: 'anthropic:sonnet',
    provider: 'anthropic',
    thinkingLevel: null,
    models: [],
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
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>)
}

/** An Anthropic run with ``accounts`` to choose from. */
function withAccounts(accounts: StoredCredential[], over: Partial<RunSettings> = {}): RunSettings {
  const providerInfo = { id: 'anthropic', label: 'Anthropic', stored_credentials: accounts, supports_credential_usage: false } as ProviderInfo
  return settings({ accounts, providerInfo, ...over })
}

/** The account menu with each account's usage already in the cache, so no request goes out. */
function renderAccounts(usageByAccount: Record<string, ProviderUsageResponse['limits']>) {
  const accounts = Object.keys(usageByAccount).map((id) => credential(id, id[0].toUpperCase() + id.slice(1)))
  const providerInfo = { id: 'openai', label: 'OpenAI', stored_credentials: accounts, supports_credential_usage: true } as ProviderInfo
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  for (const [id, limits] of Object.entries(usageByAccount)) {
    client.setQueryData(queryKeys.settings.providerUsage('openai', id), { provider: 'openai', limits } satisfies ProviderUsageResponse)
  }
  render(
    <QueryClientProvider client={client}>
      <RunAccountMenu settings={settings({ accounts, providerInfo, model: 'openai:gpt-5', provider: 'openai' })} onDone={() => {}} onStep={() => {}} />
    </QueryClientProvider>,
  )
  return (id: string) => screen.getByRole('radio', { name: new RegExp(id, 'i') })
}

async function frame() {
  await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
}

describe('RunAccountMenu', () => {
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
      expect(row('Work').textContent).toContain('$38/$50')
    })

    it('keeps room for the account name: the usage is what gets cut', () => {
      const row = renderAccounts({
        alice: [{ primary: { used_percent: 2, window_minutes: 300 }, secondary: { used_percent: 58, window_minutes: 10_080 }, spend: { reached: false, currency: 'USD', limit: 250, used: 50.64 } }],
        home: [],
      })
      const [name, usage] = Array.from(row('Alice').children) as HTMLElement[]
      expect(name.textContent).toBe('Alice')
      expect(name.className).toContain('min-w-[6ch]')
      expect(usage.className).toContain('min-w-0')
      expect(usage.className).toContain('truncate')
      expect(usage.textContent).toBe('5h 2% · 7d 58% · $51/$250')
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

  it("is headed with the provider's accounts: no Auto row, and picking an account locks it and closes", () => {
    const onDone = mock(() => {})
    const accounts = [credential('work', 'Work'), credential('home', 'Home', { status: 'cooling_down' })]
    wrap(<RunAccountMenu settings={withAccounts(accounts, { credentialId: 'work', pinnedAccount: accounts[0], inUseAccount: accounts[0] })} onDone={onDone} onStep={() => {}} />)
    expect(screen.getByText('Anthropic accounts')).toBeTruthy()
    const group = screen.getByRole('radiogroup', { name: 'Anthropic account' })
    expect(within(group).getByRole('radio', { name: /Work/ }).getAttribute('aria-checked')).toBe('true')
    expect(group.textContent).toContain('Cooling down')
    expect(screen.queryByRole('radio', { name: /Auto/ })).toBeNull()
    expect(group.querySelector('[data-in-use]')).toBeNull()
    fireEvent.click(within(group).getByRole('radio', { name: /Home/ }))
    expect(setRun).toHaveBeenLastCalledWith({ credentialId: 'home' })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('checks the account in use when nothing is locked', () => {
    const accounts = [credential('work', 'Work'), credential('home', 'Home', { next: true })]
    wrap(<RunAccountMenu settings={withAccounts(accounts, { inUseAccount: accounts[1] })} onDone={() => {}} onStep={() => {}} />)
    expect(screen.getByRole('radio', { name: /Home/ }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('radio', { name: /Work/ }).getAttribute('aria-checked')).toBe('false')
  })

  it('marks the account a locked session moved to as in use, and says it goes back', () => {
    const accounts = [credential('work', 'Work', { status: 'cooling_down' }), credential('home', 'Home')]
    wrap(<RunAccountMenu settings={withAccounts(accounts, { credentialId: 'work', pinnedAccount: accounts[0], inUseAccount: accounts[1] })} onDone={() => {}} onStep={() => {}} />)
    expect(screen.getByRole('radio', { name: /Work/ }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('radio', { name: /Home/ }).querySelector('[data-in-use]')?.textContent).toBe('In use')
    expect(screen.getByText('Back on Work when its limit resets.')).toBeTruthy()
  })

  it('offers Reconnect for a signed-out account, opening Settings → Model providers', () => {
    const openSettings = mock((..._args: unknown[]) => {})
    const original = useSettingsStore.getState().openSettings
    useSettingsStore.setState({ openSettings })
    try {
      const onDone = mock(() => {})
      const accounts = [credential('work', 'Work', { status: 'needs_reconnect' }), credential('home', 'Home')]
      wrap(<RunAccountMenu settings={withAccounts(accounts)} onDone={onDone} onStep={() => {}} />)
      fireEvent.click(screen.getByRole('button', { name: 'Reconnect Work…' }))
      expect(openSettings).toHaveBeenCalledWith('models')
      expect(onDone).toHaveBeenCalledTimes(1)
    } finally {
      useSettingsStore.setState({ openSettings: original })
    }
  })

  it('starts on the checked account, moves with ↑↓ and picks with Enter', async () => {
    const onDone = mock(() => {})
    const accounts = [credential('work', 'Work'), credential('home', 'Home'), credential('spare', 'Spare')]
    wrap(<RunAccountMenu settings={withAccounts(accounts, { inUseAccount: accounts[1] })} onDone={onDone} onStep={() => {}} />)
    await frame()
    expect(document.activeElement?.textContent).toBe('Home')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement?.textContent).toBe('Spare')
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    expect(setRun).toHaveBeenLastCalledWith({ credentialId: 'spare' })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('hands the keys to the neighbouring run menu with ←, → and Tab', () => {
    const onStep = mock((_dir: unknown) => {})
    const accounts = [credential('work', 'Work'), credential('home', 'Home')]
    wrap(<RunAccountMenu settings={withAccounts(accounts, { inUseAccount: accounts[0] })} onDone={() => {}} onStep={onStep} />)
    const radio = screen.getByRole('radio', { name: /Work/ })
    fireEvent.keyDown(radio, { key: 'ArrowLeft' })
    fireEvent.keyDown(radio, { key: 'ArrowRight' })
    fireEvent.keyDown(radio, { key: 'Tab', shiftKey: true })
    expect(onStep.mock.calls).toEqual([[-1], [1], [-1]])
  })

  it('is a group headed Account at touch size in the phone sheet', () => {
    const accounts = [credential('work', 'Work'), credential('home', 'Home')]
    wrap(<RunAccountMenu settings={withAccounts(accounts, { inUseAccount: accounts[0] })} onDone={() => {}} onStep={() => {}} touch />)
    const list = document.querySelector('[data-account-list]') as HTMLElement
    expect(list.textContent).toContain('Accountmoves on at a limit')
    expect(screen.getByRole('radio', { name: /Work/ }).className).toContain('min-h-(--phone-control)')
  })

  describe('with one account', () => {
    /** A one-account OpenAI run whose usage is already in the cache. */
    function renderOne(limits: ProviderUsageResponse['limits'], touch = false) {
      const accounts = [credential('work', 'Work', { next: true })]
      const providerInfo = { id: 'openai', label: 'OpenAI', stored_credentials: accounts, supports_credential_usage: true } as ProviderInfo
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      client.setQueryData(queryKeys.settings.providerUsage('openai', 'work'), { provider: 'openai', limits } satisfies ProviderUsageResponse)
      render(
        <QueryClientProvider client={client}>
          <RunAccountMenu settings={settings({ accounts, providerInfo, inUseAccount: accounts[0], model: 'openai:gpt-5', provider: 'openai' })} onDone={() => {}} onStep={() => {}} touch={touch} />
        </QueryClientProvider>,
      )
      return document.querySelector('[data-account-list]') as HTMLElement
    }

    it('spells out its limits and reset times instead of moving on to another account', () => {
      const now = Date.now() / 1000
      const list = renderOne([{ primary: { used_percent: 12, window_minutes: 300, resets_at: now + 2 * 3600 }, secondary: { used_percent: 64, window_minutes: 10_080 } }])
      expect(screen.getByRole('radio', { name: /Work/ }).getAttribute('aria-checked')).toBe('true')
      expect(list.textContent).toMatch(/5-hour limit 12% used, resets in [12]h/)
      expect(list.textContent).toContain('Weekly limit 64% used')
      expect(list.textContent).not.toContain('moves to the next one')
    })

    it('shows the same on the phone, where there is no tooltip, without "moves on at a limit"', () => {
      const list = renderOne([{ primary: { used_percent: 30, window_minutes: 300 } }], true)
      expect(list.textContent).toContain('5-hour limit 30% used')
      expect(list.textContent).not.toContain('moves on at a limit')
    })

    it('has no note when the provider reports no usage', () => {
      const list = renderOne([])
      expect(list.querySelector('p')).toBeNull()
    })
  })

  it('shows the OpenAgentd account of the hosted model with its tokens left, and picking it locks nothing', () => {
    const account = credential('acct-7f', 'OpenAgentd account', { next: true })
    const providerInfo = { id: 'agentd', label: 'OpenAgentd', kind: 'account', hosted_account: 'acct-7f', stored_credentials: [] } as unknown as ProviderInfo
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(queryKeys.settings.providerUsage('agentd', 'acct-7f'), {
      provider: 'agentd',
      limits: [{ primary: { used_percent: 38 }, tokens: { total: 100_000_000, used: 38_000_000, left: 62_000_000 } }],
    } satisfies ProviderUsageResponse)
    render(
      <QueryClientProvider client={client}>
        <RunAccountMenu settings={settings({ accounts: [account], providerInfo, inUseAccount: account, model: 'agentd:coder', provider: 'agentd' })} onDone={() => {}} onStep={() => {}} />
      </QueryClientProvider>,
    )
    const radio = screen.getByRole('radio', { name: /OpenAgentd account/ })
    expect(radio.textContent).toContain('62M of 100M left')
    fireEvent.click(radio)
    expect(setRun).not.toHaveBeenCalled()
  })

  it('marks a key whose provider reports no balance as having no balance, and picks it like an account', () => {
    const keys = [credential('k1', 'Personal key', { kind: 'api_key' }), credential('k2', 'Work key', { kind: 'api_key' })]
    wrap(<RunAccountMenu settings={withAccounts(keys, { inUseAccount: keys[0] })} onDone={() => {}} onStep={() => {}} />)
    const work = screen.getByRole('radio', { name: /Work key/ })
    expect(work.querySelector('[data-account-usage]')?.textContent).toBe('No balance')
    fireEvent.click(work)
    expect(setRun).toHaveBeenCalledWith({ credentialId: 'k2' })
  })
})
