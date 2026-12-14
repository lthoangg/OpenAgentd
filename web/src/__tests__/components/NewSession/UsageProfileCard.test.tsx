/**
 * The first-run question: Writing software keeps Developer, Other work picks
 * Ask first, Skip writes nothing; the answer opens the getting-started card,
 * and a user who already set permissions is not asked. Asked again on
 * request, it always shows, marks the current choice and saves a change.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'

import type { PermissionSettings } from '@/api/client'
import { renderWithQuery } from '../../helpers/settings/query'

const { UsageProfileCard } = await import('@/components/NewSession/UsageProfileCard')
const { useGettingStartedStore } = await import('@/stores/useGettingStartedStore')
const { useToastStore } = await import('@/stores/useToastStore')

const REAL_FETCH = globalThis.fetch
let current: PermissionSettings
let puts: Record<string, unknown>[] = []
let failPut = false
let model: string | null = 'local:stub'

function settings(over: Partial<PermissionSettings> = {}): PermissionSettings {
  return {
    preset: 'developer',
    presets: {
      developer: { rules: [], edited: false, problems: [] },
      ask_first: { rules: [{ tool: 'shell', action: 'ask' }], edited: false, problems: [] },
      restricted: { rules: [{ tool: 'shell', action: 'deny' }], edited: false, problems: [] },
    },
    tools: ['shell'],
    ...over,
  }
}

beforeEach(() => {
  puts = []
  failPut = false
  model = 'local:stub'
  current = settings()
  useGettingStartedStore.setState({ offered: true, profile: true, again: false })
  useToastStore.setState({ toasts: [] })
  globalThis.fetch = mock((...args: unknown[]) => {
    const init = args[1] as RequestInit | undefined
    if (String(args[0]).endsWith('/agent/settings')) return Promise.resolve(new Response(JSON.stringify({ model, thinking_level: null })))
    if (init?.method === 'PUT') {
      if (failPut) return Promise.resolve(new Response(JSON.stringify({ detail: 'No.' }), { status: 500 }))
      const body = JSON.parse(String(init.body)) as { preset?: PermissionSettings['preset'] }
      puts.push(body as Record<string, unknown>)
      if (body.preset) current = { ...current, preset: body.preset }
    }
    return Promise.resolve(new Response(JSON.stringify(current)))
  }) as unknown as typeof fetch
})
afterEach(() => {
  cleanup()
  globalThis.fetch = REAL_FETCH
})

describe('UsageProfileCard', () => {
  it('asks with example roles, not a job title field', async () => {
    renderWithQuery(<UsageProfileCard />)
    const card = await screen.findByRole('region', { name: 'How will you use OpenAgentd?' })
    expect(card.textContent).toContain('Software engineer, data scientist, DevOps, student learning to code')
    expect(card.textContent).toContain('Designer, analyst, marketer, researcher, writer, founder, operations')
    expect(card.querySelector('input')).toBeNull()
  })

  it('says which model replies use, in place of a "connected" toast', async () => {
    renderWithQuery(<UsageProfileCard />)
    expect((await screen.findByText('Replies use local:stub.')).className).toContain('text-(--color-text-muted)')
  })

  it('says nothing about a model when the agent has none', async () => {
    model = null
    renderWithQuery(<UsageProfileCard />)
    await screen.findByRole('region', { name: 'How will you use OpenAgentd?' })
    expect(screen.queryByText(/Replies use/)).toBeNull()
  })

  it('keeps Developer for Writing software and shows the tips next, writing nothing', async () => {
    renderWithQuery(<UsageProfileCard />)
    fireEvent.click(await screen.findByRole('button', { name: /^Writing software/ }))
    expect(useGettingStartedStore.getState()).toMatchObject({ offered: true, profile: false })
    expect(puts).toEqual([])
  })

  it('picks Ask first for Other work, then shows the tips', async () => {
    renderWithQuery(<UsageProfileCard />)
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /^Other work/ })) })
    await waitFor(() => expect(useGettingStartedStore.getState().profile).toBe(false))
    expect(puts).toEqual([{ preset: 'ask_first' }])
    expect(useGettingStartedStore.getState().offered).toBe(true)
  })

  it('stays on the question and says so when the preset could not be saved', async () => {
    failPut = true
    renderWithQuery(<UsageProfileCard />)
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /^Other work/ })) })
    await waitFor(() => expect(useToastStore.getState().toasts.length).toBe(1))
    expect(useToastStore.getState().toasts[0].title).toBe("Couldn't save permissions")
    expect(useGettingStartedStore.getState().profile).toBe(true)
  })

  it('writes nothing on Skip', async () => {
    renderWithQuery(<UsageProfileCard />)
    fireEvent.click(await screen.findByRole('button', { name: 'Skip' }))
    expect(useGettingStartedStore.getState().profile).toBe(false)
    expect(puts).toEqual([])
  })

  it('does not ask someone who already chose a preset or wrote rules', async () => {
    current = settings({ preset: 'restricted' })
    renderWithQuery(<UsageProfileCard />)
    await waitFor(() => expect(useGettingStartedStore.getState().profile).toBe(false))
    expect(screen.queryByRole('region', { name: 'How will you use OpenAgentd?' })).toBeNull()
    useGettingStartedStore.setState({ offered: true, profile: true })
    cleanup()
    current = settings({ presets: { ...settings().presets, developer: { rules: [{ tool: 'shell', action: 'ask' }], edited: true, problems: [] } } })
    renderWithQuery(<UsageProfileCard />)
    await waitFor(() => expect(useGettingStartedStore.getState().profile).toBe(false))
  })

  describe('asked again', () => {
    beforeEach(() => useGettingStartedStore.setState({ offered: true, profile: true, again: true }))

    it('shows even after permissions were changed, with the current choice marked', async () => {
      current = settings({ preset: 'ask_first' })
      renderWithQuery(<UsageProfileCard />)
      expect((await screen.findByRole('button', { name: /^Other work/ })).getAttribute('aria-pressed')).toBe('true')
      expect(screen.getByRole('button', { name: /^Writing software/ }).getAttribute('aria-pressed')).toBe('false')
      expect(useGettingStartedStore.getState().profile).toBe(true)
    })

    it('marks nothing for a preset that is neither answer', async () => {
      current = settings({ preset: 'restricted' })
      renderWithQuery(<UsageProfileCard />)
      expect((await screen.findByRole('button', { name: /^Other work/ })).getAttribute('aria-pressed')).toBe('false')
      expect(screen.getByRole('button', { name: /^Writing software/ }).getAttribute('aria-pressed')).toBe('false')
    })

    it('saves Developer when the answer changes, and writes nothing when it does not', async () => {
      current = settings({ preset: 'ask_first' })
      renderWithQuery(<UsageProfileCard />)
      await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /^Writing software/ })) })
      await waitFor(() => expect(useGettingStartedStore.getState().profile).toBe(false))
      expect(puts).toEqual([{ preset: 'developer' }])

      useGettingStartedStore.setState({ profile: true })
      puts = []
      await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /^Writing software/ })) })
      await waitFor(() => expect(useGettingStartedStore.getState().profile).toBe(false))
      expect(puts).toEqual([])
    })

    it('writes nothing on Skip', async () => {
      current = settings({ preset: 'ask_first' })
      renderWithQuery(<UsageProfileCard />)
      fireEvent.click(await screen.findByRole('button', { name: 'Skip' }))
      expect(useGettingStartedStore.getState().profile).toBe(false)
      expect(puts).toEqual([])
    })
  })
})
