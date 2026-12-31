/**
 * The card at the microphone: on the first use, which language to download;
 * when the microphone or the engine could not start, why and what to do.
 */
import { useEffect } from 'react'

import { Button } from '@/components/ui/button'
import { TEXT } from '@/components/ui/panel-tokens'
import type { VoiceFailure } from '@/lib/voice/dictation-state'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { readyLanguages, useVoiceStore } from '@/stores/useVoiceStore'
import { LANGUAGES, type VoiceLanguage } from '@/utils/voice/models'
import { VoiceLanguageRow } from './VoiceLanguageRow'

const FAILURES: Record<VoiceFailure, { title: string; body: string; retry: boolean }> = {
  insecure: {
    title: 'The microphone needs a secure page',
    body: 'Browsers keep it off on plain http:// addresses. Use the OpenAgentd app, open this page on the computer it runs on, or put it behind https.',
    retry: false,
  },
  unsupported: { title: 'No microphone access here', body: 'This browser or system does not let web pages record. Try the OpenAgentd app or another browser.', retry: false },
  denied: { title: 'The microphone is not allowed', body: "Allow it for OpenAgentd in the system's privacy settings, or in the browser's settings for this page.", retry: true },
  'no-microphone': { title: 'No microphone found', body: 'Connect one, then try again.', retry: true },
  busy: { title: 'The microphone is in use', body: 'Another app may be holding it. Close that app, then try again.', retry: true },
  silent: { title: "OpenAgentd can't hear you", body: "No sound comes from the microphone. Check the sound input in the system's settings, then try again. What was heard so far is in the message.", retry: true },
  engine: { title: 'Speech recognition stopped', body: 'What was heard so far is in the message.', retry: true },
}

/** English, Vietnamese, and the language of this device when it is another one that can be spoken. */
function offered(): VoiceLanguage[] {
  const own = navigator.languages.flatMap((tag) => {
    const base = tag.split('-')[0]
    return LANGUAGES.filter(({ code }) => code === tag || code === base || code.startsWith(`${base}-`)).slice(0, 1)
  })
  return [...new Set([...own.slice(0, 1), ...LANGUAGES.slice(0, 2)])]
}

export function VoiceCard({ failure, onStart, onClose }: { failure: VoiceFailure | null; onStart: () => void; onClose: () => void }) {
  const ready = readyLanguages(useVoiceStore())
  useEffect(() => { void useVoiceStore.getState().load() }, [])

  if (failure) {
    const { title, body, retry } = FAILURES[failure]
    return (
      <div role="alert" className="flex flex-col gap-1">
        <h2 className={TEXT.title}>{title}</h2>
        <p className={TEXT.body}>{body}</p>
        {retry && <Button type="button" size="sm" variant="secondary" className="mt-2 self-start" onClick={onStart}>Retry</Button>}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className={TEXT.title}>Talk to OpenAgentd</h2>
        <p className={TEXT.body}>Speech becomes text on this device. Audio never leaves it. Pick a language to download once.</p>
      </div>
      <div className="divide-y divide-(--color-border-subtle)">
        {offered().map((language) => <VoiceLanguageRow key={language.code} language={language} className="py-2.5" />)}
      </div>
      <div className="flex items-center justify-between gap-2">
        <Button type="button" size="sm" variant="quiet" onClick={() => { onClose(); useSettingsStore.getState().openSettings('voice') }}>More languages</Button>
        {ready.length > 0 && <Button type="button" size="sm" onClick={onStart}>Start talking</Button>}
      </div>
    </div>
  )
}
