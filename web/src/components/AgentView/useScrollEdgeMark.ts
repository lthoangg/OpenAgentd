import { useEffect, type RefObject } from 'react'

/**
 * Marks the chat shell while the transcript is scrolled off its top. An
 * attribute, not state: a scroll never re-renders the chat.
 */
export function useScrollEdgeMark(scrollRef: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const el = scrollRef.current
    const shell = active ? el?.closest('[data-chat-shell]') : null
    if (!el || !shell) return
    let scrolled: boolean | null = null
    const sync = () => {
      const next = el.scrollTop > 1
      if (next === scrolled) return
      scrolled = next
      shell.toggleAttribute('data-transcript-scrolled', next)
    }
    sync()
    el.addEventListener('scroll', sync, { passive: true })
    return () => {
      el.removeEventListener('scroll', sync)
      shell.removeAttribute('data-transcript-scrolled')
    }
  }, [active, scrollRef])
}
