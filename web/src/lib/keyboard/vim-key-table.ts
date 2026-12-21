/**
 * Vim mode's one key table: the only list of the mode's keys.
 *
 * Each entry has the shape of Infinitary's keyboard catalog — a stable id,
 * the label a person reads, the group it belongs to, its keys, and the
 * handler that runs — so the dispatcher, the shortcuts sheet and the
 * next-keys strip all read this one list. No two entries share a key
 * sequence or a place: a prefix entry (``g``, ``w``, the leader) may be the
 * first key of a longer entry, never a second command's whole key.
 *
 * Keys are the characters printed on the keycap, exactly as typed (``G`` is
 * Shift+g; a single space is Space). A Latin letter also matches its physical
 * key on a layout without Latin letters, the way the app's chords do. The
 * leader entry reads the device's ``vimLeader`` setting, so recording another
 * leader changes which key opens the menu without a second table.
 *
 * The mode is off by default; the table, its handlers, the hint, the motion
 * mapping, the next-keys strip and the prefix machine load with the shortcuts
 * sheet or keyboard settings, or with the gate once a device turns the mode
 * on, so they stay out of startup code.
 */
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'

import type { KeyChord } from './chord'
import { showVimWriteHint, hideVimWriteHint } from './vim-hint'
import { vimCanvasTabActions } from './vim-canvas-tabs'
import { focusComposer, pressIntoArea, type VimMotionKey } from './vim-motion'
import { vimSessionActions } from './vim-sessions'
import {
  backVimPrefix,
  beginVimPrefix,
  completeVimPrefix,
  endVimPrefix,
  openVimPrefix,
  pendingVimPrefix,
  pendingVimPrefixPath,
  repeatVimPrefix,
} from './vim-prefix'
import { vimPreviewTarget } from './vim-preview'

export type VimKeyGroup = 'Moving' | 'Reading' | 'Writing'

export interface VimKeyEntry {
  id: string
  label: string
  group: VimKeyGroup
  /** The characters pressed in order, e.g. ``['g', 'g']``. */
  keys: readonly string[]
  /** A group key: pressing it in the leader opens its next level instead of running. */
  opensLevel?: true
  handler: (event: KeyboardEvent) => void
}

/** The leader key this device recorded; Space until changed in Settings. */
export function vimLeaderKey(): string {
  return useDisplayPrefsStore.getState().vimLeader
}

/**
 * The one printable key a recorder press names, or null for a modifier
 * chord, a modifier alone or a named key (Enter, Backspace, Escape, F5…).
 */
export function leaderKeyFromEvent(event: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey'>): string | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null
  if (event.key.length !== 1) return null
  return event.key >= ' ' && event.key !== '\u007f' ? event.key : null
}

/**
 * Controls that keep their own Space activation instead of the leader: a
 * focused control keeps the Space key that presses it, as in Zed, where Vim
 * keys are scoped to the editor rather than workspace controls. This stays
 * tied to the Space key itself, not to whichever key is the leader, so
 * Space still presses a focused control after the leader moves.
 */
const SPACE_ACTIVATED = [
  'button',
  'summary',
  'a[href]',
  '[role="button"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="option"]',
  '[role="link"]',
].join(', ')

/** True when Space on this press's target belongs to the control, not the leader. */
function spaceActivates(event: KeyboardEvent): boolean {
  return event.key === ' ' && event.target instanceof Element && event.target.closest(SPACE_ACTIVATED) !== null
}

function move(key: VimMotionKey): (event: KeyboardEvent) => void {
  return () => { pressIntoArea(key) }
}

function stepCanvasTab(delta: 1 | -1): (event: KeyboardEvent) => void {
  return () => { vimCanvasTabActions()?.stepTabs(delta) }
}

function openCanvasTab(slot: number): (event: KeyboardEvent) => void {
  return () => { vimCanvasTabActions()?.openTab(slot) }
}

function stepSession(delta: 1 | -1): (event: KeyboardEvent) => void {
  return () => { vimSessionActions()?.stepSessions(delta) }
}

function canvasTabEntry(slot: number, label: string): VimKeyEntry {
  return { id: `tab-${slot}`, label, group: 'Moving', keys: ['g', String(slot)], handler: openCanvasTab(slot) }
}

function reloadPreview(): void {
  vimPreviewTarget()?.reload()
}

