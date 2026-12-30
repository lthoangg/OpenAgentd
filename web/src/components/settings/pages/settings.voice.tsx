/**
 * Settings → Voice: the languages this device can turn into text and the
 * microphone it listens to. Everything here is this device's own: the
 * models are kept on it, and no server is asked.
 */
import { useEffect, useState } from 'react'

import { SettingsPage } from '@/components/settings/SettingsPage'
import { EmptyState } from '@/components/ui/empty-state'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { ROW_PAD } from '@/components/ui/panel-tokens'
import { SearchBar } from '@/components/ui/search-bar'
import { VoiceLanguageRow } from '@/components/voice/VoiceLanguageRow'
import { modelState, readyLanguages, useVoiceStore } from '@/stores/useVoiceStore'
import { formatBytes } from '@/utils/format'
import { LANGUAGES, VAD } from '@/utils/voice/models'

/** The system's own choice: a device id is never empty. */
const SYSTEM = ''

function MicrophoneRow() {
  const chosen = useVoiceStore((s) => s.microphone)
  const setMicrophone = useVoiceStore((s) => s.setMicrophone)
  const [microphones, setMicrophones] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    let shown = true
    const read = () => {
      void import('@/lib/voice/microphones').then(({ listMicrophones }) => listMicrophones()).then((found) => { if (shown) setMicrophones(found) })
    }
    read()
    navigator.mediaDevices?.addEventListener?.('devicechange', read)
    return () => {
      shown = false
      navigator.mediaDevices?.removeEventListener?.('devicechange', read)
    }
  }, [])
  const known = microphones.some(({ id }) => id === chosen)
  return (
    <PanelRow label="Microphone" description={microphones.length === 0 ? 'Names show here after the first time you talk.' : undefined}>
      <Dropdown aria-label="Microphone" trigger="System default" value={known && chosen ? chosen : SYSTEM} onValueChange={(id) => setMicrophone(id === SYSTEM ? null : id)} align="end">
        {[{ id: SYSTEM, name: 'System default' }, ...microphones].map(({ id, name }) => <DropdownItem key={id} value={id}>{name}</DropdownItem>)}
      </Dropdown>
    </PanelRow>
  )
}

export function VoiceSettingsPage() {
  const voice = useVoiceStore()
  const [query, setQuery] = useState('')
  useEffect(() => { void useVoiceStore.getState().load() }, [])

  const here = readyLanguages(voice)
  const files = new Set(here.map(({ model }) => model))
  const used = [...files].reduce((sum, { bytes }) => sum + bytes, modelState(voice.voiceModels, VAD).kind === 'ready' ? VAD.bytes : 0)
  const wanted = query.trim().toLowerCase()
  const others = LANGUAGES.filter((language) => !here.includes(language) && language.name.toLowerCase().includes(wanted))

  return (
    <SettingsPage title="Voice" description="Talk instead of typing. Speech becomes text on this device: audio never leaves it, and it works offline once a language is here.">
      <PanelSection title="Listening" flush>
        <MicrophoneRow />
      </PanelSection>
      {here.length > 0 && (
        <PanelSection title="On this device" description={`${formatBytes(used)} used. The language beside the timer switches between these while you talk.`} flush>
          {here.map((language) => <VoiceLanguageRow key={language.code} language={language} removable className={ROW_PAD} />)}
        </PanelSection>
      )}
      <PanelSection
        title="Languages"
        description="Each downloads once, from Hugging Face. Tested with English and Vietnamese."
        actions={<SearchBar value={query} onSearch={setQuery} placeholder="Filter languages" aria-label="Filter languages" />}
        flush
      >
        {others.length === 0
          ? <EmptyState title="No language matches" />
          : others.map((language) => <VoiceLanguageRow key={language.code} language={language} className={ROW_PAD} />)}
      </PanelSection>
    </SettingsPage>
  )
}
