/**
 * Native desktop command bridge.
 *
 * Tauri menu/tray items live in Rust, while panel state and the command
 * palette live in React/Zustand. Rust emits a small string command and this
 * bridge fans it back into the same keyboard events the web UI already uses,
 * or into an app event for actions that have no shortcut.
 */
import { useEffect } from 'react'
import { useRouter, type AnyRouter } from '@tanstack/react-router'
import type { InfiniteData } from '@tanstack/react-query'
import { useUIStore } from '@/stores/useUIStore'
import { useGettingStartedStore } from '@/stores/useGettingStartedStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useDisplayPrefsStore, type TextSize } from '@/stores/useDisplayPrefsStore'
import { getPlatform } from '@/hooks/use-platform'
import { APP_SHORTCUTS, dispatchAppShortcut } from '@/lib/app-shortcuts'
import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { needsYouSessions } from '@/lib/active-sessions'
import { isDesktopShell } from '@/lib/desktop-shell'
import { desktopWindowId } from '@/lib/desktop-window-identity'
import { queryClient } from '@/lib/query-client'
import { markQuietOpen } from '@/lib/quiet-open'
import { queryKeys } from '@/queries/keys'
import type { SessionPageResponse } from '@/api/types'

interface NotificationClickPayload {
  sessionId?: unknown
  mode?: unknown
  /** Opened from a desktop widget (the island): leave focus alone. */
  quiet?: unknown
  /** One per click; the shell resends it while the window loads. */
  id?: unknown
}

/** View → Text Size items, as the shell names them. */
const TEXT_SIZE_COMMANDS: Record<string, TextSize> = {
  text_size_compact: 'compact',
  text_size_default: 'default',
  text_size_large: 'large',
}

/**
 * The chat ⌘J opens: the one after the chat on screen, in the order Needs you
 * lists them, wrapping to the first; the first when the chat on screen is
 * not waiting. With only that one waiting it stays put.
 */
export function nextNeedsYouSessionId(waiting: readonly { id: string }[], currentId: string | null): string | null {
  if (waiting.length === 0) return null
  const at = waiting.findIndex((session) => session.id === currentId)
  return waiting[(at + 1) % waiting.length].id
}

/** How long the chat may take to show its question: 60 looks, 50 ms apart. */
const LAND_TRIES = 60
const LAND_EVERY_MS = 50
/** Looks focus must stay in the question before the landing is done (the chat may still redraw it). */
const LAND_SETTLED = 10
const QUESTION_ROOTS = '[data-question-pinned], [data-question-waiting]'
const QUESTION_FIELDS = '[data-question-pinned] input, [data-question-pinned] button, [data-question-waiting] button'
let landing: ReturnType<typeof setTimeout> | null = null

/**
 * Focus the open question once the chat shows it: the pinned question in
 * the composer's place, else a plan review card. Its number keys then answer.
 * The chat draws the question again as it loads, which drops focus to the
 * page: it is put back until it has stayed, unless the person moved it.
 */
function landOnQuestion(): void {
  if (landing) clearTimeout(landing)
  let left = LAND_TRIES
  let settled = 0
  let landed = false
  const tick = () => {
    landing = null
    const active = document.activeElement
    if (active?.closest(QUESTION_ROOTS)) {
      landed = true
      if ((settled += 1) >= LAND_SETTLED) return
    } else if (landed && active && active !== document.body) {
      return // focus went somewhere on purpose
    } else {
      settled = 0
      document.querySelector<HTMLElement>(QUESTION_FIELDS)?.focus()
    }
    if ((left -= 1) > 0) landing = setTimeout(tick, LAND_EVERY_MS)
  }
  landing = setTimeout(tick, 0)
}

