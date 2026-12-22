/**
 * Click-to-load gate rules for media a reply points at another site. The
 * drawn placeholder is ``components/media/RemoteMedia``: ``utils`` may not grow
 * new imports from ``components`` (scripts/layers.toml), so the rules
 * stay here and the UI goes from above.
 *
 * A reply can name any URL, and loading it at once lets that site see
 * every reader's address in the request itself. So an http(s) source
 * outside this server shows a compact placeholder — "Image from
 * example.com" with a Load button — and fetches only what the person
 * asks for, one address at a time. The page remembers the addresses asked
 * for until it is reloaded, so an item stays loaded when its message is
 * drawn again, and one that changes address asks again.
 * Workspace files, `data:`, `blob:` and this server's own `/api/` URLs
 * never reach it. The host shown is the URL parser's hostname: punycode
 * for lookalike scripts, userinfo and the port left out.
 */
import { useSyncExternalStore } from 'react'
import { apiUrl } from '@/api/base-url'

const askedFor = new Set<string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Whether the person asked to load `src`, and how to record that they did. */
export function useRemoteMediaAsked(src: string): [asked: boolean, ask: () => void] {
  const asked = useSyncExternalStore(subscribe, () => askedFor.has(src))
  return [asked, () => {
    askedFor.add(src)
    listeners.forEach((listener) => listener())
  }]
}

/** Whether `src` is an absolute http(s) (or protocol-relative) URL. */
export function isAbsoluteUrl(src: string): boolean {
  return /^(https?:)?\/\//i.test(src)
}

/**
 * Whether media at `src` comes from another site: an absolute http(s) URL
 * that is not this server's own `/api/` URL — a reply may name the media
 * proxy by its absolute address, as a mobile client's does.
 */
export function isRemoteMediaSrc(src: string | undefined): boolean {
  if (!src || !isAbsoluteUrl(src)) return false
  try {
    const url = new URL(src, window.location.href)
    const own = new URL(apiUrl('/'), window.location.href)
    return !(url.origin === own.origin && url.pathname.startsWith('/api/'))
  } catch {
    return true
  }
}

/**
 * The host a URL really points at, for the placeholder: the URL parser's
 * hostname — punycode for lookalike scripts, userinfo and the port left
 * out — or null when it does not parse.
 */
export function remoteMediaHost(src: string): string | null {
  try {
    return new URL(src, window.location.href).hostname || null
  } catch {
    return null
  }
}
