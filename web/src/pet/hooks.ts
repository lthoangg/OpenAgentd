import { useEffect, useState } from 'react'
import { listen } from '@tauri-apps/api/event'

/**
 * Listen to a shell event; the cleanup also works if it runs before `listen`
 * resolves. `onListening` runs once the listener is in place.
 */
export function useShellEvent<T>(event: string, onPayload: (payload: T) => void, onListening?: () => void) {
  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    void (async () => {
      const stop = await listen<T>(event, (e) => onPayload(e.payload))
      if (cancelled) stop()
      else {
        unlisten = stop
        onListening?.()
      }
    })()
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [event, onPayload, onListening])
}

export function useReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)'
  const [reduced, setReduced] = useState(() => window.matchMedia?.(query).matches ?? false)
  useEffect(() => {
    const media = window.matchMedia?.(query)
    if (!media) return
    const onChange = () => setReduced(media.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])
  return reduced
}