/** Open the next chat waiting on the user, on its question (⌘J, the global shortcut, the palette). */
export function openNextNeedsYou(router: AnyRouter): void {
  const data = queryClient.getQueryData<InfiniteData<SessionPageResponse>>(queryKeys.session.sessions.active())
  const path = router.state?.location?.pathname ?? ''
  const current = path.split('/')[1] ?? ''
  const sessionId = nextNeedsYouSessionId(needsYouSessions(data), current ? decodeURIComponent(current) : null)
  if (!sessionId) return
  openNotificationSession({ sessionId }, router)
  landOnQuestion()
}

/** File → Open Recent and the Dock menu: the rest of the command is the workspace's path. */
const OPEN_RECENT = 'open_recent:'

function runDesktopCommand(command: unknown, router: AnyRouter): void {
  if (typeof command === 'string' && command.startsWith(OPEN_RECENT)) {
    const path = command.slice(OPEN_RECENT.length)
    void import('@/lib/recent-workspaces').then((m) => m.openRecentWorkspace(router, path))
    return
  }
  switch (command) {
    case 'new_session':
      dispatchAppShortcut(APP_SHORTCUTS.newSession, getPlatform().os)
      break
    case 'open_workspace':
      dispatchAppEvent(APP_EVENTS.openWorkspace)
      break
    case 'toggle_sidebar':
      dispatchAppShortcut(APP_SHORTCUTS.sidebar, getPlatform().os)
      break
    case 'review_panel':
      dispatchAppShortcut(APP_SHORTCUTS.workspaceFiles, getPlatform().os)
      break
    case 'maximize_review_panel':
      dispatchAppShortcut(APP_SHORTCUTS.maximizeDock, getPlatform().os)
      break
    case 'reset_layout':
      dispatchAppEvent(APP_EVENTS.resetLayout)
      break
    case 'text_size_compact':
    case 'text_size_default':
    case 'text_size_large':
      useDisplayPrefsStore.getState().setTextSize(TEXT_SIZE_COMMANDS[command])
      break
    case 'next_needs_you':
      openNextNeedsYou(router)
      break
    case 'terminal':
      dispatchAppEvent(APP_EVENTS.openTerminal)
      break
    case 'quick_open':
      dispatchAppShortcut(APP_SHORTCUTS.quickOpen, getPlatform().os)
      break
    case 'command_palette':
      dispatchAppShortcut(APP_SHORTCUTS.commandPalette, getPlatform().os)
      break
    case 'getting_started':
      // The card shows on the new session the shortcut starts.
      useGettingStartedStore.getState().offer()
      dispatchAppShortcut(APP_SHORTCUTS.newSession, getPlatform().os)
      break
    case 'keyboard_shortcuts':
      dispatchAppShortcut(APP_SHORTCUTS.shortcutsHelp, getPlatform().os)
      break
    case 'switch_workspace':
      dispatchAppShortcut(APP_SHORTCUTS.switchWorkspace, getPlatform().os)
      break
    case 'workspace_sessions':
      dispatchAppShortcut(APP_SHORTCUTS.workspaceSessions, getPlatform().os)
      break
    case 'new_tab':
      dispatchAppShortcut(APP_SHORTCUTS.newTab, getPlatform().os)
      break
    case 'reopen_tab':
      dispatchAppShortcut(APP_SHORTCUTS.reopenTab, getPlatform().os)
      break
    case 'scheduler':
      // The chat shell decides: dock tab with a workspace, overlay otherwise.
      dispatchAppEvent(APP_EVENTS.toggleScheduler)
      break
    case 'agent_capabilities':
      useUIStore.getState().toggleRunPicker()
      break
    case 'settings':
      useSettingsStore.getState().openSettings()
      break
    case 'settings_providers':
      useSettingsStore.getState().openSettings('models')
      break
    case 'settings_connection':
      useSettingsStore.getState().openSettings('local_servers')
      break
    case 'dashboard':
      void router.navigate({ to: '/dashboard' })
      break
  }
}

/** Click ids already opened: the shell resends each click while a window loads. */
const openedClickIds: number[] = []

