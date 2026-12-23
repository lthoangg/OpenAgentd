/**
 * New lines that follow the text: a list continues on ⇧↵.
 *
 * - ⇧↵ on a list item starts the next one (a phone's Return does, since it
 *   never sends); on an empty item the marker goes and the list ends.
 *   Android keyboards send Return with no Enter keydown (keyCode 229), only
 *   as a line-break input, so a phone also listens for that natively.
 *
 * Enter keeps one meaning everywhere, code blocks included: it sends, ⇧↵ adds
 * a line and ⌘↵ stops the turn and sends (``deliveryForKey``).
 */
import { useCallback, useEffect, type Dispatch, type KeyboardEvent, type RefObject, type SetStateAction } from 'react'
import { flushSync } from 'react-dom'
import { continueList } from './helpers'

export function useNewLines({ textareaRef, setValue, placeCaret, isMobile }: {
  textareaRef: RefObject<HTMLTextAreaElement | null>
  setValue: Dispatch<SetStateAction<string>>
  placeCaret: (at: number) => void
  isMobile: boolean
}) {
  /** Continues the list at the caret; false when its line is no list item. */
  const applyListContinuation = useCallback((el: HTMLTextAreaElement): boolean => {
    const next = continueList(el.value, el.selectionStart ?? el.value.length)
    if (!next) return false
    // Now, not a frame later: the next key may already be on its way.
    flushSync(() => setValue(next.value))
    placeCaret(next.caret)
    return true
  }, [placeCaret, setValue])

  /**
   * Enter, before the composer sends: ``'handled'`` when it continued a
   * list, ``null`` to go on as usual.
   */
  const handleEnter = useCallback((event: KeyboardEvent<HTMLTextAreaElement>): 'handled' | null => {
    if (event.key !== 'Enter') return null
    const el = event.currentTarget
    const caret = el.selectionStart ?? el.value.length
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey
    if (!plain || caret !== el.selectionEnd || (isMobile ? event.shiftKey : !event.shiftKey)) return null
    if (!applyListContinuation(el)) return null
    event.preventDefault()
    return 'handled'
  }, [isMobile, applyListContinuation])

  // A phone's Return that arrives only as a line-break input (see above).
  // An open suggestion menu takes that Return to pick its row
  // (suggestionEngine.ts), so the list waits while the menu is open.
  useEffect(() => {
    const el = textareaRef.current
    if (!el || !isMobile) return
    const onBeforeInput = (e: InputEvent) => {
      if (e.defaultPrevented || !/^insert(LineBreak|Paragraph)$/.test(e.inputType) || el.ariaExpanded === 'true' || el.selectionStart !== el.selectionEnd) return
      if (applyListContinuation(el)) e.preventDefault()
    }
    el.addEventListener('beforeinput', onBeforeInput)
    return () => el.removeEventListener('beforeinput', onBeforeInput)
  }, [textareaRef, isMobile, applyListContinuation])

  return { handleEnter }
}
