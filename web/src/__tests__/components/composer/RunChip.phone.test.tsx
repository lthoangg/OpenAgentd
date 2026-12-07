/**
 * On a phone the run deck has one chip for how a message runs: the model in
 * sans; its one sheet picks model, thinking and mode (redesign 6.5, gallery
 * page 5). The deck keeps the Build / Plan chip beside it.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { isOverlayOpen } from '@/stores/overlay-state'

mock.module('@/hooks/use-mobile', () => ({
  useIsMobile: () => true,
  MOBILE_QUERY: '(max-width: 767px), (max-height: 580px)',
}))
mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => true }))
mock.module('@/lib/haptics', () => ({
  selectionHapticFeedback: () => undefined,
  softHapticFeedback: () => undefined,
  mediumHapticFeedback: () => undefined,
  alignmentHapticFeedback: () => undefined,
  outcomeHapticFeedback: () => undefined,
  haptic: () => undefined,
}))

const { RunChip } = await import('@/components/composer/RunChip')
const { useUIStore } = await import('@/stores/useUIStore')
type RunSettings = import('@/components/composer/useRunSettings').RunSettings

afterEach(() => {
  cleanup()
  useUIStore.setState({ uiOverlay: { kind: 'none' } })
})

function settings(): RunSettings {
  return {
    agentName: 'code', agentModel: 'anthropic:claude-sonnet-4-5', agentThinkingLevel: null,
    model: 'anthropic:claude-sonnet-4-5', provider: 'anthropic', thinkingLevel: 'high',
    models: [], modelsLoading: false, providerInfo: undefined,
    accounts: null, credentialId: null, pinnedAccount: null, inUseAccount: null,
  }
}

function renderChip(mode?: Parameters<typeof RunChip>[0]['mode']) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  render(
    <QueryClientProvider client={client}>
      <RunChip settings={settings()} mode={mode} />
    </QueryClientProvider>,
  )
}

describe('RunChip on a phone', () => {
  it('names only the model, in sans: Build / Plan is its own toggle', () => {
    renderChip()
    const chip = screen.getByRole('button', { name: /^Model / })
    expect(chip.textContent).not.toContain('Build')
    const model = chip.querySelector('[data-run-chip-model]') as HTMLElement
    expect(model.className).not.toContain('font-mono')
  })

  it('holds model, thinking and mode in one sheet; a mode pick keeps it open', () => {
    const picked: string[] = []
    renderChip({ value: 'code', pending: false, disabled: false, onChange: (next) => picked.push(next) })
    fireEvent.click(screen.getByRole('button', { name: /^Model / }))
    const sheet = screen.getByRole('dialog', { name: 'Model, thinking and mode' })
    const mode = within(sheet).getByRole('radiogroup', { name: 'Mode' })
    expect(within(mode).getByRole('radio', { name: 'Build' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(within(mode).getByRole('radio', { name: 'Plan' }))
    expect(picked).toEqual(['plan'])
    expect(isOverlayOpen(useUIStore.getState(), 'runPicker')).toBe(true)
  })

  it('says a mode picked mid-turn applies after it, and has no Mode without a session to set it on', () => {
    renderChip({ value: 'plan', pending: true, disabled: false, onChange: () => undefined })
    fireEvent.click(screen.getByRole('button', { name: /^Model / }))
    const sheet = document.querySelector<HTMLElement>('[data-bottom-sheet]')!
    expect(within(sheet).getByText('Applies when the current turn finishes')).toBeTruthy()
    cleanup()
    useUIStore.setState({ uiOverlay: { kind: 'none' } })
    renderChip()
    fireEvent.click(screen.getByRole('button', { name: /^Model / }))
    expect(within(document.querySelector<HTMLElement>('[data-bottom-sheet]')!).queryByRole('radiogroup', { name: 'Mode' })).toBeNull()
  })
})
