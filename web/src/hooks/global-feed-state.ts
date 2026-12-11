/**
 * The app-wide event feed's connection (``useGlobalEventStream``;
 * ``web/src/AGENTS.md`` → State machines), as the hook decides what a
 * resume (the window shown again, ``pageshow``, ``online``) should do.
 *
 * - ``connecting``: a request is out and has not opened. A resume asks again
 *   at once, the only way past a stalled first connect.
 * - ``open``: the stream is known live. A resume leaves it alone, unless the
 *   platform suspends sockets in the background.
 * - ``waiting``: it dropped, and a backoff retry is pending. A resume
 *   reconnects now.
 * - ``unsupported``: the server has no feed (an old server answers 404).
 *   Nothing reconnects until the app switches server.
 *
 * The hook drops any callback from an older connection before it gets
 * here, so every event belongs to the connection the state is about. That
 * connection's callbacks stay with the shared stream after it drops, so a
 * window that becomes a follower of a new leader can still hear it open.
 */
import { defineMachine } from '@/utils/machine'

export type GlobalFeed =
  | { kind: 'connecting' }
  | { kind: 'open' }
  | { kind: 'waiting' }
  | { kind: 'unsupported' }

export type GlobalFeedEvent =
  /** A new connection goes out (the first, a retry, a resume or a server switch). */
  | { type: 'connect' }
  | { type: 'opened' }
  /** It failed or ended; a backoff retry is scheduled. */
  | { type: 'dropped' }
  /** The server has no feed. */
  | { type: 'refused' }

export const FEED_CONNECTING: GlobalFeed = { kind: 'connecting' }

const connect = (): GlobalFeed => FEED_CONNECTING
const dropped = (): GlobalFeed => ({ kind: 'waiting' })
const refused = (): GlobalFeed => ({ kind: 'unsupported' })

const opened = (): GlobalFeed => ({ kind: 'open' })

export const globalFeedMachine = defineMachine<GlobalFeed, GlobalFeedEvent>('global feed', {
  connecting: { connect, opened, dropped, refused },
  // A new leader opened the feed this window follows.
  open: { connect, opened: (s) => s, dropped, refused },
  // The shared stream opened again before this window's retry: it is live.
  waiting: { connect, opened },
  unsupported: { connect, opened },
})

/**
 * A resume reconnects: unless the stream is known live (and the platform
 * keeps sockets in the background) with no retry pending, or the server has
 * no feed.
 */
export function resumeReconnects(feed: GlobalFeed, retryPending: boolean, suspendsSockets: boolean): boolean {
  if (feed.kind === 'unsupported') return false
  return feed.kind !== 'open' || retryPending || suspendsSockets
}

/** The wait before reconnect attempt number `attempts` (0 is the first retry): 1.5 s, doubling, at most 30 s. */
export function reconnectDelay(attempts: number): number {
  return Math.min(30_000, 1_500 * 2 ** attempts)
}
