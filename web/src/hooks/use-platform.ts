import { useSyncExternalStore } from 'react'
import { getClientPlatform, type OS } from '@/utils/client-platform'

/**
 * Runtime platform detection.
 *
 * `isTauri` — bundle is running inside a Tauri WebView (detected via
 * `window.__TAURI_INTERNALS__`, set before any app code runs).
 *
 * `os` — host OS family; reads `navigator.platform` with a fallback
 * to `navigator.userAgentData.platform` for browsers that have frozen
 * the legacy property.
 *
 * `isMacOverlay` — macOS + Tauri: the OS overlays the traffic-light
 * buttons over our WebView content when windowed, so chrome must
 * reserve a left inset (70px) and provide a manual drag region.
 * In macOS fullscreen, the OS hides the traffic lights, so
 * `isMacOverlay` resolves to false and the 70px space is reclaimed.
 */

export type { OS } from '@/utils/client-platform'

export interface PlatformInfo {
  isTauri: boolean
  os: OS
  isMacOverlay: boolean
  isFullscreen: boolean
}

let isFullscreenState = typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false
const listeners = new Set<() => void>()

function notify() {
  listeners.forEach((l) => l())
}

function subscribe(callback: () => void) {
  listeners.add(callback)
  return () => {
    listeners.delete(callback)
  }
}

function getFullscreenSnapshot(): boolean {
  return isFullscreenState
}

export function _setFullscreenState(val: boolean): void {
  if (isFullscreenState !== val) {
    isFullscreenState = val
    notify()
  }
}

if (typeof window !== 'undefined') {
  document.addEventListener('fullscreenchange', () => {
    _setFullscreenState(Boolean(document.fullscreenElement))
  })

  if ('__TAURI_INTERNALS__' in window) {
    // no-restricted-imports exception (.oxlintrc.json): this module is the
    // platform-detection adapter every platform gate reads.
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => {
        const win = getCurrentWindow()
        void win.isFullscreen().then((fs) => _setFullscreenState(fs)).catch(() => {})
        void win.onResized(async () => {
          try {
            const fs = await win.isFullscreen()
            _setFullscreenState(fs)
          } catch {
            // Ignore errors in non-standard window contexts
          }
        }).catch(() => {})
      })
      .catch(() => {})
  }
}

// Recomputed per call so tests can patch navigator / window between
// cases without busting the module cache. Cost is negligible.
function compute(fsState = isFullscreenState): PlatformInfo {
  const { os, isTauri } = getClientPlatform()
  const isFullscreen = fsState
  return {
    isTauri,
    os,
    isFullscreen,
    isMacOverlay: os === 'macos' && isTauri && !isFullscreen,
  }
}

export function usePlatform(): PlatformInfo {
  const isFullscreen = useSyncExternalStore(subscribe, getFullscreenSnapshot, () => false)
  return compute(isFullscreen)
}

/** Non-hook accessor for code paths that can't call hooks. */
export function getPlatform(): PlatformInfo {
  return compute()
}

/**
 * Whether the page draws the window's caption buttons: the Windows app,
 * whose window has no system frame (desktop/src-tauri/src/caption.rs), unless
 * it is full screen, where Windows shows no title bar either.
 */
export function hasWindowCaption(info: Pick<PlatformInfo, 'os' | 'isTauri' | 'isFullscreen'>): boolean {
  return info.os === 'windows' && info.isTauri && !info.isFullscreen
}

/**
 * Whether the OS suspends this page's sockets while it is backgrounded.
 *
 * iOS and Android freeze background WebViews and drop their connections
 * without the page seeing an error, so a resume (visibility, pageshow,
 * online) must reconnect. Desktop and laptop browsers keep a localhost SSE
 * alive, and reconnecting there would tear down a healthy stream and trigger
 * the refetch that follows every open. This is an OS question, not a viewport
 * one: a narrow desktop window keeps its sockets, an iPad does not.
 */
export function backgroundSuspendsSockets(): boolean {
  const os = getPlatform().os
  return os === 'ios' || os === 'android'
}
