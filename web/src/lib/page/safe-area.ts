/**
 * The status bar height the page reserves above its header.
 *
 * The Android shell draws the WebView under the status bar, so a sheet's dim
 * covers the strip behind it with the page; the strip can no longer come
 * from native padding around a WebView that stops below the bar. Its System
 * WebView reports no safe-area insets (`env(safe-area-inset-top)` is 0
 * there), so the shell answers with the measured height (`safe_area_top`)
 * and this module keeps it in `--oa-safe-top`, which `index.css` reads
 * beside the env() the other shells and browsers fill.
 *
 * Only the Android shell calls it: iOS and browsers keep env(), which their
 * WebViews fill.
 */

/** The CSS variable the shell's status bar height lands in. */
export const SAFE_TOP_VAR = '--oa-safe-top'

/**
 * Keep `--oa-safe-top` at the shell's status bar height, now and whenever
 * the window changes (a turn, a split screen). Stops on the returned
 * function. Call only in the Android shell (``App`` gates it).
 */
export function startSafeAreaTracking(): () => void {
  let cancelled = false
  const apply = async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      const top = await invoke<number>('safe_area_top')
      if (!cancelled) document.documentElement.style.setProperty(SAFE_TOP_VAR, `${top}px`)
    } catch {
      // A shell without the command (an older one): the env() fallback stays.
    }
  }
  void apply()
  const rerun = () => {
    void apply()
  }
  window.addEventListener('resize', rerun)
  window.addEventListener('orientationchange', rerun)
  return () => {
    cancelled = true
    window.removeEventListener('resize', rerun)
    window.removeEventListener('orientationchange', rerun)
  }
}
