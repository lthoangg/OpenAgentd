/**
 * A terminal session's non-reactive runtime (``useTerminalStore``): its xterm,
 * its socket and the clocks the registry reads. Kept apart from the registry
 * so the store holds sessions and their lifecycle, and this file the per-shell
 * parts that need no store.
 */
import type { TerminalSocket, TerminalTarget } from '@/api/terminal'

/**
 * How long a new terminal waits for its view's first fit before connecting
 * anyway. The first terminal loads xterm and its view's code first, which
 * took longer than 150 ms: the shell started at 80 columns, and zsh's
 * partial-line mark wrapped into a stray "%" line above the first prompt in
 * a narrower view. A terminal nobody shows (a restored background tab) only
 * connects that much later.
 */
export const TERMINAL_FIRST_FIT_WAIT_MS = 1500

/**
 * The least this file needs of a terminal's xterm. The store fills in the full
 * ``XtermHandle`` (``components/Terminal``), so this file stays below components.
 */
export interface RuntimeHandle {
  term: { dispose(): void }
}

/** Non-reactive per-session runtime: xterm + socket + activity clock. */
export interface TerminalRuntime<H extends RuntimeHandle = RuntimeHandle> {
  target: TerminalTarget
  handle: H | null
  socket: TerminalSocket | null
  lastActivityAt: number
  attached: boolean
  inputTransform: (data: string) => string
  /**
   * Keys typed while the shell connects (``shellState`` ``connecting``),
   * transformed already: sent once it attaches, dropped if it fails or
   * exits. A terminal opened from the palette takes focus at once, and a
   * reattach to a shell with a long scrollback takes a moment.
   */
  pendingInput: string
  /** Next byte expected from the server: where a reattach resumes. */
  seq: number
  /** The server has sent at least one `busy` frame (Unix); never on Windows. */
  busySupported: boolean
  /** When the running command started (the server's first `busy: true`). */
  busySince: number | null
  /** The view has fitted this terminal to its container at least once. */
  fitted: boolean
  /** Connection generation: events from older sockets are ignored. */
  gen: number
  /** Consecutive failed automatic reattaches. */
  reattachAttempts: number
  reattachTimer: ReturnType<typeof setTimeout> | null
  /** Releases a connect waiting for the first fit. */
  releaseFit: (() => void) | null
}

export function newRuntime<H extends RuntimeHandle>(target: TerminalTarget): TerminalRuntime<H> {
  return {
    target,
    handle: null,
    socket: null,
    lastActivityAt: Date.now(),
    attached: false,
    inputTransform: (d) => d,
    pendingInput: '',
    seq: 0,
    busySupported: false,
    busySince: null,
    fitted: false,
    gen: 0,
    reattachAttempts: 0,
    reattachTimer: null,
    releaseFit: null,
  }
}

/** Dispose runtime resources; never throws (renderer may be mid-teardown). */
export function teardownRuntime(rt: TerminalRuntime): void {
  rt.gen++ // late events of the socket below must not count
  if (rt.reattachTimer !== null) clearTimeout(rt.reattachTimer)
  rt.reattachTimer = null
  rt.releaseFit?.()
  try {
    rt.socket?.close()
  } catch {
    // already closed
  }
  rt.socket = null
  try {
    rt.handle?.term.dispose()
  } catch {
    // already disposed
  }
  rt.handle = null
  rt.fitted = false
}

/** Resolves once the view fitted the terminal, or after a short fallback. */
export function waitForFirstFit(rt: TerminalRuntime): Promise<void> {
  if (rt.fitted) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      rt.releaseFit = null
      resolve()
    }
    const timer = setTimeout(done, TERMINAL_FIRST_FIT_WAIT_MS)
    rt.releaseFit = done
  })
}

/** The ``kind`` a connect failure carries (``gone``, ``elsewhere``, …), if any. */
export function failureKind(err: unknown): string | undefined {
  const kind = (err as { kind?: unknown } | null)?.kind
  return typeof kind === 'string' ? kind : undefined
}
