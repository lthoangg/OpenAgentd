/**
 * A feed that has delivered nothing for 35 s may be dead — or the relay to a
 * phone's computer may simply drop the server's pings. A feed that never
 * delivered a byte beyond its headers therefore earns one health check, and a
 * failed check shows the strip and reopens it; a feed that DID deliver bytes
 * proved alive (the server pings every 15 s of silence), so its silence takes
 * the drop path whatever health says. A hidden page checks nothing; a page
 * returning to the foreground checks at once, with no retries.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import { setApiBaseUrl } from '@/api/base-url'

import { useFakeTimers } from '../fake-timers'

type GlobalCallbacks = {
  onOpen?: (resume?: { since: string | null }) => void
  onEvent?: (type: string, data: unknown) => void
  onSilence?: (delivered: boolean) => void
  onError?: (error: Error) => void
  onDone?: () => void
}
let globalCallbacks: GlobalCallbacks | null = null
const globalEventStream = mock((...args: unknown[]) => {
  globalCallbacks = args[0] as GlobalCallbacks
})
mock.module('@/api/global-events', () => ({ globalEventStream }))

import { GlobalEventStream } from '@/hooks/use-global-event-stream'
import { queryKeys } from '@/queries'
import { useHealthQuery } from '@/queries/useHealthQuery'

const realFetch = globalThis.fetch
let fetchMock: ReturnType<typeof mock>

/** Lets the probe's promise chain run (no timers involved). */
async function flush() {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

beforeEach(() => {
  setApiBaseUrl('')
  globalCallbacks = null
  globalEventStream.mockClear()
  fetchMock = mock(async (input: unknown) => {
    const url = String(input)
    if (url.includes('/health/ready')) {
      return new Response(JSON.stringify({ status: 'ok', version: '0.0.0' }), { status: 200 })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  globalThis.fetch = fetchMock as unknown as typeof fetch
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
})

afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
})

/**
 * The app's client: health data stays fresh for five minutes, so the startup
 * fetch is still "current" when a stream goes silent. `seed` reproduces that
 * state: a probe reading the cache instead of checking would report a healthy
 * connection on a dead server.
 */
function mount(seed = false, observeHealth = false) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 5 * 60_000 } } })
  if (seed) client.setQueryData(queryKeys.health(), { status: 'ok', version: 'x' })
  render(createElement(QueryClientProvider, { client }, createElement(GlobalEventStream), observeHealth ? createElement(HealthDot) : null))
  return client
}

/** An observer of the health query, as the connection strip is: an invalidation refetches it. */
function HealthDot() {
  useHealthQuery()
  return null
}

