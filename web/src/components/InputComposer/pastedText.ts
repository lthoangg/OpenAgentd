/**
 * Long pastes as chips (lib/composer/pasted-text): a text paste of 40 or more lines
 * (or 4,000 characters) becomes a chip in the strip above the box instead
 * of filling it. ⌘Z / Ctrl+Z right after turns it back into the text at the
 * caret; "Put in the box" in the peek does the same later. A paste inside an
 * open code block stays text: the user is writing code there.
 */
import { useCallback, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { isLongPaste, normalizePaste, type PastedText } from '@/lib/composer/pasted-text'
import { isInsideOpenFence } from './helpers'

export function usePastedTexts({ textareaRef, setValue, resizeAfterLayout, placeCaret }: {
  textareaRef: RefObject<HTMLTextAreaElement | null>
  setValue: Dispatch<SetStateAction<string>>
  resizeAfterLayout: (after?: () => void) => void
  placeCaret: (at: number) => void
}) {
  const [pastedTexts, setPastedTexts] = useState<PastedText[]>([])
  // The chip the last paste made and where its text went, until anything else happens.
  const lastPaste = useRef<{ paste: PastedText; at: number } | null>(null)

  /** Put ``text`` in place of ``start``–``end`` (the selection by default), and the caret after it. */
  const insertAt = useCallback((text: string, start?: number, end?: number) => {
    const el = textareaRef.current
    const from = start ?? el?.selectionStart ?? el?.value.length ?? 0
    const to = end ?? (start === undefined ? el?.selectionEnd ?? from : from)
    setValue((prev) => prev.slice(0, from) + text + prev.slice(to))
    resizeAfterLayout(() => {
      el?.focus()
      placeCaret(from + text.length)
    })
  }, [placeCaret, resizeAfterLayout, setValue, textareaRef])

  /** A long text paste becomes a chip; returns whether it took the paste. */
  const pasteAsChip = useCallback((event: React.ClipboardEvent<HTMLTextAreaElement>): boolean => {
    const data = event.clipboardData
    if (!data?.items || Array.from(data.items).some((item) => item.kind === 'file')) return false
    const raw = data.getData('text/plain')
    const el = event.currentTarget
    if (!raw || !isLongPaste(raw) || isInsideOpenFence(el.value, el.selectionStart ?? el.value.length)) return false
    event.preventDefault()
    const paste = { text: normalizePaste(raw) }
    // Pasting over a selection still replaces it, as a paste would.
    const start = el.selectionStart ?? el.value.length
    const end = el.selectionEnd ?? start
    if (end !== start) insertAt('', start, end)
    setPastedTexts((prev) => [...prev, paste])
    lastPaste.current = { paste, at: start }
    return true
  }, [insertAt])

  /** Anything but the undo right after: the paste stays a chip. */
  const forgetLastPaste = useCallback(() => {
    lastPaste.current = null
  }, [])

  /** ⌘Z / Ctrl+Z right after a chip paste: the text goes into the box instead. */
  const undoPasteAsChip = useCallback((event: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const last = lastPaste.current
    if (!last) return false
    const undo = (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'z'
    const modifierOnly = ['Meta', 'Control', 'Shift', 'Alt'].includes(event.key)
    if (!undo) {
      if (!modifierOnly) lastPaste.current = null
      return false
    }
    event.preventDefault()
    lastPaste.current = null
    setPastedTexts((prev) => prev.filter((paste) => paste !== last.paste))
    insertAt(last.paste.text, last.at)
    return true
  }, [insertAt])

  const changePastedText = useCallback((index: number, text: string) => {
    setPastedTexts((prev) => prev.map((paste, i) => (i === index ? { text: normalizePaste(text) } : paste)))
  }, [])

  const removePastedText = useCallback((index: number) => {
    setPastedTexts((prev) => prev.filter((_, i) => i !== index))
  }, [])

  /** "Put in the box": the paste becomes plain text at the caret. */
  const putBackPastedText = useCallback((index: number) => {
    const paste = pastedTexts[index]
    if (!paste) return
    setPastedTexts((prev) => prev.filter((_, i) => i !== index))
    insertAt(paste.text)
  }, [insertAt, pastedTexts])

  return {
    pastedTexts,
    setPastedTexts,
    pasteAsChip,
    forgetLastPaste,
    undoPasteAsChip,
    changePastedText,
    removePastedText,
    putBackPastedText,
  }
}
