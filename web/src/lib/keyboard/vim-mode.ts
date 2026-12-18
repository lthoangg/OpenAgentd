/**
 * Vim mode's reading surface: where bare j/k scroll and r reloads.
 *
 * The mode is off by default and turned on in Settings → Keyboard shortcuts
 * on this device (``useDisplayPrefsStore.vimMode``). Its keys are internal
 * chords like F6 (``vim-keys``); the bindings that own them load only while
 * the mode is on (``vim-bindings``). A press in a field, a
 * ``data-scroll-capture`` viewer, the terminal or under an open dialog keeps
 * typing behaviour: the keyboard dispatcher's editable guard and layer rules
 * already refuse it, and the type-to-focus handler asks ``isVimModeKey``
 * before it starts a draft.
 *
 * The target is the focused scroller, else the preview of the tab in front,
 * else the transcript. A transcript scroll writes ``scrollTop``, so its own
 * follow hook sees it and stops following — showing Jump to latest — when it
 * goes up. The preview page runs on its own origin, so the app asks it to
 * scroll by message (``components/Preview/preview-protocol``) through the
 * target the active Preview tab registers (``vim-preview``).
 */
import { vimPreviewTarget, type VimPreviewTarget } from './vim-preview'

/** One text line of ``el`` in CSS pixels, from its computed style. */
export function lineHeightPx(el: HTMLElement): number {
  const style = getComputedStyle(el)
  const line = Number.parseFloat(style.lineHeight)
  if (Number.isFinite(line) && line > 0) return line
  const size = Number.parseFloat(style.fontSize)
  return Number.isFinite(size) && size > 0 ? size * 1.5 : 16
}

/** Scroll ``el`` by ``lines`` text lines (negative up), clamped at both ends. */
export function scrollByLines(el: HTMLElement, lines: number): void {
  const max = Math.max(0, el.scrollHeight - el.clientHeight)
  el.scrollTop = Math.max(0, Math.min(el.scrollTop + lineHeightPx(el) * lines, max))
}

/** The reading surface a press acts on: what has focus, the preview, the transcript. */
export type VimScrollTarget =
  | { kind: 'element'; element: HTMLElement }
  | { kind: 'preview'; preview: VimPreviewTarget }

function regionOf(el: Element | null): string | null {
  return el?.closest('[data-focus-region]')?.getAttribute('data-focus-region') ?? null
}

export function resolveVimScrollTarget(root: Document = document): VimScrollTarget | null {
  const active = root.activeElement
  const region = regionOf(active instanceof Element ? active : null)
  const preview = vimPreviewTarget()
  // The focused scroller wins: the sidebar and the transcript each own one.
  if (region === 'sidebar') {
    const el = root.querySelector<HTMLElement>('[data-sidebar-scroller]')
    if (el) return { kind: 'element', element: el }
  }
  if (region === 'transcript') {
    const el = root.querySelector<HTMLElement>('[data-focus-region="transcript"]')
    if (el) return { kind: 'element', element: el }
  }
  if (preview && (region === 'dock' || preview.frame() === active)) return { kind: 'preview', preview }
  // Anywhere else: the preview of the tab in front, else the transcript.
  if (preview) return { kind: 'preview', preview }
  const transcript = root.querySelector<HTMLElement>('[data-focus-region="transcript"]')
  return transcript ? { kind: 'element', element: transcript } : null
}

/** Scroll the reading surface in front; false when there is nothing to scroll. */
export function scrollReadingSurface(lines: number): boolean {
  const target = resolveVimScrollTarget()
  if (!target) return false
  if (target.kind === 'element') scrollByLines(target.element, lines)
  else target.preview.scrollByLines(lines)
  return true
}

/** Reload the preview page of the tab in front; false when no preview is shown. */
export function reloadPreviewSurface(): boolean {
  const preview = vimPreviewTarget()
  if (!preview) return false
  preview.reload()
  return true
}
