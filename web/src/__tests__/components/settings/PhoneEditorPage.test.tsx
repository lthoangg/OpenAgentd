/**
 * The phone's file editor inside Settings: one way back, which asks once
 * when there are edits, and a Discard that drops them.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { PhoneEditorPage } from '@/components/settings/PhoneEditorPage'
import { useSettingsStore } from '@/stores/useSettingsStore'

afterEach(cleanup)

function renderEditor(dirty: boolean) {
  const events: string[] = []
  render(
    <div data-settings-modal="">
      <PhoneEditorPage open list="Agents" title="review.md" dirty={dirty} onLeave={() => events.push('leave')} onDiscard={() => events.push('discard')}>
        <textarea aria-label="Edit review.md" />
      </PhoneEditorPage>
    </div>,
  )
  return events
}

describe('PhoneEditorPage', () => {
  it('sits inside the Settings sheet with its bar: ‹ Agents and the file name', () => {
    renderEditor(false)
    const page = screen.getByRole('region', { name: 'review.md' })
    expect(page.closest('[data-settings-modal]')).not.toBeNull()
    expect(screen.getByRole('heading', { name: 'review.md' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Back to Agents' })).toBeTruthy()
  })

  it('leaves at once when nothing changed', () => {
    const events = renderEditor(false)
    fireEvent.click(screen.getByRole('button', { name: 'Back to Agents' }))
    expect(events).toEqual(['leave'])
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('asks once with edits, and Discard drops them and leaves', async () => {
    const events = renderEditor(true)
    fireEvent.click(screen.getByRole('button', { name: 'Back to Agents' }))
    expect(events).toEqual([])
    expect(await screen.findByText('Your unsaved changes to review.md will be lost.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(events).toEqual(['discard', 'leave'])
  })

  it('takes Escape (Android Back) as its own ‹, before Settings does', async () => {
    const events = renderEditor(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(await screen.findByText('Your unsaved changes to review.md will be lost.')).toBeTruthy()
    expect(events).toEqual([])
  })
})

describe('Settings Discard', () => {
  it('counts each Discard, so Settings remounts the page without its edits', () => {
    useSettingsStore.setState({ open: true, dirtyDrafts: { agents: true }, pendingNavigation: { index: true }, discards: 0 })
    useSettingsStore.getState().resolvePendingNavigation(true)
    expect(useSettingsStore.getState().discards).toBe(1)
    useSettingsStore.setState({ pendingNavigation: { index: true } })
    useSettingsStore.getState().resolvePendingNavigation(false)
    expect(useSettingsStore.getState().discards).toBe(1)
  })
})