describe('a silent stream', () => {
  it('leaves a stream alone when the health check answers', async () => {
    const timers = useFakeTimers()
    try {
      const client = mount(true)
      globalCallbacks?.onOpen?.()
      globalCallbacks?.onSilence?.(false)
      await flush()

      expect(client.getQueryState(queryKeys.health())?.status).toBe('success')
      // Healthy but quiet is not a reason to tear the stream down.
      timers.tick(120_000)
      expect(globalEventStream).toHaveBeenCalledTimes(1)
    } finally {
      timers.restore()
    }
  })

  it('reopens a feed that delivered bytes and fell silent even though health answers', async () => {
    const timers = useFakeTimers()
    try {
      const client = mount(true)
      globalCallbacks?.onOpen?.()
      globalCallbacks?.onSilence?.(true)
      await flush()

      // The probe ran beside the drop (a visible page): the server answered…
      expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/health/ready'))).toHaveLength(1)
      expect(client.getQueryState(queryKeys.health())?.status).toBe('success')
      // …but a delivered feed that fell silent is dead: the drop path
      // reconnects, on the usual back-off, not at once and not in a storm.
      timers.tick(1_499)
      expect(globalEventStream).toHaveBeenCalledTimes(1)
      timers.tick(1)
      expect(globalEventStream).toHaveBeenCalledTimes(2)
    } finally {
      timers.restore()
    }
  })

  it('treats a delivered feed that fell silent as down while the page is hidden, and checks no health', async () => {
    const timers = useFakeTimers()
    try {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      mount()
      globalCallbacks?.onOpen?.()
      globalCallbacks?.onSilence?.(true)
      await flush()

      expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/health/ready'))).toHaveLength(0)
      timers.tick(1_500)
      expect(globalEventStream).toHaveBeenCalledTimes(2)
    } finally {
      timers.restore()
    }
  })

  it('leaves the strip gone again when a reopened feed rechecks a failed health check, without the poll', async () => {
    const timers = useFakeTimers()
    try {
      let healthAnswers = false
      fetchMock = mock(async (input: unknown) => {
        if (String(input).includes('/health/ready')) {
          if (!healthAnswers) throw new Error('hung server')
          return new Response(JSON.stringify({ status: 'ok', version: '0.0.0' }), { status: 200 })
        }
        throw new Error(`unexpected fetch: ${String(input)}`)
      })
      globalThis.fetch = fetchMock as unknown as typeof fetch
      // Seeded: the observer never makes its own startup fetch, so every
      // health request below is the code under test.
      const client = mount(true, true)
      globalCallbacks?.onOpen?.()
      globalCallbacks?.onSilence?.(false)
      await flush()
      // The hung server: the failed check put the strip on screen.
      expect(client.getQueryState(queryKeys.health())?.status).toBe('error')

      // The feed reopens and the server answers again: the open rechecks the
      // failed check at once, so the strip leaves without the 5-minute poll.
      healthAnswers = true
      timers.tick(1_500)
      expect(globalEventStream).toHaveBeenCalledTimes(2)
      globalCallbacks?.onOpen?.()
      await flush()
      expect(client.getQueryState(queryKeys.health())?.status).toBe('success')
    } finally {
      timers.restore()
    }
  })

  it('checks health once, fails the check, and reopens the feed when the server does not answer', async () => {
    const timers = useFakeTimers()
    try {
      fetchMock = mock(async (input: unknown) => {
        if (String(input).includes('/health/ready')) throw new Error('hung server')
        throw new Error(`unexpected fetch: ${String(input)}`)
      })
      globalThis.fetch = fetchMock as unknown as typeof fetch
      const client = mount(true)
      globalCallbacks?.onOpen?.()
      globalCallbacks?.onSilence?.(false)
      await flush()

      // One check, no retries: the strip shows through the failed query.
      expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/health/ready'))).toHaveLength(1)
      expect(client.getQueryState(queryKeys.health())?.status).toBe('error')
      // The feed reopens with the usual back-off, not at once and not in a storm.
      expect(globalEventStream).toHaveBeenCalledTimes(1)
      timers.tick(1_499)
      expect(globalEventStream).toHaveBeenCalledTimes(1)
      timers.tick(1)
      expect(globalEventStream).toHaveBeenCalledTimes(2)
    } finally {
      timers.restore()
    }
  })

  it('checks nothing while the page is hidden', async () => {
    const timers = useFakeTimers()
    try {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      mount()
      globalCallbacks?.onOpen?.()
      globalCallbacks?.onSilence?.(false)
      await flush()

      expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/health/ready'))).toHaveLength(0)
      timers.tick(120_000)
      expect(globalEventStream).toHaveBeenCalledTimes(1)
    } finally {
      timers.restore()
    }
  })

  it('drops a failed check whose connection was replaced while the probe ran', async () => {
    const timers = useFakeTimers()
    try {
      const deferred: { fail?: () => void } = {}
      fetchMock = mock((input: unknown) => {
        const url = String(input)
        if (url.includes('/health/ready')) {
          return new Promise<Response>((_resolve, reject) => { deferred.fail = () => reject(new Error('hung server')) })
        }
        throw new Error(`unexpected fetch: ${url}`)
      })
      globalThis.fetch = fetchMock as unknown as typeof fetch
      mount(true)
      globalCallbacks?.onOpen?.()
      // Headers-only silence: the probe goes out and stays out…
      globalCallbacks?.onSilence?.(false)
      await flush()

      // …while a server switch reconnects: the check belongs to no connection now.
      setApiBaseUrl('http://elsewhere.test/api')
      await flush()
      expect(globalEventStream).toHaveBeenCalledTimes(2)

      deferred.fail?.()
      await flush()
      // The stale failure must not schedule a reconnect for a gone connection.
      timers.tick(60_000)
      expect(globalEventStream).toHaveBeenCalledTimes(2)
    } finally {
      timers.restore()
    }
  })
})

describe('return to the foreground', () => {
  it('checks health at once, with no retries, and reopens a feed the server no longer answers', async () => {
    const timers = useFakeTimers()
    try {
      fetchMock = mock(async (input: unknown) => {
        if (String(input).includes('/health/ready')) throw new Error('hung server')
        throw new Error(`unexpected fetch: ${String(input)}`)
      })
      globalThis.fetch = fetchMock as unknown as typeof fetch
      const client = mount(true)
      globalCallbacks?.onOpen?.()

      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
      await flush()

      // One check per return (the retried query took four), then the back-off.
      expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/health/ready'))).toHaveLength(1)
      expect(client.getQueryState(queryKeys.health())?.status).toBe('error')
      timers.tick(1_500)
      expect(globalEventStream).toHaveBeenCalledTimes(2)
    } finally {
      timers.restore()
    }
  })
})
