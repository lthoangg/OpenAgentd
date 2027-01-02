/**
 * Dictation in the message box: speech goes into the draft at the caret as
 * it is heard (``lib/voice/splice``), and what the user types meanwhile
 * stays theirs. The microphone, the engine and the models load on first use
 * (``lib/voice/dictation``, ``stores/useVoiceStore``).
 *
 * The draft belongs to InputComposer. While dictating, this hook holds the
 * copy it last wrote: a value that differs from it is an edit by someone
 * else, and moves or splits the spoken range.
 */
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type Dispatch, type KeyboardEvent, type RefObject, type SetStateAction } from 'react'
import { flushSync } from 'react-dom'

import { useIsPhone } from '@/hooks/use-is-phone'
import { focusQuietly } from '@/lib/focus/quiet'
import { mediumHapticFeedback } from '@/lib/haptics'
import { useAppShortcut, useShortcut } from '@/lib/keyboard/hooks'
import type { Dictation } from '@/lib/voice/dictation'
import { DICTATION_OFF, isDictating, stepDictation, type DictationState } from '@/lib/voice/dictation-state'
import { beginDictation, caretAfter, editDraft, writeHeard, type Dictated, type LiveWord } from '@/lib/voice/splice'
import type { VoiceLanguage } from '@/utils/voice/models'
import type { SendDelivery } from './deliveries'

const NO_WORDS: readonly LiveWord[] = []
/** No segment comes after this one: the rest of what is heard is dropped. */
const NO_MORE = Number.MAX_SAFE_INTEGER

/** What a dictation in progress wrote. */
interface Speech {
  session: Dictation
  language: VoiceLanguage
  dictated: Dictated
  /** The draft as last written here. */
  draft: string
  /** The draft before the first word: Escape and undo go back to it, unless it was edited since. */
  before: string
  edited: boolean
}

export interface ComposerDictation {
  state: DictationState
  /** The open segment's words, for the mirror to draw. */
  words: readonly LiveWord[]
  /** The first-use card is open: no language is on this device yet. */
  choosing: boolean
  closeChoosing: () => void
  dismissFailure: () => void
  start: () => void
  /** Microphone off, words kept; with ``send`` the message goes out after the last one. */
  stop: (send?: SendDelivery) => void
  toggle: () => void
  switchLanguage: (language: VoiceLanguage) => void
  /** The draft became another one: stop without writing. */
  abandon: () => void
  /** ⌘Z right after a dictation takes all of it back. */
  undo: (event: KeyboardEvent) => boolean
  /** Microphone off, and the draft back as it was (unless it was edited since). */
  cancel: () => void
  /** Takes the microphone's loudness while a meter draws it (voice/VoiceMeter). */
  meterRef: RefObject<((level: number) => void) | null>
}

