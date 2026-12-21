import { useEffect, useRef } from 'react'

import { getPlatform } from '@/hooks/use-platform'
import { onLayersChange, topLayer } from '@/lib/keyboard/layers'

/**
 * Android Back (button or gesture), handled the way native apps do:
 *
 * 1. close the top layer (dialog, palette, menu): the same thing Escape
 *    closes, via the keyboard layer stack;
 * 2. else close the latest surface registered with ``registerBackHandler``
 *    (a pushed page, the canvas, a search), which may move with the gesture;
 * 3. else go back in history;
 * 4. else, on the first screen, send the app to the background.
 *
 * In the Android shell (``android-back.ts``) the page tells the activity which of these applies
 * (``app_set_back_state``). While 1 or 2 does, the shell sends the gesture
 * here (``openagentd:back`` events) and the top page follows it, as
 * Android's predictive back does. Otherwise the shell does 3 or 4 itself;
 * on the first screen it skips the history, so Back leaves the app rather
 * than walking back through chats.
 */

/** Moves a page with the back gesture: progress 1 on screen, 0 gone. */
export interface BackGesture {
  set: (progress: number) => void
  settle: (goal: number, velocity: number) => void
}

interface BackHandler {
  close: () => void
  /** The first screen: Back here leaves the app. */
  root?: boolean
  gesture?: BackGesture
}

let handlers: BackHandler[] = []
const watchers = new Set<() => void>()

function changed(): void {
  for (const watch of watchers) watch()
}

/** Close ``close`` on Back while it is registered; the latest one wins. */
export function registerBackHandler(close: () => void, options: Omit<BackHandler, 'close'> = {}): () => void {
  const handler = { close, ...options }
  handlers = [...handlers, handler]
  changed()
  return () => {
    handlers = handlers.filter((item) => item !== handler)
    changed()
  }
}

/**
 * Register ``close`` for Back while ``active`` is true. ``root`` marks the
 * first screen; ``gesture`` moves the surface with Android's back gesture.
 */
export function useBackHandler(active: boolean, close: () => void, options: { root?: boolean; gesture?: BackGesture } = {}): void {
  const closeRef = useRef(close)
  closeRef.current = close
  const gestureRef = useRef(options.gesture)
  gestureRef.current = options.gesture
  const root = options.root ?? false
  const moves = options.gesture !== undefined
  useEffect(() => {
    if (!active) return
    const gesture: BackGesture | undefined = moves
      ? { set: (p) => gestureRef.current?.set(p), settle: (g, v) => gestureRef.current?.settle(g, v) }
      : undefined
    return registerBackHandler(() => closeRef.current(), { root, gesture })
  }, [active, root, moves])
}

export type BackAction = 'layer' | 'handler' | 'history' | 'background'

export function handleBackPress(canGoBack: boolean): BackAction {
  const layer = topLayer()
  if (layer) {
    layer.close()
    return 'layer'
  }
  const handler = handlers.at(-1)
  if (handler) {
    handler.close()
    return 'handler'
  }
  if (canGoBack) {
    window.history.back()
    return 'history'
  }
  moveAppToBackground()
  return 'background'
}

/** What Back does next: the page's own (1, 2), or Android's at the first screen. */
export function backState(): { inApp: boolean; atRoot: boolean } {
  const top = handlers.at(-1)
  const layer = topLayer() !== null
  return { inApp: layer || (top !== undefined && !top.root), atRoot: !layer && top?.root === true }
}

/** What ``android-back.ts`` needs of the registry. */
export interface BackShell {
  state: typeof backState
  press: typeof handleBackPress
  /** The gesture of the surface Back closes next, unless a layer is on top. */
  topGesture: () => BackGesture | undefined
  topHandler: () => object | undefined
  isRegistered: (handler: object) => boolean
  /** Call ``watch`` after a handler or a layer comes or goes. */
  watch: (watch: () => void) => () => void
}

const shell: BackShell = {
  state: backState,
  press: handleBackPress,
  topGesture: () => (topLayer() ? undefined : handlers.at(-1)?.gesture),
  topHandler: () => handlers.at(-1),
  isRegistered: (handler) => handlers.includes(handler as BackHandler),
  watch: (watch) => {
    watchers.add(watch)
    const stopLayers = onLayersChange(watch)
    return () => {
      watchers.delete(watch)
      stopLayers()
    }
  },
}

/**
 * Send the Android app to the background, as Back does on a first screen.
 * The phone's Computers screen is one whatever the history holds.
 */
export function moveAppToBackground(): void {
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('app_move_to_background'))
    .catch(() => {})
}

/**
 * Take over Back in the Android shell (``android-back.ts``, loaded only
 * there). Returns a stop function.
 */
export function installAndroidBackButton(): () => void {
  const { isTauri, os } = getPlatform()
  if (!isTauri || os !== 'android') return () => {}
  let stopped = false
  let stop: (() => void) | undefined
  void import('@/lib/back/android-back')
    .then(({ connectAndroidBack }) => {
      if (!stopped) stop = connectAndroidBack(shell)
    })
    .catch(() => {})
  return () => {
    stopped = true
    stop?.()
  }
}

export function _resetBackHandlersForTests(): void {
  handlers = []
}
