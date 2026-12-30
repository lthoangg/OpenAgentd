/**
 * The microphone while it is on: a square to stop, the level, the time and
 * the language, which switches with a click when another one is on this
 * device. Slimmer than the deck's other controls, with their touch area.
 */
import type { CSSProperties } from 'react'
import { Square } from 'lucide-react'

import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { withShortcut } from '@/components/ui/tooltip'
import { useNowMs } from '@/hooks/use-now-ms'
import type { ShortcutHint } from '@/lib/keyboard/hooks'
import { cn } from '@/lib/utils'
import { readyLanguages, useVoiceStore } from '@/stores/useVoiceStore'
import { voiceLanguage } from '@/utils/voice/models'
import type { ComposerDictation } from '@/components/InputComposer/useDictation'
import type { KeepKeyboardHandlers } from '@/components/InputComposer/keepKeyboard'

/** How far each bar follows the level: a voice's shape, tallest in the middle. */
const BARS = [0.55, 0.85, 1, 0.75, 0.5]

const PART = 'relative touch-hit flex h-full items-center rounded-md transition-colors duration-(--motion-instant) hover:bg-(--color-fill-key-hover)'
const TAG = 'px-2 text-meta font-semibold text-(--color-text-muted)'

function spokenTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

export function ListeningControl({ dictation, keepKeyboard, refocusAfterTap, stopHint }: {
  dictation: ComposerDictation
  keepKeyboard: KeepKeyboardHandlers
  refocusAfterTap: () => void
  stopHint: ShortcutHint
}) {
  const { state, levelRef, stop, switchLanguage } = dictation
  const since = state.kind === 'listening' || state.kind === 'finishing' ? state.since : null
  const now = useNowMs(state.kind === 'listening', 500)
  const voice = useVoiceStore()
  const ready = readyLanguages(voice)
  const spoken = voiceLanguage(voice.language)
  const others = ready.filter((language) => language.code !== spoken?.code)
  const finishing = state.kind === 'finishing'
  const [other] = others

  return (
    <span role="group" aria-label="Voice input" data-voice-control="" className="flex h-6 shrink-0 items-center rounded-md bg-(--bg-key) pointer-coarse:h-7">
      <button
        type="button"
        {...keepKeyboard}
        aria-label={finishing ? 'Finishing the last words' : 'Stop and keep the text'}
        aria-keyshortcuts={stopHint.aria}
        aria-disabled={finishing || undefined}
        aria-busy={finishing || undefined}
        title={finishing ? undefined : withShortcut('Stop', stopHint.label)}
        onClick={(event) => {
          event.stopPropagation()
          stop()
          refocusAfterTap()
        }}
        className={cn(PART, 'gap-1.5 px-2', finishing ? 'cursor-progress text-(--color-text-muted)' : 'text-(--color-text)')}
      >
        <Square size={12} fill="currentColor" aria-hidden="true" />
        <span ref={(element) => { levelRef.current = element }} aria-hidden="true" className="oa-voice-level flex h-3 items-center gap-0.5">
          {BARS.map((reach, index) => <i key={index} style={{ '--reach': finishing ? 0 : reach } as CSSProperties} />)}
        </span>
        <span aria-hidden="true" className="text-meta tabular-nums">{spokenTime(since === null ? 0 : now - since)}</span>
      </button>
      {spoken && (
        <span className="flex h-full items-center border-l border-(--color-border)">
          {others.length === 0 || finishing ? (
            <span aria-label={`Language: ${spoken.name}`} role="img" className={TAG}>{spoken.tag}</span>
          ) : others.length === 1 && other ? (
            <button
              type="button"
              {...keepKeyboard}
              aria-label={`Language: ${spoken.name}. Switch to ${other.name}`}
              title={`Switch to ${other.name}`}
              onClick={(event) => {
                event.stopPropagation()
                switchLanguage(other)
                refocusAfterTap()
              }}
              className={cn(PART, TAG, 'hover:text-(--color-text)')}
            >
              {spoken.tag}
            </button>
          ) : (
            <Dropdown
              bare
              trigger={spoken.tag}
              value={spoken.code}
              renderValue={() => spoken.tag}
              onValueChange={(next) => {
                const language = voiceLanguage(next)
                if (language && language !== spoken) switchLanguage(language)
              }}
              title="Spoken language"
              aria-label={`Language: ${spoken.name}. Change it`}
              align="end"
              className={cn(PART, TAG, 'hover:text-(--color-text)')}
              panelClassName="max-h-72 w-52 scroll-y"
            >
              {ready.map((language) => (
                <DropdownItem key={language.code} value={language.code}>{language.name}</DropdownItem>
              ))}
            </Dropdown>
          )}
        </span>
      )}
    </span>
  )
}