function startPrefix(first: string): (event: KeyboardEvent) => void {
  return () => { beginVimPrefix(first) }
}

/** The leader reads the device setting at press time, so a newly recorded leader takes over at once. */
function startLeaderPrefix(): void {
  beginVimPrefix(vimLeaderKey())
}

export const VIM_KEY_TABLE: readonly VimKeyEntry[] = [
  { id: 'prefix-g', label: 'Go to…', group: 'Moving', keys: ['g'], opensLevel: true, handler: startPrefix('g') },
  { id: 'move-first', label: 'Go to the first item', group: 'Moving', keys: ['g', 'g'], handler: move('Home') },
  { id: 'move-last', label: 'Go to the last item', group: 'Moving', keys: ['G'], handler: move('End') },
  { id: 'tab-next', label: 'Go to the next canvas tab', group: 'Moving', keys: ['g', 't'], handler: stepCanvasTab(1) },
  { id: 'tab-prev', label: 'Go to the previous canvas tab', group: 'Moving', keys: ['g', 'T'], handler: stepCanvasTab(-1) },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((slot) => canvasTabEntry(slot, `Open canvas tab ${slot}`)),
  canvasTabEntry(9, 'Open the last canvas tab'),
  { id: 'move-left', label: 'Move left', group: 'Moving', keys: ['h'], handler: move('ArrowLeft') },
  { id: 'move-down', label: 'Move down', group: 'Moving', keys: ['j'], handler: move('ArrowDown') },
  { id: 'move-up', label: 'Move up', group: 'Moving', keys: ['k'], handler: move('ArrowUp') },
  { id: 'move-right', label: 'Move right', group: 'Moving', keys: ['l'], handler: move('ArrowRight') },
  { id: 'session-prev', label: 'Go to the previous session', group: 'Moving', keys: ['H'], handler: stepSession(-1) },
  { id: 'session-next', label: 'Go to the next session', group: 'Moving', keys: ['L'], handler: stepSession(1) },
  { id: 'prefix-w', label: 'Move to another area…', group: 'Moving', keys: ['w'], opensLevel: true, handler: startPrefix('w') },
  { id: 'leader', label: 'Leader key', group: 'Moving', get keys() { return [vimLeaderKey()] }, handler: startLeaderPrefix },
  { id: 'reload-preview', label: 'Reload the preview page', group: 'Reading', keys: ['r'], handler: reloadPreview },
  { id: 'write', label: 'Write a message', group: 'Writing', keys: ['i'], handler: focusComposer },
]

/**
 * A bare printable key: a printed character (Space included), with no Cmd,
 * Ctrl or Alt. Named keys (Enter, ArrowDown, Dead, F5, Unidentified, …) are
 * ASCII names; a longer value that is not one is a printed glyph (an emoji
 * or joined character) and is swallowed like any other printable key.
 */
export function isBarePrintableKey(event: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey'>): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey) return false
  const key = event.key
  return key.length === 1 || (key.length > 0 && !/^[A-Za-z][A-Za-z0-9_]*$/.test(key))
}

/** Modifier keys alone are not a second key: they neither end a wait nor run anything. */
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph'])

export function isModifierKey(key: string): boolean {
  return MODIFIER_KEYS.has(key)
}

/**
 * The Latin letter a press types: the layout's own letter, or the physical
 * key's on a layout without Latin letters (a Cyrillic ``п`` on KeyG is g).
 */
function letterOf(event: KeyboardEvent): string | undefined {
  if (/^[a-z]$/i.test(event.key)) return event.key.toLowerCase()
  return /^Key([A-Z])$/.exec(event.code)?.[1]?.toLowerCase()
}

/** True when ``event`` types the table key ``key``. */
export function keyMatches(key: string, event: KeyboardEvent): boolean {
  if (/^[a-z]$/i.test(key)) {
    const wantShift = key !== key.toLowerCase()
    // A Latin layout reports the typed character directly (g or G); Shift
    // must agree so an artificial lowercase-with-Shift press is not G.
    if (/^[a-z]$/i.test(event.key)) return event.key === key && event.shiftKey === wantShift
    // On a layout without Latin letters, read the physical key instead.
    return letterOf(event) === key.toLowerCase() && event.shiftKey === wantShift
  }
  return event.key === key
}

