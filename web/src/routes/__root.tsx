import { QueryClientProvider } from '@tanstack/react-query'
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { Link, Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import { queryClient } from '@/lib/query-client'
import { TitleTooltipLayer } from '@/components/ui/title-tooltip'
import { RunStatusAnnouncer } from '@/components/RunStatusAnnouncer'
import { LoadingSplash } from '@/components/LoadingSplash'
import { Splash } from '@/components/ui/splash'
import { buttonVariants } from '@/components/ui/button'
import { QuietErrorBoundary, ViewErrorBoundary } from '@/components/ViewErrorBoundary'
import { lazySurface, prefetchSurfacesWhenIdle, useSurfaceMounted } from '@/lib/lazy-surface'
import { SkipLink } from '@/components/motion'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useUIStore } from '@/stores/useUIStore'
import { isOverlayOpen } from '@/stores/overlay-state'
import { MacTitleBar } from '@/components/MacTitleBar'
import { WindowCaptionButtons } from '@/components/WindowCaptionButtons'
import { useDesktopCommands } from '@/lib/desktop-commands'
import { isDesktopShell } from '@/lib/desktop-shell'
import { lastRouteStorageKey, readSavedRoute, rememberRoute, resolveStartupRoute } from '@/lib/route-restore'
import { PENDING_OPEN_EVENT, takePendingSessionOpen } from '@/lib/pending-session-open'
import { isPageReload } from '@/lib/page/reload'
import { useAppShortcut } from '@/lib/keyboard/hooks'
import { useContainerSelectAll } from '@/hooks/useContainerSelectAll'
import { usePreventBackspaceNavigation } from '@/hooks/usePreventBackspaceNavigation'
import { usePreventStrayFileDrop } from '@/hooks/usePreventStrayFileDrop'
import { useHistoryBackForwardShortcuts } from '@/hooks/useHistoryBackForwardShortcuts'
import { useDeepLinkRouter } from '@/hooks/useDeepLinkRouter'
import { GlobalEventStream } from '@/hooks/use-global-event-stream'
import { useNeedsYouBadge } from '@/hooks/use-needs-you-badge'
import { DetailSeed } from '@/hooks/use-seed-detail'
import { isMobileApp } from '@/lib/mobile-app'
import { FloatingNotices } from '@/components/FloatingNotices'
import { AiDataConsent } from '@/components/AiDataConsent'
import { CAPABILITY, useServerCapability } from '@/queries'
import { takeQuietOpenFromRoute } from '@/lib/quiet-open'

// A computer that approves devices hears about new requests (desktop app only).
const DesktopApprovalWatcher = lazy(() =>
  import('@/components/account/DesktopApprovalWatcher').then((module) => ({ default: module.DesktopApprovalWatcher })),
)
// The name of the computer in use is read once the app is up; nothing on the
// first screen waits for it.
const ComputerNameSync = lazy(() =>
  import('@/components/computers/ComputerNameSync').then((module) => ({ default: module.ComputerNameSync })),
)
// The user's keymap and plugins' shortcuts: the defaults work until it loads.
const KeymapSync = lazy(() => import('@/components/keyboard/KeymapSync').then((module) => ({ default: module.KeymapSync })))
// A picked theme follows its plugin's updates and goes when its plugin is
// turned off or removed; nothing loads until a theme is picked.
const CustomThemeRefresh = lazy(() => import('@/components/theme/CustomThemeRefresh').then((module) => ({ default: module.CustomThemeRefresh })))
// The key and event of lib/custom-theme.ts, spelled here so that module stays out of the startup bundle.
const themePickedAtStart = (() => {
  try {
    return localStorage.getItem('oa.customTheme.v1') !== null
  } catch {
    return false
  }
})()

/** True once a theme is picked, at startup or later in this page's life. */
function useThemePicked(): boolean {
  const [picked, setPicked] = useState(themePickedAtStart)
  useEffect(() => {
    if (picked) return
    const onPick = () => setPicked(true)
    window.addEventListener('oa:custom-theme', onPick)
    return () => window.removeEventListener('oa:custom-theme', onPick)
  }, [picked])
  return picked
}

