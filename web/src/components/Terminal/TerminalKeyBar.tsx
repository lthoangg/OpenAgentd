/**
 * TerminalKeyBar — touch accessory row for keys soft keyboards lack.
 *
 * xterm.js's touch support is a long-standing upstream gap
 * (xtermjs/xterm.js#1101, #3727, #5377): no Esc/Tab/Ctrl/arrows on the soft
 * keyboard. This bar supplies them, after the accessory row of Termius.
 *
 * One row, the same whether the soft keyboard is up or down, so a key never
 * moves under the thumb. Its keys come in two pages that swipe sideways
 * (native scroll snap, two dots under them): Esc, Tab, Ctrl, ^C, the four
 * arrows and Enter (with the keyboard down it answers a prompt); then Alt,
 * ⇧Tab, ``| / ~ -`` (behind the iOS ``#+=`` page otherwise), Home ⇤ and End ⇥.
 * The page is remembered on the device. Under the right thumb, outside the
 * pages, ⋯ (every terminal action, as a sheet) and the key that shows or
 * hides the keyboard never move.
 *
 * An arrow sends when the finger lifts, or repeats once held, so a swipe
 * that starts on one sends nothing. Ctrl and Alt are sticky modifiers owned
 * by the parent (``TerminalView``, ``terminal-modifiers.ts``): one tap arms
 * the next key, a quick second tap locks. Soft-keyboard letters flow through
 * xterm's ``onData``, so modifiers apply where every input stream is
 * forwarded, keys from this bar included (Ctrl+← jumps a word). This bar
 * only renders their state.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CornerDownLeft, Ellipsis, Keyboard, KeyboardOff } from 'lucide-react'

import { haptic } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import type { ModifierState } from './terminal-modifiers'

type Modifier = 'ctrl' | 'alt'

interface TerminalKeyBarProps {
  /** Send one key's bytes as terminal input (the parent applies modifiers). */
  onKey: (data: string) => void
  modifiers: Record<Modifier, ModifierState>
  /** Ctrl or Alt was tapped. */
  onModifier: (name: Modifier) => void
  /** The soft keyboard is up: the first key puts it away. */
  keyboardUp: boolean
  onToggleKeyboard: () => void
  /** Open the terminal's actions (Paste, Find, Select all, Clear). */
  onMore: () => void
}

const PAGE_KEY = 'oad:terminal-key-page'

function readPage(): 1 | 2 {
  try {
    return localStorage.getItem(PAGE_KEY) === '2' ? 2 : 1
  } catch {
    return 1
  }
}

function writePage(page: 1 | 2): void {
  try {
    if (page === 2) localStorage.setItem(PAGE_KEY, '2')
    else localStorage.removeItem(PAGE_KEY)
  } catch {
    // Storage unavailable (private mode): the page just isn't remembered.
  }
}

const ARROWS = {
  left: { label: 'Arrow left', seq: '\x1b[D', Icon: ArrowLeft },
  up: { label: 'Arrow up', seq: '\x1b[A', Icon: ArrowUp },
  down: { label: 'Arrow down', seq: '\x1b[B', Icon: ArrowDown },
  right: { label: 'Arrow right', seq: '\x1b[C', Icon: ArrowRight },
} as const

/**
 * A key's shape and fill: armed (a modifier) or plain. One fill or the
 * other, never both: ``cn`` does not merge, so two fills would leave the
 * winner to stylesheet order (an armed Ctrl used to look unarmed).
 */
function keyClass(armed = false, fixed = false): string {
  return cn(
    'flex h-11 items-center justify-center rounded-md',
    // A page key shares its page's width; ⋯ and the keyboard key keep theirs.
    fixed ? 'w-10 shrink-0' : 'min-w-0 flex-1 basis-0',
    'text-xs active:bg-(--color-fill-key-hover) select-none',
    armed ? 'bg-(--color-fill-selected) text-(--color-text-on-selected)' : 'bg-(--bg-key) text-(--color-text)',
  )
}

const KEY_CLASS = keyClass()

/** Keep xterm's hidden input focused, so the soft keyboard stays up. */
const preventFocusLoss = (e: React.PointerEvent) => e.preventDefault()

interface KeyProps {
  label?: string
  pressed?: boolean
  locked?: boolean
  fixed?: boolean
  className?: string
  onPress: () => void
  children: ReactNode
}

function Key({ label, pressed, locked, fixed, className, onPress, children }: KeyProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      data-locked={locked ? '' : undefined}
      className={cn(keyClass(pressed, fixed), className)}
      onPointerDown={preventFocusLoss}
      onClick={() => {
        haptic('tick')
        onPress()
      }}
    >
      {children}
    </button>
  )
}

/** Ctrl or Alt: armed is filled, locked also carries a bar under its word. */
function ModifierKey({ name, label, state, onPress }: { name: Modifier; label: string; state: ModifierState; onPress: (name: Modifier) => void }) {
  const locked = state === 'locked'
  return (
    <Key
      label={locked ? `${label}, locked` : undefined}
      pressed={state !== 'off'}
      locked={locked}
      className="relative"
      onPress={() => onPress(name)}
    >
      {label}
      {locked && <span aria-hidden="true" className="absolute inset-x-2 bottom-1 h-0.5 rounded-full bg-(--color-text-on-selected)" />}
    </Key>
  )
}

/**
 * A key that sends when the finger lifts, or repeats while held, like a
 * hardware arrow key; one haptic per press. A press the browser takes for a
 * swipe (pointercancel) or that slides off sends nothing.
 */
