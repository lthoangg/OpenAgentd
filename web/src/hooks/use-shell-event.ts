import { useEffect } from 'react'
// no-restricted-imports exception (.oxlintrc.json): this hook is the shared
// adapter for native shell events.
import { listen } from '@tauri-apps/api/event'

/**
 * Listen to a native shell event while mounted. The cleanup also works if it
 * runs before `listen` resolves. `onPayload` must be stable (a `useCallback`
 * or a state setter), or the listener is re-registered every render.
 */
export function useShellEvent<T>(event: string, onPayload: (payload: T) => void) {
  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    void (async () => {
      const stop = await listen<T>(event, (e) => onPayload(e.payload))
      if (cancelled) stop()
      else unlisten = stop
    })()
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [event, onPayload])
}