// Settings and Telemetry stay out of the startup bundle; they load while the
// app is idle after it starts (or when opened first), so they open at once.
const SettingsModal = lazySurface(() => import('@/components/SettingsModal'), 'SettingsModal')
const TelemetryOverlay = lazySurface(() => import('@/components/Telemetry/TelemetryOverlay'), 'TelemetryOverlay')
const PluginNotice = lazySurface(() => import('@/components/settings/pages/settings.plugins'), 'PluginNotice')
// Keyboard shortcuts (⌘/), with the help text for every shortcut: opened on
// demand, never on the first screen.
const KeyboardShortcutsSheet = lazySurface(() => import('@/components/KeyboardShortcutsSheet'), 'KeyboardShortcutsSheet')

/**
 * An overlay's failure stays its own: a card over the running app with Close
 * (or Escape) beside Retry. Closing clears the error, so reopening tries the
 * load again.
 */
function OverlaySurface({ open, close, title, children }: {
  open: boolean
  close: () => void
  title: string
  children: ReactNode
}) {
  return (
    <ViewErrorBoundary resetKey={open} title={title} description="Your chats are still running." onClose={close}>
      {open ? children : null}
    </ViewErrorBoundary>
  )
}

// Servers without the plugin runtime cannot answer the status request the notice makes.
function PluginNoticeGate() {
  const supported = useServerCapability(CAPABILITY.plugins)
  // A notice, not a screen: it can wait for the idle prefetch.
  const mounted = useSurfaceMounted(false)
  if (!supported || !mounted) return null
  return (
    <QuietErrorBoundary>
      <PluginNotice />
    </QuietErrorBoundary>
  )
}

function SettingsSurface() {
  const open = useSettingsStore((s) => s.open)
  const close = useSettingsStore((s) => s.closeSettings)
  if (!useSurfaceMounted(open)) return null
  return (
    <OverlaySurface open={open} close={close} title="Couldn't show Settings">
      <SettingsModal />
    </OverlaySurface>
  )
}

function ShortcutsSurface() {
  const open = useUIStore((s) => isOverlayOpen(s, 'shortcutsHelp'))
  const close = useUIStore((s) => s.closeShortcutsHelp)
  if (!useSurfaceMounted(open)) return null
  return (
    <OverlaySurface open={open} close={close} title="Couldn't show shortcuts">
      <KeyboardShortcutsSheet />
    </OverlaySurface>
  )
}

function TelemetrySurface() {
  const open = useUIStore((s) => isOverlayOpen(s, 'telemetry'))
  const close = useUIStore((s) => s.closeTelemetry)
  if (!useSurfaceMounted(open)) return null
  return (
    <OverlaySurface open={open} close={close} title="Couldn't show Usage">
      <TelemetryOverlay />
    </OverlaySurface>
  )
}

// The app badge and the tab/window title count follow the user to every
// route, not only the chat layout.
function NeedsYouBadgeSync() {
  useNeedsYouBadge()
  return null
}