function RepeatableKey({ label, seq, onSend, children }: { label: string; seq: string; onSend: (seq: string) => void; children: ReactNode }) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // A finger is down and has not repeated yet: its lift sends once.
  const sendOnLiftRef = useRef(false)
  // A pointer handled this press, so the click that follows sends nothing.
  const pointerRef = useRef(false)

  const stopRepeat = useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current)
    if (intervalRef.current !== null) clearInterval(intervalRef.current)
    timerRef.current = null
    intervalRef.current = null
    sendOnLiftRef.current = false
  }, [])

  useEffect(() => stopRepeat, [stopRepeat])

  return (
    <button
      type="button"
      aria-label={label}
      className={KEY_CLASS}
      onPointerDown={(e) => {
        e.preventDefault()
        stopRepeat()
        pointerRef.current = true
        sendOnLiftRef.current = true
        timerRef.current = setTimeout(() => {
          sendOnLiftRef.current = false
          haptic('tick')
          onSend(seq)
          intervalRef.current = setInterval(() => onSend(seq), 70)
        }, 300)
      }}
      onPointerUp={() => {
        if (sendOnLiftRef.current) {
          haptic('tick')
          onSend(seq)
        }
        stopRepeat()
      }}
      onPointerLeave={stopRepeat}
      onPointerCancel={stopRepeat}
      onClick={() => {
        // A keyboard or assistive activation: no pointer press came first.
        if (pointerRef.current) {
          pointerRef.current = false
          return
        }
        haptic('tick')
        onSend(seq)
      }}
    >
      {children}
    </button>
  )
}

/** A hairline between the bar's groups. */
const Divider = () => <span aria-hidden="true" className="mx-px h-5 w-px shrink-0 self-center bg-(--color-border-subtle)" />

const PAGE_CLASS = 'flex w-full shrink-0 snap-start items-center gap-0.5'

export function TerminalKeyBar({ onKey, modifiers, onModifier, keyboardUp, onToggleKeyboard, onMore }: TerminalKeyBarProps) {
  const [page, setPage] = useState<1 | 2>(readPage)
  const pagesRef = useRef<HTMLDivElement>(null)

  // Open on the page last used: scroll there before the first paint shows page 1.
  useEffect(() => {
    const pages = pagesRef.current
    if (pages && readPage() === 2) pages.scrollLeft = pages.clientWidth
  }, [])

  const arrow = (key: keyof typeof ARROWS) => {
    const { label, seq, Icon } = ARROWS[key]
    return (
      <RepeatableKey key={key} label={label} seq={seq} onSend={onKey}>
        <Icon className="h-4 w-4" aria-hidden="true" />
      </RepeatableKey>
    )
  }
  const text = (label: string, seq: string, name?: string) => (
    <Key key={label} label={name} className="font-mono" onPress={() => onKey(seq)}>{label}</Key>
  )
  const KeyboardIcon = keyboardUp ? KeyboardOff : Keyboard

  return (
    <div className="flex touch-none flex-col px-1 pt-1" data-swipe-ignore role="toolbar" aria-label="Terminal keys">
      <div className="flex items-center gap-0.5">
        <div
          ref={pagesRef}
          data-page={page}
          className="scrollbar-none flex min-w-0 flex-1 snap-x snap-mandatory touch-pan-x overflow-x-auto overscroll-x-contain"
          onScroll={(event) => {
            const el = event.currentTarget
            const next = el.clientWidth > 0 && el.scrollLeft > el.clientWidth / 2 ? 2 : 1
            if (next !== page) {
              setPage(next)
              writePage(next)
            }
          }}
        >
          <div role="group" aria-label="Keys, page 1 of 2" className={PAGE_CLASS}>
            <Key onPress={() => onKey('\x1b')}>Esc</Key>
            <Key onPress={() => onKey('\t')}>Tab</Key>
            <ModifierKey name="ctrl" label="Ctrl" state={modifiers.ctrl} onPress={onModifier} />
            <Key label="Send Ctrl+C (interrupt)" className="font-mono" onPress={() => onKey('\x03')}>^C</Key>
            <Divider />
            {arrow('left')}
            {arrow('up')}
            {arrow('down')}
            {arrow('right')}
            <Key label="Enter" onPress={() => onKey('\r')}>
              <CornerDownLeft className="h-4 w-4" aria-hidden="true" />
            </Key>
          </div>
          <div role="group" aria-label="Keys, page 2 of 2" className={PAGE_CLASS}>
            <ModifierKey name="alt" label="Alt" state={modifiers.alt} onPress={onModifier} />
            <Key label="Shift+Tab" onPress={() => onKey('\x1b[Z')}>⇧Tab</Key>
            {text('|', '|')}
            {text('/', '/')}
            {text('~', '~')}
            {text('-', '-')}
            {/* Home and End as the arrows-to-a-bar a keyboard prints on them: the words do not fit a page of eight. */}
            <Key label="Home" onPress={() => onKey('\x1b[H')}>⇤</Key>
            <Key label="End" onPress={() => onKey('\x1b[F')}>⇥</Key>
          </div>
        </div>
        <Divider />
        {/* Under the right thumb, on every page: the actions, and the keyboard. */}
        <Key label="More terminal actions" fixed onPress={onMore}>
          <Ellipsis className="h-4 w-4" aria-hidden="true" />
        </Key>
        <Key label={keyboardUp ? 'Hide keyboard' : 'Show keyboard'} fixed onPress={onToggleKeyboard}>
          <KeyboardIcon className="h-4 w-4" aria-hidden="true" />
        </Key>
      </div>
      <div aria-hidden="true" className="flex h-2.5 items-center justify-center gap-1">
        {[1, 2].map((n) => (
          <span key={n} className={cn('size-1 rounded-full', n === page ? 'bg-(--color-text-muted)' : 'bg-(--color-border)')} />
        ))}
      </div>
    </div>
  )
}
