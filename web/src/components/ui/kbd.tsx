/**
 * Keys on screen (DESIGN.md → Shortcuts in menus and tooltips): one keycap
 * look everywhere a key is drawn, and one way to write a menu row's key.
 *
 * - `Kbd`: a keycap, in the shortcut sheet, hint rows and the canvas
 *   launcher. Mono, meta size, the keycap wash.
 * - `KeyHints`: a row of keycaps and what they do, under a field.
 * - `PlainKeyHint`: one key and what it does with no keycap, under the
 *   command palette's list.
 * - `MenuShortcut`: the key at the end of a menu row, plain muted text,
 *   hidden on touch (no keyboard to press it with) and from assistive tech
 *   (the row carries `aria-keyshortcuts`). Spell keys with the platform
 *   helpers (`shortcutLabel`, `formatChord`), never by hand.
 */
import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'

/** The keycap's shape. Fill and ink come from a tone (or the caller), never both: `cn` does not merge. */
export const KBD_CLASS =
  'inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-xs px-1 font-mono text-meta leading-none'

const KBD_TONE = {
  /** On a card or the page. */
  wash: 'bg-(--bg-key) text-(--color-text-muted)',
  /** On a strip that is already the wash. */
  card: 'bg-(--bg-card) text-(--color-text-muted)',
} as const

export function Kbd({ children, className, tone = 'wash' }: { children: ReactNode; className?: string; tone?: keyof typeof KBD_TONE }) {
  return <kbd data-slot="keycap" className={cn(KBD_CLASS, KBD_TONE[tone], className)}>{children}</kbd>
}

export interface KeyHint {
  keys: readonly string[]
  label: string
}

/** A row of key hints under a list; decorative, since every key also has a name elsewhere. */
export function KeyHints({ hints, className }: { hints: readonly KeyHint[]; className?: string }) {
  return (
    <div aria-hidden="true" className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-(--color-text-muted) pointer-coarse:hidden', className)}>
      {hints.map((hint) => (
        <span key={`${hint.keys.join(' ')} ${hint.label}`} className="inline-flex items-center gap-2">
          {hint.keys.map((key) => <Kbd key={key}>{key}</Kbd>)}
          {hint.label}
        </span>
      ))}
    </div>
  )
}

/** One key and what it does, in plain text; decorative like `KeyHints`. */
export function PlainKeyHint({ keys, label, className }: { keys: string; label: string; className?: string }) {
  return (
    <span aria-hidden="true" className={cn('inline-flex shrink-0 items-center gap-2 text-meta text-(--color-text-muted)', className)}>
      <kbd className="font-sans text-(--color-text)">{keys}</kbd>
      {label}
    </span>
  )
}

/** The key at the end of a menu row. Muted, not subtle: a menu sits on a card. */
export function MenuShortcut({ children }: { children: ReactNode }) {
  return (
    <kbd aria-hidden="true" className="ml-auto shrink-0 pl-4 font-sans text-meta font-normal text-(--color-text-muted) pointer-coarse:hidden">
      {children}
    </kbd>
  )
}
