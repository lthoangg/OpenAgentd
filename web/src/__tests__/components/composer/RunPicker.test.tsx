/**
 * The run chip's model menu: the models, searched and grouped by provider,
 * each saved on the session as it is picked. Tab or an arrow at the edge of
 * the search hands the keys to the next run menu, picking the highlighted
 * model first.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import type { ModelCatalogEntry } from '@/api/types'
import { RunPicker } from '@/components/composer/RunPicker'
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

const search = () => screen.getByRole('searchbox', { name: 'Search models' }) as HTMLInputElement
const highlighted = () => screen.getAllByRole('option').filter((o) => o.hasAttribute('data-highlighted')).map((o) => o.textContent)
/** A search field holding ``value`` with the caret at ``caret`` (default: the end). */
function typeInSearch(value: string, caret = value.length) {
  fireEvent.change(search(), { target: { value } })
  search().setSelectionRange(caret, caret)
}

describe('RunPicker', () => {
  it("lists every model by its name under its provider's heading and marks the one that runs", () => {
    wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} />)
    const options = screen.getAllByRole('option')
    expect(options.map((o) => o.textContent?.replace(/default$/, ''))).toEqual(['sonnet', 'opus', 'gpt-5'])
    expect(options[0].getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('Claude')).toBeTruthy()
    expect(screen.getByText('OpenAI')).toBeTruthy()
    expect(screen.queryByText('anthropic')).toBeNull()
  })

  it('opens on the model that runs, not the first row', () => {
    wrap(<RunPicker settings={settings({ model: 'openai:gpt-5', provider: 'openai' })} onStep={() => {}} onDone={() => {}} />)
    expect(highlighted()).toEqual(['gpt-5'])
    expect(document.getElementById(search().getAttribute('aria-activedescendant') ?? '')?.textContent).toBe('gpt-5')
  })

  it('lights only the row the keys mark: a parked pointer never lights a second', () => {
    // ``oa-menu-item-keyed`` turns off the CSS hover highlight (index.css), as in the palette.
    wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} />)
    for (const option of screen.getAllByRole('option')) expect(option.className).toContain('oa-menu-item-keyed')
  })

  describe('keyboard only', () => {
    it('starts in the search, and Enter picks the highlighted model and closes', async () => {
      const onDone = mock(() => {})
      wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={onDone} />)
      await frame()
      expect(document.activeElement).toBe(search())
      fireEvent.change(search(), { target: { value: 'gpt' } })
      fireEvent.keyDown(search(), { key: 'Enter' })
      expect(lastPatch().model).toBe('openai:gpt-5')
      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it('closes on Enter without saving again when the highlighted model already runs', () => {
      const onDone = mock(() => {})
      wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={onDone} />)
      fireEvent.keyDown(search(), { key: 'Enter' })
      expect(setRun).not.toHaveBeenCalled()
      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it('leaves a plain → to the caret', () => {
      const onStep = mock((_dir: unknown) => {})
      wrap(<RunPicker settings={settings()} onStep={onStep} onDone={() => {}} />)
      typeInSearch('gpt', 1)
      fireEvent.keyDown(search(), { key: 'ArrowRight' })
      fireEvent.keyDown(search(), { key: 'ArrowLeft' })
      expect(setRun).not.toHaveBeenCalled()
      expect(onStep).not.toHaveBeenCalled()
    })

    it('moves to the next menu with Tab, picking the highlighted model first', () => {
      const onStep = mock((_dir: unknown) => {})
      const onDone = mock(() => {})
      wrap(<RunPicker settings={settings()} onStep={onStep} onDone={onDone} />)
      typeInSearch('opus')
      fireEvent.keyDown(search(), { key: 'Tab' })
      expect(setRun).toHaveBeenCalledWith({ model: 'anthropic:opus', thinkingLevel: 'medium' })
      expect(onStep.mock.calls).toEqual([[1]])
      expect(onDone).not.toHaveBeenCalled()
    })

    it('moves to the next menu with → once the caret is at the end, and back with ← at the start', () => {
      const onStep = mock((_dir: unknown) => {})
      wrap(<RunPicker settings={settings()} onStep={onStep} onDone={() => {}} />)
      fireEvent.keyDown(search(), { key: 'ArrowRight' })
      typeInSearch('gpt', 0)
      fireEvent.keyDown(search(), { key: 'ArrowLeft' })
      fireEvent.keyDown(search(), { key: 'Tab', shiftKey: true })
      expect(onStep.mock.calls).toEqual([[1], [-1], [-1]])
      // The empty search left the running model highlighted; "gpt" then picked gpt-5.
      expect(setRun.mock.calls.map((call) => (call[0] as RunSettingsPatch).model)).toEqual(['openai:gpt-5'])
    })

    it('leaves a selection in the search to the arrows', () => {
      const onStep = mock((_dir: unknown) => {})
      wrap(<RunPicker settings={settings()} onStep={onStep} onDone={() => {}} />)
      fireEvent.change(search(), { target: { value: 'gpt' } })
      search().setSelectionRange(0, 3)
      fireEvent.keyDown(search(), { key: 'ArrowRight' })
      expect(onStep).not.toHaveBeenCalled()
    })

    it('says the list keys in the search and the menu keys at the foot, on a desktop only', () => {
      const view = wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} />)
      expect(document.querySelector('[data-run-picker-search-hint]')?.textContent).toBe('↑↓↵')
      expect(document.querySelector('[data-run-picker-hint]')?.textContent).toBe('↵pick→thinkingEscclose')
      view.unmount()
      // A model with no levels and one account: nothing to move to.
      const lone = wrap(<RunPicker settings={settings({ models: [model('anthropic:sonnet', [])] })} onStep={() => {}} onDone={() => {}} />)
      expect(document.querySelector('[data-run-picker-hint]')?.textContent).toBe('↵pickEscclose')
      lone.unmount()
      wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} touch />)
      expect(document.querySelector('[data-run-picker-hint]')).toBeNull()
      expect(document.querySelector('[data-run-picker-search-hint]')).toBeNull()
    })
  })

  it('picks a model with no levels and one account and closes', () => {
    const onDone = mock(() => {})
    wrap(<RunPicker settings={settings({ models: [model('anthropic:sonnet'), model('local:qwen', [])] })} onStep={() => {}} onDone={onDone} />)
    fireEvent.click(screen.getByRole('option', { name: /qwen/ }))
    expect(lastPatch().model).toBe('local:qwen')
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('draws full-height rows in the phone sheet', () => {
    wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} touch />)
    expect(screen.getByRole('option', { name: /opus/ }).className).toContain('min-h-(--phone-control)')
  })

  it('has no Reset to default or Make default', () => {
    wrap(<RunPicker settings={settings({ model: 'anthropic:opus' })} onStep={() => {}} onDone={() => {}} />)
    expect(screen.queryByRole('button', { name: /Reset to default/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Make default/ })).toBeNull()
  })

  it('drops the provider: prefix from rows: the model part is all a row shows', () => {
    wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} />)
    expect(screen.queryByText('anthropic:')).toBeNull()
    expect(screen.getByRole('listbox', { name: 'Models' }).textContent).not.toContain(':')
    const line = screen.getAllByRole('option')[0].querySelector('.font-mono') as HTMLElement
    expect(line.textContent).toBe('sonnet')
    expect(line.className).toContain('h-[1lh]')
  })

  it('saves another model on the session and keeps a level it supports', () => {
    const onDone = mock(() => {})
    wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={onDone} />)
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    expect(setRun).toHaveBeenCalledWith({ model: 'anthropic:opus', thinkingLevel: 'medium' })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('moves to Auto when the model comes from another provider', () => {
    wrap(<RunPicker settings={settings({ credentialId: 'work' })} onStep={() => {}} onDone={() => {}} />)
    fireEvent.click(screen.getByRole('option', { name: /gpt-5/ }))
    expect(setRun).toHaveBeenCalledWith({ model: 'openai:gpt-5', thinkingLevel: null, credentialId: null })
  })

  it('stores the agent default as no override', () => {
    wrap(<RunPicker settings={settings({ model: 'anthropic:opus' })} onStep={() => {}} onDone={() => {}} />)
    fireEvent.click(screen.getByRole('option', { name: /sonnet/ }))
    expect(lastPatch().model).toBeNull()
  })

  it('does not pin the agent\'s own level when going back to the agent\'s model', () => {
    wrap(<RunPicker settings={settings({ model: 'anthropic:opus' })} onStep={() => {}} onDone={() => {}} />)
    fireEvent.click(screen.getByRole('option', { name: /sonnet/ }))
    expect(setRun).toHaveBeenCalledWith({ model: null, thinkingLevel: null })
  })

  it('puts the session back when a model save is refused', async () => {
    useAgentStore.setState({ setSessionRunSettings: (async () => false) as (patch: RunSettingsPatch) => Promise<boolean> })
    wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} />)
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('option', { name: /sonnet/ }).getAttribute('aria-selected')).toBe('true')
  })

  it('keeps a newer pick when an older save is refused after it', async () => {
    const answers: Array<(ok: boolean) => void> = []
    useAgentStore.setState({
      setSessionRunSettings: ((_patch: RunSettingsPatch) => new Promise<boolean>((resolve) => { answers.push(resolve) })) as (patch: RunSettingsPatch) => Promise<boolean>,
    })
    wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} />)
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    fireEvent.click(screen.getByRole('option', { name: /gpt-5/ }))
    await act(async () => { answers[0](false) })
    expect(screen.getByRole('option', { name: /gpt-5/ }).getAttribute('aria-selected')).toBe('true')
  })

  // The palette, Settings' model field and the @ picker all match loosely.
  it('finds a model by a loose query, as the other pickers do', () => {
    wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} />)
    fireEvent.change(search(), { target: { value: 'gpt5' } })
    // Ranked results have no heading: the provider's name trails the row.
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['gpt-5OpenAI'])
  })

  it('ranks the closest match first, in one list without provider headings, so Enter picks it', () => {
    const onDone = mock(() => {})
    const models = [model('agy:antigravity-claude-opus-4-6-thinking'), model('anthropic:sonnet'), model('anthropic:opus')]
    wrap(<RunPicker settings={settings({ models })} onStep={() => {}} onDone={onDone} />)
    fireEvent.change(search(), { target: { value: 'opus' } })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['opusClaude', 'antigravity-claude-opus-4-6-thinkingAntigravity'])
    expect(document.querySelector('[role="listbox"] .select-none')).toBeNull()
    fireEvent.keyDown(search(), { key: 'Enter' })
    expect(lastPatch().model).toBe('anthropic:opus')
  })

  // The picker opens upward from the chip: a list that shrank as a search
  // narrowed it moved the search field down under the typing.
  it('keeps the list as tall as it was while a search narrows it', () => {
    wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} />)
    const list = screen.getByRole('listbox', { name: 'Models' })
    list.getBoundingClientRect = () => ({ height: 240 }) as DOMRect
    fireEvent.change(search(), { target: { value: 'g' } })
    fireEvent.change(search(), { target: { value: 'gpt' } })
    expect(list.style.minHeight).toBe('240px')
    fireEvent.change(search(), { target: { value: '' } })
    expect(list.style.minHeight).toBe('')
  })

  it('has no Recent group, even after models were used', () => {
    window.localStorage.setItem('oa.recentModels.v1', JSON.stringify(['openai:gpt-5']))
    wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} />)
    expect(screen.queryByText('Recent')).toBeNull()
  })

  it('keeps the keyboard in the search after a mouse pick, so Enter and the arrows still work', () => {
    wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} />)
    // A row takes no focus on press (WebKit would drop it on the body).
    expect(fireEvent.mouseDown(screen.getByRole('option', { name: /opus/ }))).toBe(false)
  })

  // As in the palette: a list that opens, filters or scrolls under a parked
  // pointer sends a mouse move without the mouse moving.
  it('leaves the highlight to the keyboard while the pointer rests on a row', () => {
    wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} />)
    fireEvent.mouseMove(document.body, { clientX: 30, clientY: 30 })
    fireEvent.mouseMove(screen.getByRole('option', { name: /gpt-5/ }), { clientX: 30, clientY: 30 })
    // Still the running model (its row also says "default").
    expect(highlighted()).toEqual(['sonnetdefault'])
    fireEvent.mouseMove(screen.getByRole('option', { name: /gpt-5/ }), { clientX: 32, clientY: 34 })
    expect(highlighted()).toEqual(['gpt-5'])
  })

  it('keeps the highlight on the same model when the list changes under it', () => {
    const { rerender } = wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} />)
    fireEvent.mouseMove(screen.getByRole('option', { name: /opus/ }), { clientX: 20, clientY: 60 })
    const client = new QueryClient()
    rerender(
      <QueryClientProvider client={client}>
        <RunPicker settings={settings({ models: [model('openai:gpt-5'), model('anthropic:sonnet'), model('anthropic:opus')] })} onStep={() => {}} onDone={() => {}} />
      </QueryClientProvider>,
    )
    expect(highlighted()).toEqual(['opus'])
  })

  it('keeps the level while the model list is still loading and the new model\'s levels are unknown, and closes', () => {
    const onDone = mock(() => {})
    const loading = settings({ modelsLoading: true, models: [model('anthropic:sonnet', []), model('anthropic:opus', [])] })
    wrap(<RunPicker settings={loading} onStep={() => {}} onDone={onDone} />)
    fireEvent.click(screen.getByRole('option', { name: /opus/ }))
    expect(setRun).toHaveBeenCalledWith({ model: 'anthropic:opus', thinkingLevel: 'medium' })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('marks the model list busy while it is still loading, and not once it has loaded', () => {
    const loading = settings({ modelsLoading: true, models: [model('anthropic:opus', [])] })
    const view = wrap(<RunPicker settings={loading} onStep={() => {}} onDone={() => {}} />)
    expect(screen.getByRole('listbox', { name: 'Models' }).getAttribute('aria-busy')).toBe('true')
    view.unmount()
    wrap(<RunPicker settings={settings()} onStep={() => {}} onDone={() => {}} />)
    expect(screen.getByRole('listbox', { name: 'Models' }).hasAttribute('aria-busy')).toBe(false)
  })
})
