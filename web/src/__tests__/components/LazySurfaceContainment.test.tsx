/**
 * The scheduler panel, the onboarding form and the skill form are lazy
 * surfaces over the running app: a chunk that fails to load shows its own
 * card (Close or Escape leaves it, Retry loads again), never the whole-app
 * error page. The surfaces keep their close fade while they work.
 */
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

// The chunks under test fail to load, as a dropped network or a stale deploy
// leaves them: mocked before the surfaces import them.
const chunkFailed = () => { throw new Error('Failed to fetch dynamically imported module') }
mock.module('@/components/SchedulerPanel', () => ({ SchedulerPanel: chunkFailed }))
mock.module('@/components/onboard/OnboardForm', () => ({ OnboardForm: chunkFailed }))
mock.module('@/components/onboard/SkillForm', () => ({ SkillForm: chunkFailed }))

import { AgentChatPanels } from '@/components/AgentChatView/AgentChatPanels'
import { OnboardForm } from '@/components/onboard/LazyOnboardForm'
import { SkillForm } from '@/components/onboard/LazySkillForm'
import { useOnboardStore } from '@/stores/useOnboardStore'
import { useSkillFormStore, type SkillFormRequest } from '@/stores/useSkillFormStore'

afterEach(cleanup)

let quiet: ReturnType<typeof spyOn>
beforeEach(() => {
  quiet = spyOn(console, 'error').mockImplementation(() => {})
  useOnboardStore.setState({ open: false })
  useSkillFormStore.setState({ request: null })
})
afterEach(() => quiet.mockRestore())

function Panels({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <AgentChatPanels
      schedulerOpen={open}
      onCloseScheduler={onClose}
      showPalette={false}
      palettePage={[]}
      paletteKey={0}
      paletteCommands={[]}
      quickOpenOpen={false}
      quickOpenQuery=""
      quickOpenWorkspaceFiles={[]}
      onClosePalette={() => {}}
      onCloseQuickOpen={() => {}}
    />
  )
}

describe('the scheduler panel stays contained', () => {
  it('shows its own card over the app, Close leaves it, and reopening tries again', async () => {
    let open = true
    const view = render(<Panels open={open} onClose={() => { open = false; view.rerender(<Panels open={open} onClose={() => {}} />) }} />)

    await screen.findByText("Couldn't show Automations")
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    // The card leaves with the panel: nothing is re-rendered over the app.
    await waitFor(() => expect(screen.queryByText("Couldn't show Automations")).toBeNull())

    // Reopening tries the load again: still failing, so the card returns.
    open = true
    view.rerender(<Panels open={open} onClose={() => {}} />)
    await screen.findByText("Couldn't show Automations")
  })
})

describe('the onboarding form stays contained', () => {
  it('shows its own card, Close closes the form and the card, and reopening tries again', async () => {
    useOnboardStore.getState().show()
    render(<OnboardForm workspace="w" />)

    await screen.findByText("Couldn't show the onboarding form")
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    expect(useOnboardStore.getState().open).toBe(false)
    await waitFor(() => expect(screen.queryByText("Couldn't show the onboarding form")).toBeNull())

    useOnboardStore.getState().show()
    await screen.findByText("Couldn't show the onboarding form")
  })

  it('Escape leaves the card too', async () => {
    useOnboardStore.getState().show()
    render(<OnboardForm workspace="w" />)

    await screen.findByText("Couldn't show the onboarding form")
    fireEvent.keyDown(window, { key: 'Escape' })

    expect(useOnboardStore.getState().open).toBe(false)
    await waitFor(() => expect(screen.queryByText("Couldn't show the onboarding form")).toBeNull())
  })
})

describe('the skill form stays contained', () => {
  it('shows its own card, Close cancels the form and the card, and reopening tries again', async () => {
    const request = { name: 'demo/skill', description: '', form: {} as SkillFormRequest['form'] }
    useSkillFormStore.getState().show(request)
    render(<SkillForm workspace="w" />)

    await screen.findByText("Couldn't show the skill form")
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    expect(useSkillFormStore.getState().request).toBeNull()
    await waitFor(() => expect(screen.queryByText("Couldn't show the skill form")).toBeNull())

    useSkillFormStore.getState().show(request)
    await screen.findByText("Couldn't show the skill form")
  })
})
