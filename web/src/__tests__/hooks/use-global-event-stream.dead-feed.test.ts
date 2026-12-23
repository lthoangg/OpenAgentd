/**
 * The shared hub on (desktop), one window, the real hub, the real stream
 * reader and the real hook: a feed that delivered bytes and then fell silent
 * is dead whatever the health check says (the server pings every 15 s of
 * silence). Only fetch is the wire.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import { setApiBaseUrl } from '@/api/base-url'
import { enableSharedStreams } from '@/api/stream-hub'

import { useFakeTimers } from '../fake-timers'

/** FIFO exclusive locks by name, granted when the holder releases. */
function fakeLocks() {
  const tails = new Map<string, Promise<unknown>>()
  return {
    request(name: string, options: { signal?: AbortSignal }, callback: () => Promise<void>) {
      const previous = tails.get(name) ?? Promise.resolve()
      const run = new Promise<unknown>((resolve, reject) => {
        let waiting = true
        options.signal?.addEventListener('abort', () => {
          if (waiting) reject(new DOMException('aborted', 'AbortError'))
        })
        previous.then(() => {
          if (!waiting || options.signal?.aborted) return
          waiting = false
          callback().then(resolve, reject)
        })
      })
      tails.set(name, run.catch(() => undefined))
      return run
    },
  }
}

/** Same-name channels see each other's messages, never their own. */
class FakeChannel {
  private static readonly byName = new Map<string, Set<FakeChannel>>()
  onmessage: ((event: { data: unknown }) => void) | null = null
  closed = false
  private readonly name: string
  constructor(name: string) {
    this.name = name
    if (!FakeChannel.byName.has(name)) FakeChannel.byName.set(name, new Set())
    FakeChannel.byName.get(name)!.add(this)
  }

  postMessage(message: unknown): void {
    for (const peer of FakeChannel.byName.get(this.name) ?? []) {
      if (peer === this || peer.closed) continue
      queueMicrotask(() => { if (!peer.closed) peer.onmessage?.({ data: structuredClone(message) }) })
    }
  }

  close(): void {
    this.closed = true
    FakeChannel.byName.get(this.name)?.delete(this)
  }
}

const encoder = new TextEncoder()
/** One entry per `/events/stream` request: its URL and its held-open controller. */
const feeds: { url: string; controller: ReadableStreamDefaultController<Uint8Array> }[] = []
let healthAnswers = true

const fetchMock = mock(async (input: unknown) => {
  const url = String(input)
  if (url.includes('/events/stream')) {
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c
        feeds.push({ url, controller })
        // Every feed starts with its resume frame: the feed proved alive.
        c.enqueue(encoder.encode('id: b00t-1\nevent: stream_resume\ndata: {"replay":0,"resync":false}\n\n'))
      },
    })
    return new Response(stream, { status: 200 })
  }
  if (url.includes('/health/ready')) {
    if (!healthAnswers) throw new Error('hung server')
    return new Response(JSON.stringify({ status: 'ok', version: '0.0.0' }), { status: 200 })
  }
  throw new Error(`unexpected fetch: ${url}`)
})

const realFetch = globalThis.fetch
const realLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks')
const realChannel = globalThis.BroadcastChannel

/** Lets the fetch, reader and hub promise chains run (no timers involved). */
async function flush() {
  for (let i = 0; i < 60; i++) await Promise.resolve()
}

let baseUrlSeq = 0

beforeEach(() => {
  // A fresh backend key: the hub, its channels and the saved cursor are per server.
  setApiBaseUrl(`http://dead-feed-${++baseUrlSeq}.test/api`)
  feeds.length = 0
  healthAnswers = true
  fetchMock.mockClear()
  globalThis.fetch = fetchMock as unknown as typeof fetch
  Object.defineProperty(globalThis.navigator, 'locks', { value: fakeLocks(), configurable: true })
  globalThis.BroadcastChannel = FakeChannel as unknown as typeof BroadcastChannel
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  enableSharedStreams()
})

afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
  if (realLocks) Object.defineProperty(globalThis.navigator, 'locks', realLocks)
  else delete (globalThis.navigator as unknown as Record<string, unknown>).locks
  if (realChannel) globalThis.BroadcastChannel = realChannel
  else delete (globalThis as Record<string, unknown>).BroadcastChannel
})

const streamFetches = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('/events/stream')).length
const healthFetches = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('/health/ready')).length

describe('a delivered feed that falls silent, through the real hub', () => {
  it('reopens exactly once whatever the health check says, from the saved cursor, and events arrive again', async () => {
    const { GlobalEventStream } = await import('@/hooks/use-global-event-stream')
    const { queryKeys } = await import('@/queries')
    const timers = useFakeTimers()
    try {
      const client = new QueryClient({ defaultOptions: { queries: { staleTime: 5 * 60_000 } } })
      render(createElement(QueryClientProvider, { client }, createElement(GlobalEventStream)))
      await flush()

      // One feed, open, its first bytes read; then 35 s of silence.
      expect(streamFetches()).toBe(1)
      timers.tick(35_000)
      await flush()

      // The health check answered — healthy — but a delivered feed that fell
      // silent is dead: the drop path reopens it once, on the back-off.
      expect(healthFetches()).toBe(1)
      expect(client.getQueryState(queryKeys.health())?.status).toBe('success')
      timers.tick(1_499)
      await flush()
      expect(streamFetches()).toBe(1)
      timers.tick(1)
      await flush()
      expect(streamFetches()).toBe(2)
      // The reopen replays from the saved cursor: no events were missed.
      expect(feeds[1].url).toContain('since=b00t-1')

      // Events on the reopened feed reach the app again.
      const goal = { id: 'g1', objective: 'o', status: 'active', turns_used: 0, max_turns: 3 }
      feeds[1].controller.enqueue(encoder.encode(`event: session_goal\ndata: ${JSON.stringify({ session_id: 's1', goal })}\n\n`))
      await flush()
      expect(client.getQueryData(queryKeys.goal('s1'))).toEqual({ goal })
    } finally {
      timers.restore()
    }
  })
})
