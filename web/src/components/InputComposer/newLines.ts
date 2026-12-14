/**
 * New lines that follow the text: a list continues, and a code block that is
 * still open takes Enter as a new line.
 *
 * - ⇧↵ on a list item starts the next one (a phone's Return does, since it
 *   never sends); on an empty item the marker goes and the list ends.
 * - Inside an open code block, Enter adds a line; ⌘↵ / Ctrl+↵ sends (⌥↵
 *   queues during a turn). ``inFence`` drives the deck's hint saying so.
 */
import { useCallback, useState, type Dispatch, type KeyboardEvent, type RefObject, type SetStateAction } from 'react'
import { continueList, isInsideOpenFence } from './helpers'
import type { SendDelivery } from './deliveries'

export function useNewLines({ textareaRef, setValue, resizeAfterLayout, isMobile }: {
  textareaRef: RefObject<HTMLTextAreaElement | null>
  setValue: Dispatch<SetStateAction<string>>
  resizeAfterLayout: (after?: () => void) => void
  isMobile: boolean
}) {
  const [inFence, setInFence] = useState(false)

  /** Re-read whether the caret sits in an open code block (after a change or a caret move). */
  const syncFence = useCallback(() => {
    const el = textareaRef.current
    const caret = el?.selectionStart ?? 0
    setInFence(Boolean(el) && caret === el?.selectionEnd && isInsideOpenFence(el.value, caret))
  }, [textareaRef])

  /**
   * Enter, before the composer sends: ``'handled'`` when it continued a list
   * or adds a line in a code block, ``{ send }`` when a modified Enter sends
   * from inside a code block, ``null`` to send as usual.
   */
  const handleEnter = useCallback((event: KeyboardEvent<HTMLTextAreaElement>): 'handled' | { send: SendDelivery } | null => {
    if (event.key !== 'Enter') return null
    const el = event.currentTarget
    const caret = el.selectionStart ?? el.value.length
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey
    if (plain && caret === el.selectionEnd && (isMobile ? !event.shiftKey : event.shiftKey)) {
      const next = continueList(el.value, caret)
      if (!next) return null
      event.preventDefault()
      setValue(next.value)
      resizeAfterLayout(() => el.setSelectionRange(next.caret, next.caret))
      return 'handled'
    }
    if (isMobile || event.shiftKey || !isInsideOpenFence(el.value, caret)) return null
    // Plain Enter: the browser adds the line.
    if (plain) return 'handled'
    event.preventDefault()
    return { send: event.altKey ? 'after-turn' : 'steer' }
  }, [isMobile, resizeAfterLayout, setValue])

  return { inFence, syncFence, handleEnter }
}
