/**
 * Settings → Voice: the languages most likely wanted come first, the rest
 * after Show all or a search, each with one size that does not change.
 */
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { VoiceSettingsPage } from '@/components/settings/pages/settings.voice'
import { languageBytes } from '@/stores/useVoiceStore'
import { LANGUAGES } from '@/utils/voice/models'
import { formatBytes } from '@/utils/format'

afterEach(cleanup)

const offers = () => screen.getAllByRole('button', { name: /^Download / }).map((b) => b.getAttribute('aria-label'))

describe('VoiceSettingsPage', () => {
  it('offers English and Vietnamese, then every language on Show all', () => {
    render(<VoiceSettingsPage />)
    expect(offers()).toEqual(['Download English', 'Download Vietnamese'])
    expect(screen.getAllByText(formatBytes(languageBytes(LANGUAGES[0]!))).length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: `Show all ${LANGUAGES.length}` }))
    expect(offers()).toHaveLength(LANGUAGES.length)
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull()
  })

  it('searches the full list', () => {
    render(<VoiceSettingsPage />)
    expect(screen.queryByRole('searchbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Show all/ }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search languages' }), { target: { value: 'arab' } })
    expect(offers()).toEqual(['Download Arabic'])
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search languages' }), { target: { value: 'zzz' } })
    expect(screen.getByText('No language has that name')).toBeInTheDocument()
  })
})