export function useDictation({ value, setValue, textareaRef, placeCaret, scheduleResize, disabled, send }: {
  value: string
  setValue: Dispatch<SetStateAction<string>>
  textareaRef: RefObject<HTMLTextAreaElement | null>
  placeCaret: (at: number) => void
  scheduleResize: () => void
  disabled: boolean
  send: (delivery: SendDelivery) => void
}): ComposerDictation {
  const [dictationRun, move] = useReducer(stepDictation, DICTATION_OFF)
  const [words, setWords] = useState(NO_WORDS)
  const [choosing, setChoosing] = useState(false)
  const speech = useRef<Speech | null>(null)
  const undoable = useRef<{ before: string; after: string } | null>(null)
  /** Counts presses: a start still loading when the next press comes is dropped. */
  const press = useRef(0)
  const meterRef = useRef<((level: number) => void) | null>(null)
  const isPhone = useIsPhone()
  const latest = useRef({ dictationRun, value, disabled, send, isPhone })
  latest.current = { dictationRun, value, disabled, send, isPhone }

  const write = useCallback((mine: Speech, next: { draft: string; dictated: Dictated }) => {
    const el = textareaRef.current
    const from = el?.selectionStart ?? 0
    const to = el?.selectionEnd ?? from
    const before = mine.dictated
    mine.dictated = next.dictated
    if (next.draft === mine.draft) {
      setWords(next.dictated.words)
      return
    }
    mine.draft = next.draft
    // In one go, so a key pressed next edits the text on screen.
    flushSync(() => {
      setValue(next.draft)
      setWords(next.dictated.words)
    })
    if (!el) return
    if (document.activeElement !== el) {
      // Setting the caret could raise a phone's keyboard; the newest words still stay in view.
      scheduleResize()
      if (next.dictated.end >= next.draft.length) requestAnimationFrame(() => { el.scrollTop = el.scrollHeight })
      return
    }
    // The words took the place of a selection: the caret goes after them.
    const replaced = from !== to && from === before.start && to === before.end
    const end = caretAfter(before, next.dictated, to)
    const start = replaced ? end : caretAfter(before, next.dictated, from)
    if (start === end) placeCaret(end)
    else {
      el.setSelectionRange(start, end)
      scheduleResize()
    }
  }, [placeCaret, scheduleResize, setValue, textareaRef])

  /** The speech is over, however it ended: nothing writes any more. */
  const release = useCallback(() => {
    speech.current = null
    setWords(NO_WORDS)
  }, [])

  const stop = useCallback((delivery?: SendDelivery) => {
    press.current++
    const mine = speech.current
    const { kind } = latest.current.dictationRun
    if (!mine) return
    if (kind === 'starting' && !mine.session.hasSound()) {
      // Nothing was said yet.
      mine.session.cancel()
      // In one go: ``send`` asks whether a dictation still runs.
      flushSync(() => {
        release()
        move({ type: 'cancel' })
      })
      if (delivery) latest.current.send(delivery)
      return
    }
    if (kind === 'starting' || kind === 'listening') mine.session.finish()
    if (kind === 'starting' || kind === 'listening' || kind === 'finishing') move({ type: 'finish', send: delivery ?? null })
  }, [release])

  const start = useCallback(async () => {
    if (latest.current.disabled || isDictating(latest.current.dictationRun)) return
    const mine = ++press.current
    undoable.current = null
    const [{ startDictation }, { readyLanguages, useVoiceStore }] = await Promise.all([import('@/lib/voice/dictation'), import('@/stores/useVoiceStore')])
    await useVoiceStore.getState().load()
    if (mine !== press.current) return
    const { language: chosen, microphone, recheck } = useVoiceStore.getState()
    const ready = readyLanguages(useVoiceStore.getState())
    const language = ready.find(({ code }) => code === chosen) ?? ready[0]
    if (!language) {
      setChoosing(true)
      return
    }
    setChoosing(false)
    const el = textareaRef.current
    const { value: draft } = latest.current
    // Without the focus no caret shows, and the browser may still answer 0: go on at the end.
    const caret = el && el === document.activeElement ? el : null
    const from = caret?.selectionStart ?? draft.length
    const to = caret?.selectionEnd ?? from
    const session = startDictation({
      language,
      microphone,
      events: {
        onLive: () => {
          mediumHapticFeedback()
          move({ type: 'live', at: Date.now() })
        },
        onHeard: (heard) => write(current, writeHeard(current.draft, current.dictated, heard)),
        onLevel: (level) => meterRef.current?.(level),
        onQuiet: () => stop(),
        onDone: () => {
          const state = latest.current.dictationRun
          const delivery = state.kind === 'finishing' ? state.send : null
          if (!current.edited && current.draft !== current.before) undoable.current = { before: current.before, after: current.draft }
          flushSync(() => {
            release()
            move({ type: 'done' })
          })
          if (delivery) latest.current.send(delivery as SendDelivery)
        },
        onNoModel: () => {
          // The system cleared the app's storage: offer the download again.
          release()
          move({ type: 'cancel' })
          void recheck()
          setChoosing(true)
        },
        onFail: (reason) => {
          release()
          move({ type: 'fail', reason })
        },
      },
    })
    const current: Speech = { session, language, dictated: beginDictation(session.segment(), from, to), draft, before: draft, edited: false }
    speech.current = current
    move({ type: 'start' })
    // Typing goes on where the words go in. Not on a phone: it would raise the keyboard.
    if (el && !latest.current.isPhone) focusQuietly(el)
  }, [release, stop, textareaRef, write])

  const abandon = useCallback(() => {
    press.current++
    undoable.current = null
    if (!speech.current) return
    speech.current.session.cancel()
    release()
    move({ type: 'cancel' })
  }, [release])

  const cancel = useCallback(() => {
    const mine = speech.current
    if (!mine) return
    const { draft, before, edited } = mine
    abandon()
    if (edited || draft === before) return
    setValue(before)
    scheduleResize()
  }, [abandon, scheduleResize, setValue])

  const toggle = useCallback(() => {
    if (latest.current.dictationRun.kind === 'starting') cancel()
    else if (isDictating(latest.current.dictationRun)) stop()
    else void start()
  }, [cancel, start, stop])

  const switchLanguage = useCallback((language: VoiceLanguage) => {
    void import('@/stores/useVoiceStore').then(({ useVoiceStore }) => useVoiceStore.getState().setLanguage(language.code))
    if (!speech.current) return
    speech.current.language = language
    speech.current.session.next(language)
  }, [])

  // The draft changed under the speech: typing, a paste, a mention.
  useLayoutEffect(() => {
    const mine = speech.current
    if (!mine || value === mine.draft) return
    const { dictated, taken } = editDraft(mine.draft, value, mine.dictated)
    mine.draft = value
    mine.edited = true
    if (taken) {
      mine.session.next(mine.language)
      // While the last words settle there is no next segment to wait for.
      dictated.segment = latest.current.dictationRun.kind === 'finishing' ? NO_MORE : mine.session.segment()
    }
    mine.dictated = dictated
    setWords(dictated.words)
  }, [value])

  const undo = useCallback((event: KeyboardEvent): boolean => {
    const last = undoable.current
    if (!last || ['Meta', 'Control', 'Shift', 'Alt'].includes(event.key)) return false
    undoable.current = null
    const pressed = (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'z'
    if (!pressed || latest.current.value !== last.after) return false
    event.preventDefault()
    setValue(last.before)
    scheduleResize()
    return true
  }, [scheduleResize, setValue])

  const active = isDictating(dictationRun)

  // A phone app in the background may not record, and should not: the words so far stay.
  // Not while it starts: Android hides the page behind its own microphone question, and
  // may show it again only just after the answer.
  const listening = dictationRun.kind === 'listening'
  useEffect(() => {
    if (!listening || !isPhone) return undefined
    const onHidden = () => { if (document.hidden) stop() }
    const left = setTimeout(onHidden, 1000)
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      clearTimeout(left)
      document.removeEventListener('visibilitychange', onHidden)
    }
  }, [listening, isPhone, stop])

  useEffect(() => () => {
    press.current++
    speech.current?.session.cancel()
    speech.current = null
  }, [])

  useShortcut({ key: 'Escape' }, cancel, { enabled: active, ignoreRepeat: true })
  useAppShortcut('dictate', () => {
    // A question or a plan stands in the box's place.
    if (textareaRef.current?.closest('[inert]')) return false
    toggle()
    return undefined
  }, { enabled: !disabled, ignoreRepeat: true })

  return {
    state: dictationRun,
    words,
    choosing,
    closeChoosing: useCallback(() => setChoosing(false), []),
    dismissFailure: useCallback(() => move({ type: 'dismiss' }), []),
    start: useCallback(() => { void start() }, [start]),
    stop,
    toggle,
    switchLanguage,
    abandon,
    undo,
    cancel, meterRef,
  }
}
