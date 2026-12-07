/**
 * Keys on screen (DESIGN.md → Shortcuts in menus and tooltips): one keycap
 * look everywhere a key is drawn, and one way to write a menu row's key.
 *
 * - `Kbd`: a keycap, in the command palette, the shortcut sheet, hint rows
 *   and the canvas launcher. Mono, meta size, the keycap wash.
 * - `KeyHints`: the "↑↓ navigate · ↵ run · Esc close" row under a list.
 * - `MenuShortcut`: the key at the end of a menu row, plain muted text,
 *   hidden on touch (no keyboard to press it with) and from assistive tech
 *   (the row carries `aria-keyshortcuts`). Spell keys with the platform
 *   helpers (`shortcutLabel`, `formatChord`), never by hand.
 */
import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'

export const KBD_CLASS =
  'inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-xs bg-(--bg-key) px-1 font-mono text-meta leading-none text-(--color-text-2)'

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cn(KBD_CLASS, className)}>{children}</kbd>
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
        <span key={hint.label} className="inline-flex items-center gap-1.5">
          {hint.keys.map((key) => <Kbd key={key}>{key}</Kbd>)}
          {hint.label}
        </span>
      ))}
    </div>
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
