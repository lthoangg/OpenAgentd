/**
 * useDisplayPrefsStore — how the app reads on this device, persisted.
 *
 * ``transcriptStyle`` is the app's one Detail setting. ``detailed`` (Full)
 * shows every thinking trace, tool call and number in place. ``reader``
 * (Simple) folds each turn's work behind one summary row (see
 * ``components/ReaderTurn``) and shortens a few numbers around the chat;
 * ``useSimpleDetail`` is what those read.
 *
 * A new install starts in Simple. One that exists keeps what it shows: a
 * stored style is never changed, and an install that stored nothing (it
 * never touched a display setting) is told apart from a new one by its
 * sessions, once (``seedDetail``).
 *
 * ``textSize``: Compact / Default / Large. It is applied to <html> as
 * ``data-text-size``; index.css turns that into ``--oa-text-scale``, which
 * every rem type step multiplies (13px UI text at Default, 12px at Compact).
 * ``public/theme-init.js`` applies the saved size before paint. On iOS the
 * system text size (Dynamic Type) scales the root on top of it.
 *
 * ``previewOpen``: where a page the agent opens with its ``preview`` tool
 * goes. ``panel`` opens it in the canvas as the call finishes;
 * ``click`` leaves it to the tool row's Open button.
 *
 * ``diffLayout``: a diff tab's layout on desktop, ``unified`` or ``split``
 * (side by side, which falls back to unified in a narrow panel).
 *
 * ``keyHintViews``: how many new-session screens showed the line of keys
 * under the composer (``NewSession/KeyHintsLine``); it stops at
 * ``KEY_HINT_VIEWS``, and ``endKeyHints`` ends it early.
 *
 * ``vimMode``: bare keys run from one key table or never type (``lib/keyboard/vim-key-table``).
 * It is on a device with a fine pointer only; a phone never shows the switch,
 * so a touch install keeps it off.
 *
 * ``vimLeader``: the key that opens the next-keys strip and waits for the next
 * key, one printable character, Space by default (``lib/keyboard/vim-next-keys``).
 * Stored beside the switch on the same device.
 *
 * Only known keys are read: a terminal text size older builds stored is
 * dropped, and the terminal follows Text size.
 */
import { withViewTransition } from '@/lib/view-transition'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

export const DISPLAY_PREFS_STORAGE_KEY = 'oa.display.v1'

export type TranscriptStyle = 'detailed' | 'reader'
export type TextSize = 'compact' | 'default' | 'large'
export type PreviewOpen = 'panel' | 'click'
export type DiffLayout = 'unified' | 'split'

/** A new install's style. */
const NEW_INSTALL_TRANSCRIPT_STYLE: TranscriptStyle = 'reader'
/** What every install showed before Simple became the start: kept for those. */
const EXISTING_INSTALL_TRANSCRIPT_STYLE: TranscriptStyle = 'detailed'
const DEFAULT_TEXT_SIZE: TextSize = 'default'
const DEFAULT_PREVIEW_OPEN: PreviewOpen = 'panel'
const DEFAULT_DIFF_LAYOUT: DiffLayout = 'unified'
/** New-session screens that show the line of keys before it stops. */
export const KEY_HINT_VIEWS = 5

/** The Vim mode leader until this device records another key: Space. */
export const DEFAULT_VIM_LEADER = ' '

/** True for one printable character a leader key may be. */
export function isVimLeaderKey(value: unknown): value is string {
  return typeof value === 'string' && value.length === 1 && value >= ' ' && value !== '\u007f'
}

export const TRANSCRIPT_STYLES: readonly { value: TranscriptStyle; label: string }[] = [
  { value: 'reader', label: 'Simple' },
  { value: 'detailed', label: 'Full' },
]

export const TEXT_SIZES: readonly { value: TextSize; label: string }[] = [
  { value: 'compact', label: 'Compact' },
  { value: 'default', label: 'Default' },
  { value: 'large', label: 'Large' },
]

export const PREVIEW_OPENS: readonly { value: PreviewOpen; label: string }[] = [
  { value: 'panel', label: 'Automatically' },
  { value: 'click', label: 'When I choose' },
]

/** Put ``size`` on <html> as ``data-text-size`` (index.css maps it to a scale). */
export function applyTextSize(size: TextSize, root: HTMLElement | null = typeof document === 'undefined' ? null : document.documentElement): void {
  if (!root) return
  root.dataset.textSize = size
}

interface DisplayPrefsState {
  transcriptStyle: TranscriptStyle
  /** The style is settled: stored by an earlier launch, picked, or seeded. */
  detailSeeded: boolean
  /**
   * Settle the style of an install that stored none, from whether its server
   * already has sessions: one that does existed before and keeps Full.
   * Does nothing once settled.
   */
  seedDetail: (hasSessions: boolean) => void
  textSize: TextSize
  setTranscriptStyle: (style: TranscriptStyle) => void
  /** Detailed ⇄ reader; reads the current style at call time. */
  toggleTranscriptStyle: () => void
  setTextSize: (size: TextSize) => void
  previewOpen: PreviewOpen
  setPreviewOpen: (where: PreviewOpen) => void
  diffLayout: DiffLayout
  setDiffLayout: (layout: DiffLayout) => void
  vimMode: boolean
  setVimMode: (enabled: boolean) => void
  vimLeader: string
  setVimLeader: (key: string) => void
  keyHintViews: number
  /** A new-session screen showed the line of keys. */
  countKeyHintView: () => void
  /** The user found the keys on their own (the palette or the shortcuts sheet): stop showing the line. */
  endKeyHints: () => void
}

