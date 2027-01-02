/**
 * The microphone beside Send. A click (or ⌘;) starts and stops; a press held
 * past ``HOLD_MS`` talks until the release. Until the model is loaded a ring
 * turns around it and a click cancels; then the listening control takes its
 * place. The first use, and a microphone that
 * could not start, open a card at the button instead.
 */
import { useEffect, useRef } from 'react'
import { Mic } from 'lucide-react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { withShortcut } from '@/components/ui/tooltip'
import { useShortcutHint } from '@/lib/keyboard/hooks'
import { lazySurface } from '@/lib/lazy-surface'
import { isDictating, showsListening } from '@/lib/voice/dictation-state'
import type { ComposerDictation } from '@/components/InputComposer/useDictation'
import type { KeepKeyboardHandlers } from '@/components/InputComposer/keepKeyboard'

const ListeningControl = lazySurface(() => import('./ListeningControl'), 'ListeningControl')
const VoiceCard = lazySurface(() => import('./VoiceCard'), 'VoiceCard')

const HOLD_MS = 250

/** Shows late, so a model already in memory gives no flash of it. */
function LoadingRing() {
  return (
    <span aria-hidden="true" className="pointer-events-none absolute inset-0.5 transition-opacity delay-150 duration-(--motion-fast) starting:opacity-0">
      <span className="block size-full animate-spin rounded-full border-2 border-(--color-border) border-t-(--color-text-muted)" />
    </span>
  )
}

export function VoiceButton({ dictation, disabled, className, keepKeyboard, refocusAfterTap }: {
  dictation: ComposerDictation
  disabled?: boolean
  /** The deck's icon button look. */
  className: string
  keepKeyboard: KeepKeyboardHandlers
  refocusAfterTap: () => void
}) {
  const { state, start, stop } = dictation
  const shortcut = useShortcutHint()('dictate')
  const hold = useRef<{ timer: ReturnType<typeof setTimeout>; talking: boolean } | null>(null)
  const listening = showsListening(state)
  const loading = isDictating(state) && !listening
  const label = state.kind === 'starting' ? 'Cancel, dictation is loading' : loading ? 'Finishing the last words' : 'Talk'

  // The release is watched on the window: the listening control replaces the
  // pressed button while the finger is still down.
  const press = () => {
    const mine = { talking: false, timer: setTimeout(() => { mine.talking = true; start() }, HOLD_MS) }
    hold.current = mine
    const release = () => {
      clearTimeout(mine.timer)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
      if (mine.talking) stop()
      // The click of this release is not another press; the next one is.
      setTimeout(() => { if (hold.current === mine) hold.current = null }, 0)
    }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
  }
  useEffect(() => () => { if (hold.current && !hold.current.talking) clearTimeout(hold.current.timer) }, [])

  return (
    <>
      <span role="status" className="sr-only">
        {state.kind === 'listening' ? 'Listening' : state.kind === 'finishing' ? 'Finishing the last words' : loading ? 'Loading dictation' : ''}
      </span>
      {listening ? (
        <ListeningControl dictation={dictation} keepKeyboard={keepKeyboard} refocusAfterTap={refocusAfterTap} stopHint={shortcut} />
      ) : (
        <Popover
          open={dictation.choosing || state.kind === 'failed'}
          onOpenChange={(open) => {
            if (open) return
            dictation.closeChoosing()
            if (state.kind === 'failed') dictation.dismissFailure()
          }}
        >
          <PopoverTrigger
            aria-label={label}
            aria-busy={loading || undefined}
            aria-keyshortcuts={shortcut.aria}
            title={loading ? label : withShortcut('Talk', shortcut.label)}
            disabled={disabled}
            onPointerDown={(event) => {
              keepKeyboard.onPointerDown?.(event)
              if (event.button === 0 && !loading) press()
            }}
            onMouseDown={keepKeyboard.onMouseDown}
            // A held press on touch asks for the system's menu.
            onContextMenu={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation()
              const held = hold.current?.talking
              hold.current = null
              if (held) return
              if (state.kind === 'starting') dictation.cancel()
              else if (!loading) start()
              refocusAfterTap()
            }}
            className={`${className} relative select-none [-webkit-touch-callout:none]`}
          >
            <Mic size={16} aria-hidden="true" />
            {loading && <LoadingRing />}
          </PopoverTrigger>
          <PopoverContent sheet="Voice input" side="top" align="end" sideOffset={8} className="w-80 p-4">
            <VoiceCard failure={state.kind === 'failed' ? state.reason : null} onStart={start} onClose={dictation.closeChoosing} />
          </PopoverContent>
        </Popover>
      )}
    </>
  )
}
