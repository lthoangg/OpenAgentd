/**
 * The run chip's phone sheet: model, thinking and account as tabs at the
 * foot of one sheet, one list at a time, changed by a tap on a tab or a
 * sideways swipe on the list. Driven through the real store and
 * ``useRunSettings``.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { ProviderInfo, StoredCredential } from '@/api/client'
import type { ModelCatalogEntry } from '@/api/types'

let ticks = 0
mock.module('@/lib/haptics', () => ({
  selectionHapticFeedback: () => { ticks += 1 },
  softHapticFeedback: () => undefined,
  mediumHapticFeedback: () => undefined,
  alignmentHapticFeedback: () => undefined,
  outcomeHapticFeedback: () => undefined,
  haptic: () => undefined,
}))

const { RunSheet, SWIPE_EDGE_PX } = await import('@/components/composer/RunSheet')
const { useRunSettings } = await import('@/components/composer/useRunSettings')
const { queryKeys } = await import('@/queries')
const { agentRegistryQueryOptions } = await import('@/queries/agent-registry')
const { isOverlayOpen, runPickerFocusOf } = await import('@/stores/overlay-state')
const { useAgentStore } = await import('@/stores/useAgentStore')
const { useUIStore } = await import('@/stores/useUIStore')

const WORKSPACE = '/repo'
const WIDTH = 300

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
  const open = useUIStore((s) => isOverlayOpen(s, 'runPicker'))
  return <RunSheet settings={settings} open={open} onClose={() => useUIStore.getState().closeAll()} />
}

/** Mounts the sheet open on ``focus``; ``agentModel`` picks what the run has. */
function mount(focus: 'model' | 'thinking' | 'account' = 'model', agentModel = 'anthropic:sonnet') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(queryKeys.settings.providers(), {
    providers: [
      provider('anthropic', 'Provider A', [credential('c1', 'Work'), credential('c2', 'Home')]),
      provider('local', 'Local', []),
    ],
  })
  client.setQueryData(queryKeys.agentFiles.registry(), { models: [model('anthropic:sonnet'), model('anthropic:haiku'), model('local:qwen', [])] })
  client.setQueryData(agentRegistryQueryOptions(WORKSPACE).queryKey, { agents: [{ name: 'code', model: agentModel, thinking_level: 'high' }] })
  useUIStore.getState().openRunPicker(focus)
  render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  )
}

const focus = () => runPickerFocusOf(useUIStore.getState().uiOverlay)
const stage = () => document.querySelector('[data-run-pane]')!.parentElement as HTMLElement
const pane = (menu: string) => document.querySelector(`[data-run-pane="${menu}"]`) as HTMLElement

/** A touch from ``x0`` through ``xs`` (and ``ys``), then lifted. */
function swipe(x0: number, xs: number[], ys: number[] = xs.map(() => 300)) {
  const el = stage()
  fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientX: x0, clientY: 300 })
  xs.forEach((x, i) => fireEvent.pointerMove(el, { pointerId: 1, clientX: x, clientY: ys[i] }))
  fireEvent.pointerUp(el, { pointerId: 1, clientX: xs.at(-1), clientY: ys.at(-1) })
}

const realClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')

beforeEach(() => {
  ticks = 0
  window.localStorage.clear()
  globalThis.fetch = mock(async () => new Response('{}')) as unknown as typeof fetch
  useAgentStore.setState({ sessionId: null, sessionModel: null, sessionThinkingLevel: null, sessionCredentialId: null })
  useUIStore.getState().closeAll()
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => WIDTH })
})