export function Root() {
  const themePicked = useThemePicked()
  useDesktopCommands()
  useContainerSelectAll()
  usePreventBackspaceNavigation()
  usePreventStrayFileDrop()
  useHistoryBackForwardShortcuts()
  useDeepLinkRouter()

  // Global ⌘, / Ctrl+, — opens Settings from any page, and may replace an
  // open overlay. While Settings is on top its own binding closes it.
  const openSettings = useSettingsStore((s) => s.openSettings)
  useAppShortcut('settings', () => { openSettings() })
  // ⌘/ — the Keyboard Shortcuts sheet, from any page.
  useAppShortcut('shortcutsHelp', () => { useUIStore.getState().toggleShortcutsHelp() })
  // Theme application is handled by `initTheme()` in main.tsx and the
  // inline pre-paint script in index.html. Do not force `.dark` here —
  // it would override the user's preference.
  const navigate = useNavigate()
  const location = useLocation()

  useEffect(() => prefetchSurfacesWhenIdle(), [])

  useEffect(() => {
    const target = window as Window & { __OAD_INITIAL_ROUTE__?: string }
    // A widget's new window marks its session quiet (`?quiet=1`) and opens it without the flag.
    const initialRoute = takeQuietOpenFromRoute(target.__OAD_INITIAL_ROUTE__)
    delete target.__OAD_INITIAL_ROUTE__

    const storageKey = lastRouteStorageKey()
    const savedRoute = readSavedRoute(storageKey)
    // A tapped notification switched servers and reloaded: open its session.
    const pendingSession = takePendingSessionOpen()
    if (pendingSession) {
      navigate({ to: '/$sessionId', params: { sessionId: pendingSession }, replace: true })
      return
    }
    const next = resolveStartupRoute({
      initialRoute,
      isReload: isPageReload(),
      pathname: window.location.pathname,
      fullPath: window.location.pathname + window.location.search + window.location.hash,
      savedRoute,
    })
    if (next !== null) navigate({ to: next, replace: true })
  }, [navigate])

  // A tap or link for the server in use: open its session now.
  useEffect(() => {
    const open = () => {
      const sessionId = takePendingSessionOpen()
      if (sessionId) void navigate({ to: '/$sessionId', params: { sessionId } })
    }
    window.addEventListener(PENDING_OPEN_EVENT, open)
    return () => window.removeEventListener(PENDING_OPEN_EVENT, open)
  }, [navigate])

  useEffect(() => {
    const fullPath = window.location.pathname + window.location.search + window.location.hash
    // Root is never saved, so a reload from the hub always lands on the last
    // content route rather than the hub. That is the intended trade: users
    // reload to recover a session far more often than to reach the hub, which
    // is one click away from anywhere.
    rememberRoute(window.location.pathname, fullPath)
  }, [location])

  return (
    <QueryClientProvider client={queryClient}>
      <GlobalEventStream />
      <NeedsYouBadgeSync />
      <DetailSeed />
      {isDesktopShell() && (
        <Suspense fallback={null}>
          <QuietErrorBoundary>
            <DesktopApprovalWatcher />
          </QuietErrorBoundary>
        </Suspense>
      )}
      {/* Only an app shell keeps names; a browser has nowhere to put one. */}
      {(isDesktopShell() || isMobileApp()) && (
        <Suspense fallback={null}>
          <QuietErrorBoundary>
            <ComputerNameSync />
          </QuietErrorBoundary>
        </Suspense>
      )}
      <PluginNoticeGate />
      <Suspense fallback={null}>
        <QuietErrorBoundary>
          <KeymapSync />
        </QuietErrorBoundary>
      </Suspense>
      {themePicked && (
        <Suspense fallback={null}>
          <QuietErrorBoundary>
            <CustomThemeRefresh />
          </QuietErrorBoundary>
        </Suspense>
      )}
      <SkipLink />
      <MacTitleBar />
      <WindowCaptionButtons />
      <Suspense fallback={<RouteLoadingFallback />}>
        <Outlet />
      </Suspense>
      <SettingsSurface />
      <TelemetrySurface />
      <ShortcutsSurface />
      <QuietErrorBoundary>
        <FloatingNotices />
      </QuietErrorBoundary>
      <QuietErrorBoundary>
        <AiDataConsent />
      </QuietErrorBoundary>
      <TitleTooltipLayer />
      <RunStatusAnnouncer />
    </QueryClientProvider>
  )
}

function RouteLoadingFallback() {
  return <LoadingSplash />
}

export function NotFound() {
  return (
    <Splash
      tone="alert"
      title="Page not found"
      message="This address is not a page in OpenAgentd."
      actions={<Link to="/" className={buttonVariants({ variant: 'primary', size: 'default' })}>Go to sessions</Link>}
    />
  )
}
