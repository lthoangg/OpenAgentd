/**
 * The Android shell's half of Back (``back-button.ts`` explains the order).
 * It tells the activity what Back does next (``app_set_back_state``) and
 * moves the top page with Android's predictive back gesture, which the
 * shell sends as ``openagentd:back`` events while the page owns Back.
 * Loaded only in the Android shell. It takes the Back registry as an
 * argument: importing it would split it out of the startup chunk.
 */
import type { BackGesture, BackShell } from '@/lib/back/back-button'

/** How far the page moves at the end of the gesture's travel. */
const GESTURE_TRAVEL = 0.4
/** ms after a committed gesture to check whether its page stayed. */
const SETTLE_CHECK_MS = 100

type BackPhase = 'start' | 'progress' | 'cancel' | 'commit'

/** The surface the gesture in progress moves, if any. */
let moving: BackGesture | undefined

/** One ``openagentd:back`` event from the shell. */
function handleBackGesture(back: BackShell, phase: BackPhase, progress: number): void {
  if (phase === 'start') {
    moving = back.topGesture()
  } else if (phase === 'progress') {
    moving?.set(1 - progress * GESTURE_TRAVEL)
  } else if (phase === 'cancel') {
    moving?.settle(1, 0)
    moving = undefined
  } else {
    const gesture = moving
    const before = back.topHandler()
    moving = undefined
    back.press(false)
    // A close that asked first (unsaved text) kept the page: put it back once
    // React has had the chance to unregister a page that did close.
    if (gesture && before) setTimeout(() => { if (back.isRegistered(before)) gesture.settle(1, 0) }, SETTLE_CHECK_MS)
  }
}

/** Start telling the shell the Back state and following its gesture. */
export function connectAndroidBack(back: BackShell): () => void {
  let sent = ''
  let queued = false
  const sync = () => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      const state = back.state()
      const key = `${state.inApp}:${state.atRoot}`
      if (key === sent) return
      sent = key
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('app_set_back_state', state))
        .catch(() => {})
    })
  }
  const onBack = (event: Event) => {
    const { phase, progress } = (event as CustomEvent<{ phase: BackPhase; progress: number }>).detail
    handleBackGesture(back, phase, progress)
  }
  window.addEventListener('openagentd:back', onBack)
  const stopWatching = back.watch(sync)
  sync()
  return () => {
    moving = undefined
    window.removeEventListener('openagentd:back', onBack)
    stopWatching()
  }
}
