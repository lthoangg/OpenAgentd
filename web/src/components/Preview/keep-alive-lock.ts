/**
 * Which app window frames the agent's hidden pages (`PreviewKeepAlive`):
 * the one holding a Web Lock, so only one page polls each listener.
 *
 * The lock alone picks the first window that asked, and keeps it there.
 * When that window is out of sight (minimized, on another Space), the
 * engine pauses its scripts and its frames never load, while the window
 * in front waits in the queue: every page action then times out. So the
 * holder says in `localStorage` whether it is hidden, and a visible
 * window takes the lock from a hidden holder (`steal`). A window whose
 * lock was taken queues again, and gets it back when the other closes.
 * A hidden window still holds the lock when no window is visible.
 *
 * It queues again only after holding the lock. A request that ends
 * without it was refused: WebKit refuses every request of a document that
 * is unloading, and asking again at once chained promises without end,
 * which froze the tab and the page loading next in it.
 */

/** What the lock needs from the browser; tests give their own. */
export interface KeepAliveLockEnv {
  locks: Pick<LockManager, 'request'>
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  /** This window's document: `hidden` and `visibilitychange`. */
  doc: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>
  /** This window: `storage` events from the other windows. */
  win: Pick<Window, 'addEventListener' | 'removeEventListener'>
}

const HIDDEN = 'hidden'
const VISIBLE = 'visible'

/**
 * Holds the lock `name` for this window as long as it can, telling
 * `onHeld` each time it gains or loses it. Returns the stop function.
 */
export function holdKeepAliveLock(name: string, env: KeepAliveLockEnv, onHeld: (held: boolean) => void): () => void {
  const { locks, storage, doc, win } = env
  const holderKey = `${name}:holder`
  let stopped = false
  let mine = false
  /** The latest request: an older one settling (aborted, stolen) is ignored. */
  let generation = 0
  let queued: AbortController | null = null
  let release: (() => void) | null = null

  const publish = () => {
    if (mine) storage.setItem(holderKey, doc.hidden ? HIDDEN : VISIBLE)
  }

  const request = (steal: boolean) => {
    const id = ++generation
    let granted = false
    queued?.abort()
    queued = steal ? null : new AbortController()
    const options: LockOptions = steal ? { steal: true } : { signal: queued!.signal }
    void locks
      .request(name, options, () => {
        if (stopped || id !== generation) return undefined
        granted = true
        mine = true
        queued = null
        publish()
        onHeld(true)
        return new Promise<void>((resolve) => {
          release = resolve
        })
      })
      // Aborted while queued, or taken by a window in front.
      .catch(() => {})
      .finally(() => {
        if (id !== generation) return
        if (mine) {
          mine = false
          release = null
          onHeld(false)
        }
        if (!stopped && granted) request(false)
      })
  }

  /** A visible window takes the lock from a holder nobody sees. */
  const takeOverFromHidden = () => {
    if (!stopped && !mine && !doc.hidden && storage.getItem(holderKey) === HIDDEN) request(true)
  }

  const onVisibility = () => {
    publish()
    takeOverFromHidden()
  }
  const onStorage = (event: Event) => {
    if ((event as StorageEvent).key === holderKey) takeOverFromHidden()
  }

  doc.addEventListener('visibilitychange', onVisibility)
  win.addEventListener('storage', onStorage)
  if (!doc.hidden && storage.getItem(holderKey) === HIDDEN) request(true)
  else request(false)

  return () => {
    stopped = true
    generation += 1
    doc.removeEventListener('visibilitychange', onVisibility)
    win.removeEventListener('storage', onStorage)
    queued?.abort()
    if (mine) {
      mine = false
      storage.removeItem(holderKey)
      onHeld(false)
    }
    release?.()
    release = null
  }
}
