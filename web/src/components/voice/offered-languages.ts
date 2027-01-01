import { LANGUAGES, type VoiceLanguage } from '@/utils/voice/models'

/** The languages to offer first: this device's own where it can be spoken, English and Vietnamese. */
export function offeredLanguages(): VoiceLanguage[] {
  const own = navigator.languages.flatMap((tag) => {
    const base = tag.split('-')[0]
    return LANGUAGES.filter(({ code }) => code === tag || code === base || code.startsWith(`${base}-`)).slice(0, 1)
  })
  return [...new Set([...own.slice(0, 1), ...LANGUAGES.slice(0, 2)])]
}
