/**
 * TerminalKeyBar — touch accessory row for keys soft keyboards lack.
 *
 * xterm.js's touch support is a long-standing upstream gap
 * (xtermjs/xterm.js#1101, #3727, #5377): no Esc/Tab/Ctrl/arrows on the soft
 * keyboard. This bar supplies them, after the accessory row of Termius.
 *
 * One row, the same whether the soft keyboard is up or down, so a key never
 * moves under the thumb: Esc, Tab, Ctrl, ^C, the four arrows, Enter (with
 * the keyboard down it answers a prompt), then under the right thumb ⋯ (every
 * terminal action, as a sheet) and the key that shows or hides the keyboard.
 * Every key fits a 390pt phone. The iOS ``#+=`` page has the symbols a shell needs.
 *
 * ``Ctrl`` is a sticky modifier owned by the parent (``TerminalView``):
 * soft-keyboard letters flow through xterm's ``onData``, so the modifier is
 * applied where every input stream is forwarded (``terminal-modifiers.ts``),
 * keys from this bar included (Ctrl+← jumps a word). This bar only renders
 * its state.
 */

import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CornerDownLeft, Ellipsis, Keyboard, KeyboardOff } from 'lucide-react'

import { haptic } from '@/lib/haptics'
import { cn } from '@/lib/utils'

interface TerminalKeyBarProps {
  /** Send one key's bytes as terminal input (the parent applies modifiers). */
  onKey: (data: string) => void
  /** Sticky-Ctrl state (armed = the next key is sent with Ctrl). */
  ctrlArmed: boolean
  onCtrlToggle: () => void
  /** The soft keyboard is up: the first key puts it away. */
  keyboardUp: boolean
  onToggleKeyboard: () => void
  /** Open the terminal's actions (Paste, Find, Select all, Clear). */
  onMore: () => void
}

const ARROWS = {
  left: { label: 'Arrow left', seq: '\x1b[D', Icon: ArrowLeft },
  up: { label: 'Arrow up', seq: '\x1b[A', Icon: ArrowUp },
  down: { label: 'Arrow down', seq: '\x1b[B', Icon: ArrowDown },
  right: { label: 'Arrow right', seq: '\x1b[C', Icon: ArrowRight },
} as const

/**
 * A key's shape and fill: armed (Ctrl) or plain. One fill or the other,
 * never both: ``cn`` does not merge, so two fills would leave the winner to
 * stylesheet order (an armed Ctrl used to look unarmed).
 */
function keyClass(armed = false): string {
  return cn(
    'flex h-10 min-w-0 flex-1 basis-0 items-center justify-center rounded-md',
    'text-xs active:bg-(--bg-key) select-none',
    armed ? 'bg-(--color-fill-selected) text-(--color-text-on-selected)' : 'bg-(--color-surface-2) text-(--color-text)',
  )
}

const KEY_CLASS = keyClass()

/** Keep xterm's hidden input (or the command field) focused, so the soft keyboard stays up. */
const preventFocusLoss = (e: React.PointerEvent) => e.preventDefault()

interface KeyProps {
  label?: string
  pressed?: boolean
  className?: string
  onPress: () => void
  children: ReactNode
}

function Key({ label, pressed, className, onPress, children }: KeyProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      className={cn(keyClass(pressed), className)}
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

/** A key that repeats while held, like a hardware arrow key; one haptic per press. */
function RepeatableKey({ label, seq, onSend, children }: { label: string; seq: string; onSend: (seq: string) => void; children: ReactNode }) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const pointerFiredRef = useRef(false)

  const stopRepeat = useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current)
    if (intervalRef.current !== null) clearInterval(intervalRef.current)
    timerRef.current = null
    intervalRef.current = null
  }, [])

  const startRepeat = useCallback(() => {
    stopRepeat()
    pointerFiredRef.current = true
    haptic('tick')
    onSend(seq)
    timerRef.current = setTimeout(() => {
      intervalRef.current = setInterval(() => onSend(seq), 70)
    }, 300)
  }, [seq, onSend, stopRepeat])

  useEffect(() => stopRepeat, [stopRepeat])

  return (
    <button
      type="button"
      aria-label={label}
      className={KEY_CLASS}
      onPointerDown={(e) => {
        e.preventDefault()
        startRepeat()
      }}
      onPointerUp={() => {
        stopRepeat()
        setTimeout(() => { pointerFiredRef.current = false }, 50)
      }}
      onPointerLeave={stopRepeat}
      onPointerCancel={stopRepeat}
      onClick={() => {
        // A keyboard or assistive activation: no pointer press came first.
        if (!pointerFiredRef.current) {
          haptic('tick')
          onSend(seq)
        }
      }}
    >
      {children}
    </button>
  )
}

/** A hairline between the bar's groups. */
const Divider = () => <span aria-hidden="true" className="mx-px h-5 w-px shrink-0 bg-(--color-border-subtle)" />

export function TerminalKeyBar({ onKey, ctrlArmed, onCtrlToggle, keyboardUp, onToggleKeyboard, onMore }: TerminalKeyBarProps) {
  const arrow = (key: keyof typeof ARROWS) => {
    const { label, seq, Icon } = ARROWS[key]
    return (
      <RepeatableKey key={key} label={label} seq={seq} onSend={onKey}>
        <Icon className="h-4 w-4" aria-hidden="true" />
      </RepeatableKey>
    )
  }
  const KeyboardIcon = keyboardUp ? KeyboardOff : Keyboard

  return (
    <div className="flex touch-none items-center gap-0.5 px-1 py-1" data-swipe-ignore role="toolbar" aria-label="Terminal keys">
      <Key onPress={() => onKey('\x1b')}>Esc</Key>
      <Key onPress={() => onKey('\t')}>Tab</Key>
      <Key pressed={ctrlArmed} onPress={onCtrlToggle}>Ctrl</Key>
      <Key label="Send Ctrl+C (interrupt)" className="font-mono" onPress={() => onKey('\x03')}>^C</Key>
      <Divider />
      {arrow('left')}
      {arrow('up')}
      {arrow('down')}
      {arrow('right')}
      <Key label="Enter" onPress={() => onKey('\r')}>
        <CornerDownLeft className="h-4 w-4" aria-hidden="true" />
      </Key>
      <Divider />
      {/* Last, under the right thumb: the actions, and the keyboard. */}
      <Key label="More terminal actions" onPress={onMore}>
        <Ellipsis className="h-4 w-4" aria-hidden="true" />
      </Key>
      <Key label={keyboardUp ? 'Hide keyboard' : 'Show keyboard'} onPress={onToggleKeyboard}>
        <KeyboardIcon className="h-4 w-4" aria-hidden="true" />
      </Key>
    </div>
  )
}
