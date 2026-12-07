import { defineMachine } from '@/utils/machine'

/**
 * Open at login (``StartupSection``): what the system says, read back
 * after each change. ``reading`` until the shell answers; ``unsupported``
 * when it cannot say (an older shell). A change shows the wanted value at
 * once (``saving``) and falls back to the one before if the system refuses.
 */
export type Autostart =
  | { kind: 'reading' }
  | { kind: 'unsupported' }
  | { kind: 'shown'; on: boolean; error: string | null }
  | { kind: 'saving'; want: boolean; previous: boolean }

export type AutostartEvent =
  | { type: 'read'; value: boolean | null }
  | { type: 'change'; want: boolean }
  | { type: 'saved'; on: boolean }
  | { type: 'failed'; error: string }

export const AUTOSTART_READING: Autostart = { kind: 'reading' }

export const autostartMachine = defineMachine<Autostart, AutostartEvent>('autostart', {
  reading: {
    read: (_s, e) => (e.value === null ? { kind: 'unsupported' } : { kind: 'shown', on: e.value, error: null }),
  },
  shown: {
    change: (s, e) => ({ kind: 'saving', want: e.want, previous: s.on }),
  },
  saving: {
    saved: (_s, e) => ({ kind: 'shown', on: e.on, error: null }),
    failed: (s, e) => ({ kind: 'shown', on: s.previous, error: e.error }),
  },
})

/** The switch's value: ``undefined`` while it is read, ``null`` when the app cannot say. */
export function autostartValue(s: Autostart): boolean | null | undefined {
  if (s.kind === 'reading') return undefined
  if (s.kind === 'unsupported') return null
  return s.kind === 'shown' ? s.on : s.want
}