function isTranscriptStyle(value: unknown): value is TranscriptStyle {
  return TRANSCRIPT_STYLES.some((style) => style.value === value)
}

function isTextSize(value: unknown): value is TextSize {
  return TEXT_SIZES.some((size) => size.value === value)
}

function isPreviewOpen(value: unknown): value is PreviewOpen {
  return PREVIEW_OPENS.some((where) => where.value === value)
}

function isDiffLayout(value: unknown): value is DiffLayout {
  return value === 'unified' || value === 'split'
}

export const useDisplayPrefsStore = create<DisplayPrefsState>()(
  persist(
    (set, get) => ({
      transcriptStyle: NEW_INSTALL_TRANSCRIPT_STYLE,
      detailSeeded: false,
      seedDetail: (hasSessions) => {
        if (get().detailSeeded) return
        set({ transcriptStyle: hasSessions ? EXISTING_INSTALL_TRANSCRIPT_STYLE : NEW_INSTALL_TRANSCRIPT_STYLE, detailSeeded: true })
      },
      textSize: DEFAULT_TEXT_SIZE,
      setTranscriptStyle: (style) => set({ transcriptStyle: style, detailSeeded: true }),
      toggleTranscriptStyle: () => set({ transcriptStyle: get().transcriptStyle === 'reader' ? 'detailed' : 'reader', detailSeeded: true }),
      setTextSize: (size) => {
        // Every line reflows at once: crossfade it, as the theme does.
        if (get().textSize === size) applyTextSize(size)
        else withViewTransition(() => applyTextSize(size))
        set({ textSize: size })
      },
      previewOpen: DEFAULT_PREVIEW_OPEN,
      setPreviewOpen: (where) => set({ previewOpen: where }),
      diffLayout: DEFAULT_DIFF_LAYOUT,
      setDiffLayout: (layout) => set({ diffLayout: layout }),
      vimMode: false,
      setVimMode: (enabled) => set({ vimMode: enabled }),
      vimLeader: DEFAULT_VIM_LEADER,
      setVimLeader: (key) => {
        if (isVimLeaderKey(key)) set({ vimLeader: key })
      },
      keyHintViews: 0,
      countKeyHintView: () => set({ keyHintViews: Math.min(get().keyHintViews + 1, KEY_HINT_VIEWS) }),
      endKeyHints: () => set({ keyHintViews: KEY_HINT_VIEWS }),
    }),
    {
      name: DISPLAY_PREFS_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ transcriptStyle, detailSeeded, textSize, previewOpen, diffLayout, keyHintViews, vimMode, vimLeader }) => ({ transcriptStyle, detailSeeded, textSize, previewOpen, diffLayout, keyHintViews, vimMode, vimLeader }),
      // Stored without a schema: an unknown value from another build reads
      // as the default rather than as a transcript that renders nothing.
      // Only known keys are kept, which drops v3.18.0's `newSessionComposer`.
      merge: (persisted, current) => {
        const stored = persisted as { transcriptStyle?: unknown; detailSeeded?: unknown; textSize?: unknown; previewOpen?: unknown; diffLayout?: unknown; keyHintViews?: unknown; vimMode?: unknown; vimLeader?: unknown } | undefined
        const style = stored?.transcriptStyle
        const size = stored?.textSize
        // Nothing stored: a new install, or one that never changed a display
        // setting; ``seedDetail`` tells them apart. Anything stored comes from
        // an install that existed, whose style stays (an unreadable one as Full).
        const detail = stored === undefined
          ? { transcriptStyle: NEW_INSTALL_TRANSCRIPT_STYLE, detailSeeded: false }
          : stored.detailSeeded === false && isTranscriptStyle(style)
            ? { transcriptStyle: style, detailSeeded: false }
            : { transcriptStyle: isTranscriptStyle(style) ? style : EXISTING_INSTALL_TRANSCRIPT_STYLE, detailSeeded: true }
        return {
          ...current,
          ...detail,
          textSize: isTextSize(size) ? size : DEFAULT_TEXT_SIZE,
          previewOpen: isPreviewOpen(stored?.previewOpen) ? stored.previewOpen : DEFAULT_PREVIEW_OPEN,
          diffLayout: isDiffLayout(stored?.diffLayout) ? stored.diffLayout : DEFAULT_DIFF_LAYOUT,
          keyHintViews: typeof stored?.keyHintViews === 'number' && stored.keyHintViews >= 0 ? Math.min(Math.floor(stored.keyHintViews), KEY_HINT_VIEWS) : 0,
          // Off unless this device stored it on: an install that never had the
          // mode keeps typing exactly as before.
          vimMode: stored?.vimMode === true,
          vimLeader: isVimLeaderKey(stored?.vimLeader) ? stored.vimLeader : DEFAULT_VIM_LEADER,
        }
      },
    },
  ),
)

/** Simple detail is on: the numbers around the chat fold away (see the file header). */
export function useSimpleDetail(): boolean {
  return useDisplayPrefsStore((s) => s.transcriptStyle === 'reader')
}
