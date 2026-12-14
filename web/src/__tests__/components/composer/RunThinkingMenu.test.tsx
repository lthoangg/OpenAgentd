/**
 * The run chip's thinking menu: the running model's levels by their whole
 * names, one row each. A click, Enter or a digit picks and closes; the arrows
 * sideways and Tab move to the neighbouring run menu.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import type { ModelCatalogEntry } from '@/api/types'
import { RunThinkingMenu } from '@/components/composer/RunThinkingMenu'
import type { RunSettings } from '@/components/composer/useRunSettings'
import { useAgentStore } from '@/stores/useAgentStore'
import type { RunSettingsPatch } from '@/stores/useAgentStore/types'

afterEach(cleanup)

const setRun = mock(async (_patch: unknown) => true)

beforeEach(() => {
  setRun.mockClear()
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
    models: [model('anthropic:sonnet'), model('anthropic:opus')],
    modelsLoading: false,
    providerInfo: undefined,
    accounts: null,
    credentialId: null,
    pinnedAccount: null,
    inUseAccount: null,
    ...over,
  }
}

const group = () => screen.getByRole('radiogroup', { name: /^Thinking for / })
const radios = () => within(group()).getAllByRole('radio')
const names = () => radios().map((r) => r.getAttribute('aria-label'))
const checked = () => radios().find((r) => r.getAttribute('aria-checked') === 'true')?.getAttribute('aria-label')

async function frame() {
  await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
}

describe('RunThinkingMenu', () => {
  it("lists the running model's levels, the agent's own level marked as its default", () => {
    render(<RunThinkingMenu settings={settings()} onDone={() => {}} onStep={() => {}} />)
    expect(group().getAttribute('aria-label')).toBe('Thinking for anthropic:sonnet')
    expect(names()).toEqual(['Low', 'Medium, default', 'High'])
    expect(checked()).toBe('Medium, default')
  })

  it('leads with Auto, the model\'s own level, when the agent sets none on this model', () => {
    render(<RunThinkingMenu settings={settings({ model: 'anthropic:opus', thinkingLevel: null })} onDone={() => {}} onStep={() => {}} />)
    expect(names()).toEqual(["Auto, model's own", 'Low', 'Medium', 'High'])
    expect(checked()).toBe("Auto, model's own")
  })

  it('names every level in full, with its digit', () => {
    render(<RunThinkingMenu settings={settings({ models: [model('anthropic:sonnet', ['low', 'high', 'xhigh', 'max'])], agentThinkingLevel: null, thinkingLevel: null })} onDone={() => {}} onStep={() => {}} />)
    expect(radios().map((r) => r.textContent)).toEqual(["Automodel's own0", 'Low1', 'High2', 'Extra high3', 'Max4'])
  })

  it('saves a clicked level and closes', () => {
    const onDone = mock(() => {})
    render(<RunThinkingMenu settings={settings()} onDone={onDone} onStep={() => {}} />)
    fireEvent.click(within(group()).getByRole('radio', { name: 'High' }))
    expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: 'high' })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it("stores the agent's own level, and Auto, as no override", () => {
    const view = render(<RunThinkingMenu settings={settings({ thinkingLevel: 'high' })} onDone={() => {}} onStep={() => {}} />)
    fireEvent.click(within(group()).getByRole('radio', { name: 'Medium, default' }))
    expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: null })
    view.unmount()
    render(<RunThinkingMenu settings={settings({ model: 'anthropic:opus', thinkingLevel: 'low' })} onDone={() => {}} onStep={() => {}} />)
    fireEvent.click(within(group()).getByRole('radio', { name: /^Auto/ }))
    expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: null })
  })

  it('closes without saving when the level in effect is picked again', () => {
    const onDone = mock(() => {})
    render(<RunThinkingMenu settings={settings()} onDone={onDone} onStep={() => {}} />)
    fireEvent.click(within(group()).getByRole('radio', { name: 'Medium, default' }))
    expect(setRun).not.toHaveBeenCalled()
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('picks by position with a digit and closes at once', () => {
    const onDone = mock(() => {})
    render(<RunThinkingMenu settings={settings({ model: 'anthropic:opus', thinkingLevel: null })} onDone={onDone} onStep={() => {}} />)
    fireEvent.keyDown(group(), { key: '3' })
    expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: 'high' })
    expect(onDone).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(group(), { key: '9' })
    expect(setRun).toHaveBeenCalledTimes(1)
  })

  it('starts on the level in effect, moves with ↑↓ and picks with Enter', async () => {
    const onDone = mock(() => {})
    render(<RunThinkingMenu settings={settings()} onDone={onDone} onStep={() => {}} />)
    await frame()
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Medium, default')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement?.getAttribute('aria-label')).toBe('High')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Low')
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    expect(setRun).toHaveBeenLastCalledWith({ thinkingLevel: 'low' })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('hands the keys to the neighbouring run menu with ←, → and Tab', () => {
    const onStep = mock((_dir: unknown) => {})
    render(<RunThinkingMenu settings={settings()} onDone={() => {}} onStep={onStep} />)
    const radio = radios()[0]
    fireEvent.keyDown(radio, { key: 'ArrowRight' })
    fireEvent.keyDown(radio, { key: 'ArrowLeft' })
    fireEvent.keyDown(radio, { key: 'Tab' })
    fireEvent.keyDown(radio, { key: 'Tab', shiftKey: true })
    expect(onStep.mock.calls).toEqual([[1], [-1], [1], [-1]])
    expect(setRun).not.toHaveBeenCalled()
  })

  it('takes the touch size and no digits in the phone sheet, focusing nothing', async () => {
    render(<RunThinkingMenu settings={settings()} onDone={() => {}} onStep={() => {}} touch />)
    await frame()
    expect(radios()[0].className).toContain('min-h-(--phone-control)')
    expect(group().querySelector('kbd')).toBeNull()
    expect(document.activeElement).toBe(document.body)
  })
})