/** The single-key entry the press matches, if any. */
export function singleKeyEntry(event: KeyboardEvent): VimKeyEntry | undefined {
  return VIM_KEY_TABLE.find((entry) => entry.keys.length === 1 && keyMatches(entry.keys[0], event))
}

/** Entries longer than ``prefix`` whose next key this press types. */
export function entriesExtending(prefix: readonly string[], event: KeyboardEvent): VimKeyEntry[] {
  return VIM_KEY_TABLE.filter(
    (entry) =>
      entry.keys.length > prefix.length &&
      prefix.every((key, index) => entry.keys[index] === key) &&
      keyMatches(entry.keys[prefix.length], event),
  )
}

/**
 * Keys a preview page forwards besides its bare printable keys while the mode
 * is on: Backspace, so a pending prefix can go up a level. The page's own
 * handler runs first, so a page that uses Backspace itself still keeps it.
 */
export function vimForwardedChords(): KeyChord[] {
  return [{ key: 'Backspace' }]
}

/** How a table key is drawn in the shortcuts sheet and the strip: Space by name, the rest as typed. */
export function vimKeyLabel(key: string): string {
  return key === ' ' ? 'Space' : key
}

/**
 * The dispatcher's bare-key gate, loaded with the mode: a pending prefix
 * sees the key first when no layer blocks the app (Esc ends it and is
 * consumed; Backspace goes up one level; a group key under the leader opens
 * its next level; a matching entry runs; any other key ends the wait and
 * acts as itself). A modifier chord ends the wait and is never taken as the
 * prefix's second key. A bare printable key outside text fields then runs
 * its table entry or shows the quiet write hint.
 */
export const vimKeyGate = {
  /** Returns true when the key was consumed as a prefix (Esc, Backspace, repeat, a group level or a full pair). */
  prefixKey(event: KeyboardEvent): boolean {
    const pending = pendingVimPrefix()
    if (pending === null) return false
    if (spaceActivates(event)) {
      endVimPrefix()
      hideVimWriteHint()
      return false
    }
    if (isModifierKey(event.key)) return false
    if (event.ctrlKey || event.metaKey || event.altKey) {
      endVimPrefix()
      hideVimWriteHint()
      return false
    }
    const path = pendingVimPrefixPath()
    const inLeader = pending === vimLeaderKey()
    const heldKey = path.length > 0 ? path[path.length - 1] : pending
    if (event.repeat && keyMatches(heldKey, event)) {
      repeatVimPrefix()
      return true
    }
    if (event.key === 'Escape') {
      endVimPrefix()
      hideVimWriteHint()
      return true
    }
    if (event.key === 'Backspace') {
      backVimPrefix()
      hideVimWriteHint()
      return true
    }
    if (inLeader && path.length === 0) {
      const entry = singleKeyEntry(event)
      if (!entry) {
        endVimPrefix()
        return false
      }
      if (entry.opensLevel === true) {
        openVimPrefix(entry.keys[0])
        return true
      }
      completeVimPrefix()
      hideVimWriteHint()
      entry.handler(event)
      return true
    }
    const prefix = inLeader ? path : [pending, ...path]
    const matches = entriesExtending(prefix, event)
    const entry = matches.find((candidate) => candidate.keys.length === prefix.length + 1)
    if (entry) {
      completeVimPrefix()
      hideVimWriteHint()
      entry.handler(event)
      return true
    }
    const deeper = matches.find((candidate) => candidate.keys.length > prefix.length + 1)
    if (deeper) {
      openVimPrefix(deeper.keys[prefix.length])
      return true
    }
    endVimPrefix()
    return false
  },

  /** A focused widget handled the key first: end any wait without running the table. */
  abandonPrefix(event: KeyboardEvent): void {
    if (pendingVimPrefix() === null || isModifierKey(event.key)) return
    endVimPrefix()
    hideVimWriteHint()
  },

  /** Consume a bare printable key outside a text field; true when it was the gate's. */
  bareKey(event: KeyboardEvent): boolean {
    if (!isBarePrintableKey(event)) return false
    hideVimWriteHint()
    if (spaceActivates(event)) return false
    const entry = singleKeyEntry(event)
    if (entry) entry.handler(event)
    else showVimWriteHint()
    return true
  },
}