export function openNotificationSession(payload: unknown, router: AnyRouter): void {
  if (!payload || typeof payload !== 'object') return
  const notification = payload as NotificationClickPayload
  if (typeof notification.sessionId !== 'string') return
  if (typeof notification.id === 'number') {
    if (openedClickIds.includes(notification.id)) return
    openedClickIds.push(notification.id)
    if (openedClickIds.length > 32) openedClickIds.shift()
  }
  if (notification.quiet === true) markQuietOpen(notification.sessionId)
  const to = '/$sessionId'
  void router.navigate({ to, params: { sessionId: notification.sessionId } })
}

/**
 * The shell repeats each command a few times while a just-created window
 * mounts this listener. Commands carry an id, so each id runs once and a
 * real second press right after still runs. Bare string payloads (older
 * shells) fall back to dropping repeats within 450 ms.
 */
let lastCommand: { command: unknown; timestamp: number } | null = null
const seenIds: number[] = []

function acceptCommand(payload: unknown): unknown {
  if (payload && typeof payload === 'object') {
    const { command, id } = payload as { command?: unknown; id?: unknown }
    if (typeof command !== 'string' || typeof id !== 'number') return null
    if (seenIds.includes(id)) return null
    seenIds.push(id)
    if (seenIds.length > 32) seenIds.shift()
    return command
  }
  const now = Date.now()
  if (lastCommand && lastCommand.command === payload && now - lastCommand.timestamp < 450) return null
  lastCommand = { command: payload, timestamp: now }
  return payload
}

export function useDesktopCommands(): void {
  // From context, not the `@/router` singleton: importing that here closes
  // router.ts -> routes/__root.tsx -> this module -> router.ts.
  const router = useRouter()
  useEffect(() => {
    let cleanup: (() => void) | undefined
    let cancelled = false

    ;(async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event')
        // Commands are sent to one window; a global listener would also
        // receive the ones meant for the other windows.
        const windowId = desktopWindowId()
        const unlisten = await listen<unknown>('desktop-command', (event) => {
          const command = acceptCommand(event.payload)
          if (command !== null) runDesktopCommand(command, router)
        }, windowId ? { target: windowId } : undefined)
        // The shell sends a click to the one window it brings forward.
        const unlistenNotification = await listen<NotificationClickPayload>('desktop-notification-clicked', (event) => {
          openNotificationSession(event.payload, router)
        }, windowId ? { target: windowId } : undefined)
        // Phone taps go through PhoneCloudSync (`use-phone-cloud-sync.tsx`),
        // which can switch to the server a notification came from.
        if (cancelled) {
          unlisten()
          unlistenNotification()
          return
        }
        cleanup = () => {
          unlisten()
          unlistenNotification()
        }
      } catch {
        // Browser build: no Tauri event bus.
      }
    })()

    return () => {
      cancelled = true
      cleanup?.()
    }
  }, [router])

  // The View → Text Size items show the page's size, so tell the shell the
  // current one now, whenever it changes, and when this window takes focus
  // (the menu is shared by every window).
  useEffect(() => {
    if (!isDesktopShell()) return
    const report = () => {
      const size = useDisplayPrefsStore.getState().textSize
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('set_menu_text_size', { size }))
        .catch(() => {})
    }
    report()
    const unsubscribe = useDisplayPrefsStore.subscribe((state, prev) => {
      if (state.textSize !== prev.textSize) report()
    })
    window.addEventListener('focus', report)
    return () => {
      unsubscribe()
      window.removeEventListener('focus', report)
    }
  }, [])

  // The workspaces under File → Open Recent and in the Dock menu.
  useEffect(() => {
    if (!isDesktopShell()) return
    let stop: (() => void) | undefined
    let gone = false
    void import('@/lib/recent-workspaces').then((m) => {
      if (!gone) stop = m.reportRecentWorkspaces()
    })
    return () => {
      gone = true
      stop?.()
    }
  }, [])
}