afterEach(() => {
  cleanup()
  if (realClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', realClientWidth)
})

describe('RunSheet tabs', () => {
  it('puts a tab for each menu the run has at the foot, the chip opening on Model', async () => {
    mount()
    const bar = await screen.findByRole('tablist', { name: 'Run settings' })
    const tabs = within(bar).getAllByRole('tab')
    expect(tabs.map((tab) => tab.getAttribute('aria-label'))).toEqual(['Model: sonnet', 'Thinking: High', 'Account: Work'])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    expect(pane('model').inert).toBe(false)
    expect(pane('thinking').inert).toBe(true)
  })

  it('opens on Thinking for /think and on Account for /account', async () => {
    mount('account')
    expect((await screen.findByRole('tab', { name: /^Account/ })).getAttribute('aria-selected')).toBe('true')
    expect(pane('account').inert).toBe(false)
    cleanup()
    mount('thinking')
    expect((await screen.findByRole('tab', { name: /^Thinking/ })).getAttribute('aria-selected')).toBe('true')
  })

  it('has no bar when the run has only the model menu', async () => {
    mount('model', 'local:qwen')
    await screen.findByRole('searchbox', { name: 'Search models' })
    expect(screen.queryByRole('tablist')).toBeNull()
  })

  it('shows the tapped tab’s list, with a tick', async () => {
    mount()
    fireEvent.click(await screen.findByRole('tab', { name: /^Thinking/ }))
    expect(focus()).toBe('thinking')
    expect(pane('thinking').inert).toBe(false)
    expect(pane('model').inert).toBe(true)
    expect(ticks).toBe(1)
  })

  it('stays open when a level is picked, with the pick checked', async () => {
    mount('thinking')
    const levels = await screen.findByRole('radiogroup', { name: /^Thinking for / })
    fireEvent.click(within(levels).getByRole('radio', { name: /Low/ }))
    expect(isOverlayOpen(useUIStore.getState(), 'runPicker')).toBe(true)
    expect(within(levels).getByRole('radio', { name: /Low/ }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Thinking: Low' })).toBeTruthy()
  })

  it('stays open when a model or an account is picked', async () => {
    mount('model')
    fireEvent.click(await screen.findByRole('option', { name: /haiku/ }))
    expect(isOverlayOpen(useUIStore.getState(), 'runPicker')).toBe(true)
    cleanup()
    mount('account')
    const accounts = await screen.findByRole('radiogroup', { name: /account/i })
    fireEvent.click(within(accounts).getByRole('radio', { name: /Home/ }))
    expect(isOverlayOpen(useUIStore.getState(), 'runPicker')).toBe(true)
  })

  it('steps the bar aside while the model search has the keyboard', async () => {
    mount()
    const search = await screen.findByRole('searchbox', { name: 'Search models' })
    act(() => { search.focus() })
    expect(screen.queryByRole('tablist')).toBeNull()
    act(() => { search.blur() })
    expect(screen.getByRole('tablist')).toBeTruthy()
  })
})

describe('RunSheet swipe', () => {
  it('changes to the next tab past 30% of the width', async () => {
    mount()
    await screen.findByRole('tablist')
    // Slow enough at the end not to count as a flick.
    swipe(200, [185, 150, 100, 100, 100, 100, 100, 100])
    expect(focus()).toBe('thinking')
    expect(ticks).toBe(1)
  })

  it('changes on a flick however short', async () => {
    mount()
    await screen.findByRole('tablist')
    swipe(200, [185, 170])
    expect(focus()).toBe('thinking')
  })

  it('settles back from a short, slow swipe', async () => {
    mount()
    await screen.findByRole('tablist')
    swipe(200, [185, 170, 180, 180, 180, 180, 180, 180])
    expect(focus()).toBe('model')
    expect(ticks).toBe(0)
  })

  it('goes back to the previous tab on a swipe right', async () => {
    mount('thinking')
    await screen.findByRole('tablist')
    swipe(100, [115, 200, 250, 250, 250, 250, 250, 250])
    expect(focus()).toBe('model')
  })

  it('does not move where there is no tab on that side', async () => {
    mount()
    await screen.findByRole('tablist')
    const el = stage()
    fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientX: 100, clientY: 300 })
    fireEvent.pointerMove(el, { pointerId: 1, clientX: 115, clientY: 300 })
    fireEvent.pointerMove(el, { pointerId: 1, clientX: 250, clientY: 300 })
    expect(pane('model').style.transform).toBe('translateX(0px)')
    fireEvent.pointerUp(el, { pointerId: 1, clientX: 250, clientY: 300 })
    expect(focus()).toBe('model')
  })

  it('follows the finger, its neighbour beside it, while held', async () => {
    mount()
    await screen.findByRole('tablist')
    const el = stage()
    fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientX: 200, clientY: 300 })
    fireEvent.pointerMove(el, { pointerId: 1, clientX: 185, clientY: 300 })
    fireEvent.pointerMove(el, { pointerId: 1, clientX: 120, clientY: 300 })
    expect(pane('model').style.transform).toBe('translateX(-80px)')
    expect(pane('thinking').style.transform).toBe(`translateX(${WIDTH - 80}px)`)
    expect(pane('thinking').style.visibility).toBe('visible')
    expect(el.hasAttribute('data-swiping')).toBe(true)
    fireEvent.pointerCancel(el, { pointerId: 1 })
    expect(focus()).toBe('model')
  })

  it('leaves a touch at the screen edge to the system', async () => {
    mount()
    await screen.findByRole('tablist')
    swipe(window.innerWidth - SWIPE_EDGE_PX / 2, [window.innerWidth - 100, window.innerWidth - 200])
    expect(focus()).toBe('model')
  })

  it('leaves a drag that goes down first to the list’s scroll', async () => {
    mount()
    await screen.findByRole('tablist')
    swipe(200, [196, 100], [320, 330])
    expect(focus()).toBe('model')
  })

  it('never picks the row a swipe lifts on', async () => {
    mount('thinking')
    const levels = await screen.findByRole('radiogroup', { name: /^Thinking for / })
    const low = within(levels).getByRole('radio', { name: /Low/ })
    fireEvent.pointerDown(low, { pointerId: 1, button: 0, clientX: 200, clientY: 300 })
    fireEvent.pointerMove(low, { pointerId: 1, clientX: 185, clientY: 300 })
    fireEvent.pointerMove(low, { pointerId: 1, clientX: 180, clientY: 300 })
    fireEvent.pointerMove(low, { pointerId: 1, clientX: 180, clientY: 300 })
    fireEvent.pointerUp(low, { pointerId: 1, clientX: 180, clientY: 300 })
    fireEvent.click(low)
    expect(isOverlayOpen(useUIStore.getState(), 'runPicker')).toBe(true)
    expect(within(levels).getByRole('radio', { name: /High/ }).getAttribute('aria-checked')).toBe('true')
  })
})

describe('RunSheet with reduced motion', () => {
  it('cross-fades the lists in place on a tap', async () => {
    const savedMatch = window.matchMedia
    const savedAnimate = Element.prototype.animate
    const frames: Keyframe[][] = []
    window.matchMedia = ((query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
    Element.prototype.animate = function (this: Element, keyframes: Keyframe[]) {
      if (this instanceof HTMLElement && this.dataset.runPane) frames.push(keyframes)
      return { cancel() {}, finished: Promise.resolve() } as unknown as Animation
    }
    try {
      mount()
      fireEvent.click(await screen.findByRole('tab', { name: /^Thinking/ }))
      expect(frames.length).toBe(2)
      for (const keyframes of frames) {
        for (const frame of keyframes) expect(['none', 'translateX(0px)', 'translateX(0px)'].includes(String(frame.transform))).toBe(true)
      }
    } finally {
      window.matchMedia = savedMatch
      Element.prototype.animate = savedAnimate
    }
  })
})
