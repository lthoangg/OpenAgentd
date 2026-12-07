import type { OAuthLoginEvent } from '@/api/client'
import { defineMachine } from '@/utils/machine'

/**
 * One sign-in dialog's login (``OAuthLoginDialog``). Each attempt (the
 * dialog opening, or "Use browser sign-in instead") starts with no events,
 * so nothing an earlier attempt said, or failed with, shows in the next.
 *
 * - ``closed``: the dialog is shut; no stream runs.
 * - ``signing-in``: the login stream runs and its events come in.
 * - ``checking-code``: the address or code the browser ended on was sent.
 * - ``signed-in``: done; a stream that ends after it changes nothing.
 * - ``failed``: the stream, or the pasted code, failed; the code can be sent again.
 *
 * ``n`` numbers the attempts. A stream event or a code answer carries the
 * ``n`` it was made for, so one from an earlier attempt is dropped. The
 * caller runs the stream for ``streamOf(state)`` and the effects of a move
 * into ``signed-in`` (``justSignedIn``).
 */
export type OAuthMode = 'device' | 'browser'

interface Attempt {
  n: number
  mode: OAuthMode
  /** What the stream said, in order. */
  events: OAuthLoginEvent[]
}

export type OAuthLogin =
  | { kind: 'closed'; n: number }
  | ({ kind: 'signing-in' } & Attempt)
  | ({ kind: 'checking-code' } & Attempt)
  | ({ kind: 'signed-in' } & Attempt)
  | ({ kind: 'failed'; error: string } & Attempt)

export type OAuthLoginStep =
  | { type: 'open' }
  | { type: 'use_browser' }
  | { type: 'close' }
  | { type: 'event'; n: number; event: OAuthLoginEvent }
  | { type: 'stream_failed'; n: number; message: string }
  | { type: 'submit_code' }
  | { type: 'code_accepted'; n: number; suggested_model?: string }
  | { type: 'code_failed'; n: number; message: string }

export const NO_LOGIN: OAuthLogin = { kind: 'closed', n: 0 }

export const FAILED_SIGN_IN = "Couldn't sign in. Close this window and try once more."

type Live = Exclude<OAuthLogin, { kind: 'closed' }>

const attempt = (s: OAuthLogin, mode: OAuthMode): OAuthLogin => ({ kind: 'signing-in', n: s.n + 1, mode, events: [] })
const close = (s: OAuthLogin): OAuthLogin => ({ kind: 'closed', n: s.n })
/** For an earlier attempt, or after the dialog closed: it changes nothing. */
const late = (s: OAuthLogin): OAuthLogin => s
const stale = (s: OAuthLogin, e: { n: number }) => e.n !== s.n

/** A stream event: kept, and the end of the login when it says so. */
const streamed = (s: Live, e: { n: number; event: OAuthLoginEvent }): OAuthLogin => {
  if (stale(s, e)) return s
  const next = { n: s.n, mode: s.mode, events: [...s.events, e.event] }
  if (s.kind === 'signed-in' || e.event.event === 'success') return { kind: 'signed-in', ...next }
  if (e.event.event === 'failed') return { kind: 'failed', ...next, error: e.event.message ?? FAILED_SIGN_IN }
  return s.kind === 'failed' ? { ...s, ...next } : { kind: s.kind, ...next }
}
const failed = (s: Live, e: { n: number; message: string }): OAuthLogin =>
  stale(s, e) ? s : { kind: 'failed', n: s.n, mode: s.mode, events: s.events, error: e.message }
const accepted = (s: Live, e: { n: number; suggested_model?: string }): OAuthLogin =>
  stale(s, e) ? s : { kind: 'signed-in', n: s.n, mode: s.mode, events: [...s.events, { event: 'success', suggested_model: e.suggested_model }] }
const checking = (s: Live): OAuthLogin => ({ kind: 'checking-code', n: s.n, mode: s.mode, events: s.events })

export const oauthLoginMachine = defineMachine<OAuthLogin, OAuthLoginStep>('oauth login', {
  closed: {
    open: (s) => attempt(s, 'device'),
    close: late,
    event: late,
    stream_failed: late,
    code_accepted: late,
    code_failed: late,
  },
  'signing-in': {
    use_browser: (s) => attempt(s, 'browser'),
    close,
    event: streamed,
    stream_failed: failed,
    submit_code: checking,
    // Only an earlier attempt's code answers here.
    code_accepted: late,
    code_failed: late,
  },
  'checking-code': {
    close,
    // The stream runs on while the code is checked.
    event: streamed,
    stream_failed: failed,
    code_accepted: accepted,
    code_failed: failed,
  },
  'signed-in': {
    close,
    event: streamed,
    // Signed in and stored: the stream closing badly after it changes nothing.
    stream_failed: late,
    // The stream said so first.
    code_accepted: late,
    code_failed: late,
  },
  failed: {
    use_browser: (s) => attempt(s, 'browser'),
    close,
    event: streamed,
    stream_failed: failed,
    submit_code: checking,
    // The stream failed while the code was checked, and the code worked.
    code_accepted: accepted,
    code_failed: failed,
  },
})

/** The stream to run: its attempt and mode, or null while the dialog is shut. */
export const streamOf = (s: OAuthLogin): { n: number; mode: OAuthMode } | null =>
  s.kind === 'closed' ? null : { n: s.n, mode: s.mode }

export const loginEvents = (s: OAuthLogin): OAuthLoginEvent[] => (s.kind === 'closed' ? [] : s.events)

export const loginError = (s: OAuthLogin): string | null => (s.kind === 'failed' ? s.error : null)

/** Waiting on the person or the provider: the spinner shows. */
export const loginWorking = (s: OAuthLogin): boolean => s.kind === 'signing-in' || s.kind === 'checking-code'

/** The move from ``from`` to ``to`` finished the login: its effects run once. */
export const justSignedIn = (from: OAuthLogin, to: OAuthLogin): boolean => from.kind !== 'signed-in' && to.kind === 'signed-in'

/** The account this attempt writes to, once its stream named one. */
export const loginAccount = (s: OAuthLogin): string | undefined => {
  const events = loginEvents(s)
  for (let i = events.length - 1; i >= 0; i--) if (events[i].credential_id) return events[i].credential_id
  return undefined
}
