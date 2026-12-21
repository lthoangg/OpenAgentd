/**
 * Vim mode's next-keys strip: a quiet strip at the bottom of the window
 * that lists the keys that may follow while a prefix (g, w or the leader)
 * waits, read from the one key table so a key another part adds appears with
 * no second edit and a key the app does not have is never listed.
 *
 * The leader opens the top level (every single-key entry); an entry that
 * opens longer entries is a group key whose next level lists the keys after
 * it. The strip takes no pointer (``pointer-events-none``) and no focus (no
 * tabindex and no controls inside), has no timer, and is removed whenever
 * no prefix waits, including when the wait ends or the mode is disposed.
 * Styled with the app's card surface, hairline and keycap tokens
 * (DESIGN.md → Rulebook, DESIGN.md → Fewer borders).
 */
import { hideVimWriteHint } from './vim-hint'
import {
  VIM_KEY_TABLE,
  entryOpensLevel,
  vimKeyLabel,
  vimLeaderKey,
} from './vim-key-table'
import { pendingVimPrefix, pendingVimPrefixPath, subscribeVimPrefix } from './vim-prefix'

export interface VimNextKeyRow {
  /** The key to press next, as typed (the leader key included). */
  key: string
  label: string
  /** True when pressing it opens another level instead of running an entry. */
  group: boolean
}

const STRIP_ATTR = 'data-vim-next-keys'
const ROW_ATTR = 'data-vim-next-key'
const STRIP_CLASS =
  'pointer-events-none fixed bottom-4 left-1/2 z-50 flex max-h-[60vh] max-w-[calc(100vw-1.5rem)] -translate-x-1/2 select-none flex-wrap items-center justify-center gap-x-3 gap-y-1.5 overflow-hidden rounded-lg border border-(--color-border-subtle) bg-(--bg-card) px-3 py-2 text-meta text-(--color-text-muted) shadow-(--shadow-depth)'
const ROW_CLASS = 'inline-flex items-center gap-1.5 whitespace-nowrap'
const KEY_CLASS =
  'inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-xs bg-(--bg-key) px-1 font-mono text-meta leading-none text-(--color-text-2)'

const sameSequence = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((key, index) => key === b[index])

function topLevelRows(): VimNextKeyRow[] {
  const seen = new Set<string>()
  const rows: VimNextKeyRow[] = []
  for (const entry of VIM_KEY_TABLE) {
    const key = entry.keys[0]
    if (seen.has(key)) continue
    seen.add(key)
    const single = VIM_KEY_TABLE.find((other) => other.keys.length === 1 && other.keys[0] === key)
    if (single) rows.push({ key, label: single.label, group: entryOpensLevel(single) })
    // A longer entry whose opener has no single-key row still exists in the table.
    else rows.push({ key, label: 'More keys…', group: true })
  }
  return rows
}

function rowsAfterPrefix(prefix: readonly string[]): VimNextKeyRow[] {
  const seen = new Set<string>()
  const rows: VimNextKeyRow[] = []
  for (const entry of VIM_KEY_TABLE) {
    if (entry.keys.length <= prefix.length) continue
    if (!prefix.every((key, index) => entry.keys[index] === key)) continue
    const key = entry.keys[prefix.length]
    if (seen.has(key)) continue
    seen.add(key)
    const sequence = [...prefix, key]
    const complete = VIM_KEY_TABLE.find((other) => other.keys.length === sequence.length && sameSequence(other.keys, sequence))
    rows.push(complete ? { key, label: complete.label, group: false } : { key, label: 'More keys…', group: true })
  }
  return rows
}

/** The rows the strip shows for the current pending prefix, or null when idle. */
export function vimNextKeyRows(): VimNextKeyRow[] | null {
  const first = pendingVimPrefix()
  if (first === null) return null
  const path = pendingVimPrefixPath()
  const leader = vimLeaderKey()
  if (first === leader && path.length === 0) return topLevelRows()
  const prefix = first === leader ? path : [first, ...path]
  return rowsAfterPrefix(prefix)
}

export function vimNextKeysElement(): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.querySelector<HTMLElement>(`[${STRIP_ATTR}]`)
}

function renderRow(row: VimNextKeyRow): HTMLElement {
  const item = document.createElement('span')
  item.setAttribute(ROW_ATTR, row.key)
  item.className = ROW_CLASS
  const kbd = document.createElement('kbd')
  kbd.className = KEY_CLASS
  kbd.textContent = vimKeyLabel(row.key)
  const label = document.createElement('span')
  label.textContent = row.label
  item.append(kbd, label)
  return item
}

/** Draw the strip for the current prefix, or remove it when no key may follow. */
export function renderVimNextKeys(): void {
  if (typeof document === 'undefined') return
  const rows = vimNextKeyRows()
  const existing = vimNextKeysElement()
  if (rows === null || rows.length === 0) {
    existing?.remove()
    return
  }
  hideVimWriteHint()
  let strip = existing
  if (!strip) {
    strip = document.createElement('div')
    strip.setAttribute(STRIP_ATTR, '')
    strip.setAttribute('role', 'status')
    strip.setAttribute('aria-live', 'polite')
    strip.setAttribute('aria-label', 'Next keys')
    strip.className = STRIP_CLASS
    document.body.appendChild(strip)
  }
  strip.replaceChildren(...rows.map(renderRow))
}

export function hideVimNextKeys(): void {
  vimNextKeysElement()?.remove()
}

/** Follow the pending prefix while the mode is installed; returns the cleanup. */
export function installVimNextKeysStrip(): () => void {
  const unsubscribe = subscribeVimPrefix(() => renderVimNextKeys())
  renderVimNextKeys()
  return () => {
    unsubscribe()
    hideVimNextKeys()
  }
}
