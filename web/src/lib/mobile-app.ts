import { getPlatform, type PlatformInfo } from '@/hooks/use-platform'

/**
 * The iOS and Android apps: the Tauri shell on a phone or tablet. Not a
 * phone-sized window, and not a browser on a phone.
 */
export function isMobileApp(info: Pick<PlatformInfo, 'isTauri' | 'os'> = getPlatform()): boolean {
  return info.isTauri && (info.os === 'ios' || info.os === 'android')
}

/**
 * The viewport the iOS and Android apps run with: no pinch zoom. They follow
 * the system text size instead (`lib/dynamic-type.ts`, and the Android
 * shell's `textZoom`), and the shell's fixed, keyboard-bound layout has no
 * page to pan. `index.html` carries the same without the two zoom keys, so
 * a phone browser can zoom (WCAG 1.4.4); the app locks it at startup,
 * before the first render. It also marks `<html data-mobile-app>`, which
 * index.css keys on (no `pinch-zoom` in touch-action, no 16px fields) so
 * that the first frame already has them.
 */
const APP_VIEWPORT = 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover'

export function lockViewportZoomInApp(): void {
  if (!isMobileApp()) return
  document.documentElement.setAttribute('data-mobile-app', '')
  document.querySelector('meta[name="viewport"]')?.setAttribute('content', APP_VIEWPORT)
}
