/**
 * Receives `openagentd://connect` links (the QR code from the desktop's
 * Network access card) and turns them into a pending connect request for
 * the Backend connection dialog.
 *
 * (no-restricted-imports exception in `.oxlintrc.json`: the connect flow
 * owns the shell's deep-link listeners and their delivery dedup.)
 *
 * Mounted in `App`, above the router: a phone with no saved server never
 * gets past the loading screen, so `useDeepLinkRouter` (in the root route)
 * would never see the link. Nothing connects until the user confirms.
 *
 * Every live `onOpenUrl` event is a fresh scan, so it always opens the
 * dialog, even for a QR code this phone already used. Only the `getCurrent()`
 * replay is deduplicated: the plugin keeps reporting the last opened URL for
 * the life of the app, including after Save and use reloads the page and
 * after iOS kills a backgrounded WebContent process and Tauri reloads it.
 * A link is remembered with the shell's link count (`lib/links/link-sequence.ts`),
 * so the same QR code scanned again while no page was listening is shown.
 * That second reload can lose sessionStorage, so a replay is also dropped
 * when it points at the server and access key the app already uses.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { getPlatform } from '@/hooks/use-platform'
import { isMobileApp } from '@/lib/mobile-app'
import { getStoredAccessKey } from '@/api/auth'
import type { AppBackendPrefill } from '@/components/AppBackendDialog'
import { getAppBackendStatus } from '@/lib/app-backend'
import { type ConnectLink, parseConnectLink } from '@/lib/links/connect-link'
import { deliveredKey, linkSequence } from '@/lib/links/link-sequence'
import { deliveryTracker } from '@/lib/links/delivery-seen'
import { pingServer } from '@/lib/server-probe'

const DELIVERED_STORAGE_KEY = 'openagentd.connectLink.delivered'

/** Links already shown in this app run; sessionStorage survives page reloads. */
function loadDelivered(): Set<string> {
  try {
    const raw = window.sessionStorage.getItem(DELIVERED_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

function rememberDelivered(delivered: Set<string>, key: string): void {
  delivered.add(key)
  try {
    window.sessionStorage.setItem(DELIVERED_STORAGE_KEY, JSON.stringify([...delivered].slice(-8)))
  } catch {
    // Storage unavailable: the in-memory set still covers this page.
  }
}

/**
 * Routed delivery ids this page already ran (the desktop shell repeats each
 * delivery while the page mounts). Module-level so a remount of the hook in
 * the same page does not run the link twice; sessionStorage carries the ids
 * through a reload inside the repeat window.
 */
const deliverySeen = deliveryTracker('openagentd.deepLink.connectSeen')

/** The first address that answers, else the first one so the dialog can explain the failure. */
export async function pickReachableUrl(urls: string[]): Promise<string> {
  for (const url of urls) {
    if (await pingServer(url)) return url
  }
  return urls[0]
}

/** True when the link would only reconnect to the active server with its saved key. */
async function isActiveConnection(link: ConnectLink): Promise<boolean> {
  const status = await getAppBackendStatus()
  if (!status?.external || !status.base_url) return false
  let active: string
  try {
    active = new URL(status.base_url).origin
  } catch {
    return false
  }
  if (!link.urls.includes(active)) return false
  return (await getStoredAccessKey(active)) === link.key
}

async function listenForLinks(onUrls: (urls: string[], replayed: boolean) => void): Promise<(() => void) | undefined> {
  const platform = getPlatform()
  if (platform.isTauri && !isMobileApp(platform)) {
    // Desktop: the shell routes every link to one window and delivers it
    // once as `desktop-deep-link`; there is no `getCurrent()` replay here,
    // so a link a closed window missed does not run in the next one.
    const { getCurrentWebviewWindow } = await import('@tauri-apps/api/webviewWindow')
    return getCurrentWebviewWindow().listen<{ id: string; urls: string[] }>('desktop-deep-link', (event) => {
      if (!deliverySeen(event.payload.id)) return
      onUrls(event.payload.urls, false)
    })
  }
  const { getCurrentWindow } = await import('@tauri-apps/api/window')
  if (getCurrentWindow().label !== 'main') return undefined
  const { getCurrent, onOpenUrl } = await import('@tauri-apps/plugin-deep-link')
  const stop = await onOpenUrl((urls) => onUrls(urls, false))
  const initial = await getCurrent()
  if (initial) onUrls(initial, true)
  return stop
}

export function useConnectLink(): { request: AppBackendPrefill | null; clear: () => void } {
  const [request, setRequest] = useState<AppBackendPrefill | null>(null)
  const delivered = useRef<Set<string> | null>(null)

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    delivered.current ??= loadDelivered()
    const seen = delivered.current

    const handle = async (raw: string, replayed: boolean, sequence: number) => {
      const link = parseConnectLink(raw)
      const key = deliveredKey(raw, sequence)
      if (!link || (replayed && seen.has(key))) return
      if (replayed && await isActiveConnection(link).catch(() => false)) {
        rememberDelivered(seen, key)
        return
      }
      const baseUrl = await pickReachableUrl(link.urls)
      // Marked only once delivered: a disposed listener (StrictMode remount)
      // leaves the link to the next one.
      if (disposed || (replayed && seen.has(key))) return
      rememberDelivered(seen, key)
      setRequest({ baseUrl, accessKey: link.key })
    }

    void listenForLinks((urls, replayed) => {
      void linkSequence().then((sequence) => {
        for (const url of urls) void handle(url, replayed, sequence)
      })
    }).then((stop) => {
      if (disposed) stop?.()
      else unlisten = stop
    }).catch(() => {})

    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  const clear = useCallback(() => setRequest(null), [])
  return { request, clear }
}
