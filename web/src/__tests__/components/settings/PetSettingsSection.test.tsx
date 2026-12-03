/**
 * Settings → General → Desktop pet.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { DEFAULT_PET_SETTINGS, type PetSettings } from '@/pet/state'

let stored: PetSettings = DEFAULT_PET_SETTINGS
let patches: Partial<PetSettings>[] = []
let failWrite = false
let onExternalChange: ((settings: PetSettings) => void) | undefined
/** Writes held until the test settles them, in any order. */
let holdWrites = false
let held: Array<{ settle: (ok: boolean) => void }> = []

mock.module('@/lib/pet-setting', () => ({
  PET_SETTINGS_EVENT: 'pet-settings-changed',
  DEFAULT_PET_SETTINGS,
  supportsPet: () => true,
  readPetSettings: async () => stored,
  updatePetSettings: async (patch: Partial<PetSettings>) => {
    patches.push(patch)
    if (holdWrites) {
      return new Promise<PetSettings>((resolve, reject) => {
        held.push({
          settle: (ok) => {
            if (!ok) return reject(new Error("Couldn't save the setting."))
            stored = { ...stored, ...patch }
            resolve(stored)
          },
        })
      })
    }
    if (failWrite) throw new Error("Couldn't save the setting.")
    stored = { ...stored, ...patch }
    return stored
  },
  listenPetSettings: async (onChange: (settings: PetSettings) => void) => {
    onExternalChange = onChange
    return () => {
      onExternalChange = undefined
    }
  },
}))

const { PetSettingsSection } = await import('@/components/settings/PetSettingsSection')

const toggle = (name: string) => screen.findByRole('switch', { name })

beforeEach(() => {
  stored = DEFAULT_PET_SETTINGS
  patches = []
  failWrite = false
  onExternalChange = undefined
  holdWrites = false
  held = []
})
afterEach(cleanup)

describe('PetSettingsSection', () => {
  // An older write that failed after a newer one landed rolled the switch
  // back to what it was before both.
  it('keeps the latest choice when an earlier write fails late', async () => {
    stored = { ...DEFAULT_PET_SETTINGS, enabled: true, movement: 'playful' }
    render(<PetSettingsSection />)
    await screen.findByRole('radio', { name: 'Playful' })
    holdWrites = true
    fireEvent.click(screen.getByRole('radio', { name: 'Calm' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Chaotic' }))
    await act(async () => held[1]!.settle(true))
    await act(async () => held[0]!.settle(false))
    expect(screen.getByRole('radio', { name: 'Chaotic' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('is off by default, as one row: its options show once it is on', async () => {
    render(<PetSettingsSection />)
    expect(await toggle('Show a desktop pet')).toHaveAttribute('aria-checked', 'false')
    // A row that cannot be used does not show.
    expect(screen.getAllByRole('switch')).toHaveLength(1)
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByText(/to change this/)).toBeNull()

    fireEvent.click(await toggle('Show a desktop pet'))
    expect(await toggle('Show notifications in its bubble')).not.toBeDisabled()
    expect(screen.getByRole('radio', { name: 'Playful' })).not.toBeDisabled()
    expect(await toggle('Show pet while OpenAgentd is in front')).not.toBeDisabled()
  })

  it('offers no full-screen switch: the pet always steps aside for full-screen apps', async () => {
    stored = { ...DEFAULT_PET_SETTINGS, enabled: true }
    render(<PetSettingsSection />)
    await toggle('Show pet while OpenAgentd is in front')
    expect(screen.queryByRole('switch', { name: /full-screen/i })).toBeNull()
  })

  it('turns the pet on and saves only that', async () => {
    render(<PetSettingsSection />)
    fireEvent.click(await toggle('Show a desktop pet'))
    await waitFor(() => expect(patches).toEqual([{ enabled: true }]))
    expect(await toggle('Show notifications in its bubble')).not.toBeDisabled()
    expect(await toggle('Show notifications in its bubble')).toHaveAttribute('aria-checked', 'true')
  })

  it('saves each option as it changes', async () => {
    stored = { ...DEFAULT_PET_SETTINGS, enabled: true }
    render(<PetSettingsSection />)
    fireEvent.click(await screen.findByRole('radio', { name: 'Blue' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Duck' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Large' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Chaotic' }))
    fireEvent.click(await toggle('Show pet while OpenAgentd is in front'))
    fireEvent.click(await toggle('Climb on windows'))
    fireEvent.click(await toggle('Finished replies'))
    await waitFor(() =>
      expect(patches).toEqual([
        { colour: 'blue' },
        { character: 'duck' },
        { size: 'large' },
        { movement: 'chaotic' },
        { showWhenFrontmost: true },
        { climb: false },
        { bubbleKinds: { inputNeeded: true, assistantDone: false } },
      ]),
    )
  })

  it('has no ladders switch any more', async () => {
    stored = { ...DEFAULT_PET_SETTINGS, enabled: true }
    render(<PetSettingsSection />)
    await toggle('Climb on windows')
    expect(screen.queryByText('Ladders')).toBeNull()
    expect(document.getElementById('pet-toys')).toBeNull()
  })

  it('shows the kinds of notification only while its bubble shows them', async () => {
    stored = { ...DEFAULT_PET_SETTINGS, enabled: true, bubbles: false }
    render(<PetSettingsSection />)
    await toggle('Show notifications in its bubble')
    expect(screen.queryByRole('switch', { name: 'Questions' })).toBeNull()
    expect(screen.queryByRole('switch', { name: 'Finished replies' })).toBeNull()
    expect(screen.queryByText(/to change this/)).toBeNull()
    expect(screen.getByText('Each walks its own way.')).toBeInTheDocument()

    fireEvent.click(await toggle('Show notifications in its bubble'))
    expect(await toggle('Questions')).not.toBeDisabled()
    expect(await toggle('Finished replies')).not.toBeDisabled()
  })

  // No server sends a reminder notification: the switch controlled nothing.
  it('offers no Reminders switch', async () => {
    stored = { ...DEFAULT_PET_SETTINGS, enabled: true }
    render(<PetSettingsSection />)
    await toggle('Questions')
    expect(screen.queryByRole('switch', { name: 'Reminders' })).toBeNull()
    expect(screen.queryByText(/reminder/i)).toBeNull()
  })

  it('follows a change made from the tray', async () => {
    render(<PetSettingsSection />)
    const main = await toggle('Show a desktop pet')
    await waitFor(() => expect(onExternalChange).toBeDefined())
    act(() => onExternalChange?.({ ...DEFAULT_PET_SETTINGS, enabled: true }))
    await waitFor(() => expect(main).toHaveAttribute('aria-checked', 'true'))
  })

  it('puts the switch back and says why when saving fails', async () => {
    failWrite = true
    render(<PetSettingsSection />)
    const main = await toggle('Show a desktop pet')
    fireEvent.click(main)
    await waitFor(() => expect(main).toHaveAttribute('aria-checked', 'false'))
    expect(screen.getByText("Couldn't save the setting.")).toBeInTheDocument()
  })
})
