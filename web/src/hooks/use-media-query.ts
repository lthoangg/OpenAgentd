/** Whether a media query matches, kept up to date; false where the page cannot ask. */
import { useCallback, useSyncExternalStore } from 'react'

function media(query: string): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query) : null
}

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const list = media(query)
    if (!list) return () => {}
    if (typeof list.addEventListener === 'function') {
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    }
    list.addListener?.(onChange)
    return () => list.removeListener?.(onChange)
  }, [query])
  return useSyncExternalStore(subscribe, () => media(query)?.matches ?? false, () => false)
}
