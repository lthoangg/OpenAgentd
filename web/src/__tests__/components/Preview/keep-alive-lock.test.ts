/**
 * One app window frames the agent's hidden pages: the one holding the
 * lock. A window nobody sees must not keep it from a window in front,
 * because the engine pauses a hidden window's scripts and its frames never
 * load.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { holdKeepAliveLock, type KeepAliveLockEnv } from '@/components/Preview/keep-alive-lock'

const NAME = 'oa-preview-keep-alive:http://127.0.0.1:8000'

type Waiter = { grant: () => void; reject: (e: Error) => void; signal?: AbortSignal }

/** One lock as the Web Locks API runs it: a queue, abort while queued, and steal. */
function fakeLocks() {
  let holder: Waiter | null = null
  const queue: Waiter[] = []
  const next = () => {
    holder = null
    const waiter = queue.shift()
    if (waiter) waiter.grant()
  }
  const request = (_name: string, options: LockOptions, callback: () => unknown) =>
    new Promise<unknown>((resolve, reject) => {
      const waiter: Waiter = {
        reject,
        signal: options.signal,
        grant: () => {
          holder = waiter
          Promise.resolve(callback()).then((value) => {
            if (holder === waiter) next()
            resolve(value)
          })
        },
      }
      if (options.steal) {
        // The holder's request fails; its callback's promise no longer holds anything.
        holder?.reject(new DOMException('stolen', 'AbortError'))
        waiter.grant()
        return
      }
      options.signal?.addEventListener('abort', () => {
        const at = queue.indexOf(waiter)
        if (at >= 0) {
          queue.splice(at, 1)
          reject(new DOMException('aborted', 'AbortError'))
        }
      })
      if (holder) queue.push(waiter)
      else waiter.grant()
    })
  return { request } as unknown as KeepAliveLockEnv['locks']
}

/** Windows of one app: shared lock and storage, each its own document. */
function app() {
  const locks = fakeLocks()
  const values = new Map<string, string>()
  const windows: Window[] = []
  const storage = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem(k: string, v: string) {
      values.set(k, v)
      for (const w of windows) if (w.writing !== true) w.target.dispatchEvent(Object.assign(new Event('storage'), { key: k }))
    },
    removeItem: (k: string) => void values.delete(k),
  }
  type Window = { target: EventTarget; doc: EventTarget & { hidden: boolean }; writing?: boolean; held: boolean; stop: () => void }
  const open = (hidden = false): Window => {
    const doc = Object.assign(new EventTarget(), { hidden })
    const w: Window = { target: new EventTarget(), doc, held: false, stop: () => {} }
    windows.push(w)
    // Storage events reach only the other windows.
    const own = {
      ...storage,
      setItem(k: string, v: string) {
        w.writing = true
        try {
          storage.setItem(k, v)
        } finally {
          w.writing = false
        }
      },
    }
    w.stop = holdKeepAliveLock(NAME, { locks, storage: own, doc: doc as unknown as Document, win: w.target as unknown as globalThis.Window }, (held) => {
      w.held = held
    })
    return w
  }
  const setHidden = (w: Window, hidden: boolean) => {
    w.doc.hidden = hidden
    w.doc.dispatchEvent(new Event('visibilitychange'))
  }
  return { open, setHidden, windows }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
let opened: ReturnType<typeof app>[] = []
function newApp() {
  const a = app()
  opened.push(a)
  return a
}
afterEach(() => {
  for (const a of opened) for (const w of a.windows) w.stop()
  opened = []
})

describe('holdKeepAliveLock', () => {
  it('gives the lock to one window at a time', async () => {
    const { open } = newApp()
    const first = open()
    const second = open()
    await settle()
    expect([first.held, second.held]).toEqual([true, false])
  })

  it('takes the lock from a window that went out of sight when another is in front', async () => {
    const { open, setHidden } = newApp()
    const first = open()
    const second = open()
    await settle()
    setHidden(first, true)
    await settle()
    expect([first.held, second.held]).toEqual([false, true])
  })

  it('a window coming to the front takes the lock from a hidden holder', async () => {
    const { open, setHidden } = newApp()
    const first = open()
    const second = open(true)
    await settle()
    setHidden(first, true)
    await settle()
    // Nobody is in front: the hidden holder keeps it.
    expect([first.held, second.held]).toEqual([true, false])
    setHidden(second, false)
    await settle()
    expect([first.held, second.held]).toEqual([false, true])
  })

  it('a new window in front takes the lock from a hidden holder', async () => {
    const { open, setHidden } = newApp()
    const first = open()
    await settle()
    setHidden(first, true)
    const second = open()
    await settle()
    expect([first.held, second.held]).toEqual([false, true])
  })

  it('leaves a visible holder alone, and passes the lock on when it closes', async () => {
    const { open } = newApp()
    const first = open()
    const second = open()
    await settle()
    expect([first.held, second.held]).toEqual([true, false])
    first.stop()
    await settle()
    expect([first.held, second.held]).toEqual([false, true])
  })

  it('gets the lock back when the window that took it closes', async () => {
    const { open, setHidden } = newApp()
    const first = open()
    const second = open()
    await settle()
    setHidden(first, true)
    await settle()
    expect(second.held).toBe(true)
    second.stop()
    await settle()
    expect(first.held).toBe(true)
  })

  // WebKit rejects at once every lock request of a document that is
  // unloading. Asking again right away chained promises forever, which
  // froze the tab, the next page loading in it included.
  it('does not ask again for a lock the browser refuses', async () => {
    let requests = 0
    const locks = {
      request: () => {
        requests += 1
        return Promise.reject(new DOMException('not fully active', 'InvalidStateError'))
      },
    } as unknown as KeepAliveLockEnv['locks']
    const values = new Map<string, string>()
    const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => void values.set(k, v), removeItem: (k: string) => void values.delete(k) }
    const doc = Object.assign(new EventTarget(), { hidden: false }) as unknown as Document
    const stop = holdKeepAliveLock(NAME, { locks, storage, doc, win: new EventTarget() as unknown as Window }, () => {})
    await settle()
    stop()
    expect(requests).toBe(1)
  })

  it('asks again after a window in front took the lock, and stops when that is refused', async () => {
    let requests = 0
    let steal: ((e: Error) => void) | null = null
    const locks = {
      request: (_n: string, _o: LockOptions, callback: () => Promise<void>) => {
        requests += 1
        if (requests > 1) return Promise.reject(new DOMException('not fully active', 'InvalidStateError'))
        return new Promise((_resolve, reject) => {
          steal = reject
          void callback()
        })
      },
    } as unknown as KeepAliveLockEnv['locks']
    const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
    const doc = Object.assign(new EventTarget(), { hidden: false }) as unknown as Document
    let held = false
    const stop = holdKeepAliveLock(NAME, { locks, storage, doc, win: new EventTarget() as unknown as Window }, (h) => { held = h })
    await settle()
    expect(held).toBe(true)
    steal!(new DOMException('stolen', 'AbortError'))
    await settle()
    stop()
    expect([held, requests]).toEqual([false, 2])
  })
})
