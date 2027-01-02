import { getPlatform } from '@/hooks/use-platform'
import { reportSessionSeen } from '@/api/client/session-seen'
import { isMobileApp } from '@/lib/mobile-app'
// Type only: the tap bookkeeping loads with the first mobile notification,
// outside the startup bundle.
import type { NotificationTarget } from '@/lib/notification-taps'

/**
 * ``input_needed`` — the lead is suspended on ``ask_human`` and cannot
 * continue until the user answers. Unlike the others it is sent with
 * ``force: true`` when the asking session is not the one on screen, so a
 * blocked agent is not silently waiting behind a focused window.
 * ``device_approval`` — a device signed in to the account and waits for this
 * computer (a signer) to approve it; its text is fixed and names no device.
 */
export type DesktopNotificationKind = 'assistant_done' | 'input_needed' | 'device_approval'
export type DesktopNotificationStatus = 'sent' | 'disabled' | 'unsupported' | 'permission-denied' | 'error'

export interface DesktopNotificationPayload {
  kind: DesktopNotificationKind
  /** Backend event id; the desktop shell shows each id once across windows. */
  notificationId?: string
  sessionId?: string
  /** Offer Review plan without fetching a question card. */
  planReview?: boolean
  title: string
  body: string
  /**
   * How a finished turn ended, as the server said it (`done`, `failed`,
   * `goal_blocked`, …). The desktop shell marks a failure by it; absent
   * from servers before v3.55.0, where the title's first word says it.
   */
  outcome?: string
}

export interface DesktopNotificationResult {
  status: DesktopNotificationStatus
  message: string
}

let permissionRequested = false

/** Push needs the same permission: the account can register now. */
function announceAllowed(granted: boolean) {
  if (granted && typeof window !== 'undefined') window.dispatchEvent(new Event('openagentd:notifications-allowed'))
}

const ASKED_KEY = 'openagentd.notifications.asked'

/**
 * On a phone, the first message sent from it asks for notification
 * permission, with one line saying what they are for; the system prompt
 * then follows a step the person took. Asked once per install: after that
 * the system's Settings is where the choice changes.
 */
export async function askNotificationsOnFirstSend(): Promise<void> {
  if (!isMobileApp()) return
  try {
    if (window.localStorage.getItem(ASKED_KEY)) return
    window.localStorage.setItem(ASKED_KEY, '1')
    const { isPermissionGranted, requestPermission } = await import('@tauri-apps/plugin-notification')
    if (await isPermissionGranted()) return
    const { useToastStore } = await import('@/stores/useToastStore')
    useToastStore.getState().push({ tone: 'info', title: 'Get a notification when a session finishes or needs you' })
    announceAllowed((await requestPermission()) === 'granted')
  } catch (err) {
    console.warn('notification permission request failed', err)
  }
}

/**
 * Kinds a computer also sends to its account's phones as a push (APNs or
 * FCM, ``appv3/crates/api/src/cloud/letters.rs``). On such a phone the push
 * covers the app in the background, and while the app is open the push for
 * the computer it is on is not shown (iOS hides it; the Android push service
 * skips it), so the app shows these itself only while it is open.
 */
const PUSHED_KINDS: ReadonlySet<DesktopNotificationKind> = new Set(['assistant_done', 'input_needed'])
/**
 * Events the app handles in its first moments back on screen were raised
 * while it was in the background (iOS delivers them on resume), and the push
 * already showed them.
 */
const RESUME_GRACE_MS = 3000
/** When the page last came on screen; 0 at launch, which holds no earlier events. */
let visibleSince = 0
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') visibleSince = Date.now()
  })
}

export interface DesktopNotificationOptions {
  /** Skip the window-focus check; the operating system's permission still applies. */
  force?: boolean
  /** The notification is about the session on screen; mobile skips it while visible. */
  sessionOnScreen?: boolean
  /**
   * Raised while the app was away and replayed when it reconnected. On an
   * iPhone with the account's push, the push already showed it.
   */
  replayed?: boolean
}

function formatNotificationError(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  try {
    const serialized = JSON.stringify(err)
    return serialized && serialized !== '{}' ? serialized : 'Native notification failed.'
  } catch {
    return String(err || 'Native notification failed.')
  }
}

function isTauriRuntime(): boolean {
  return getPlatform().isTauri
}

function appOpenOnScreen(): boolean {
  return document.visibilityState === 'visible' && Date.now() - visibleSince >= RESUME_GRACE_MS
}

/**
 * Whether this phone gets the account's pushes: signed in as a signer (the
 * devices a computer sends them to) and registered for push this launch
 * (notifications allowed, token handed to the account). Unknown counts as
 * no, so a failure can repeat a notification but never lose one.
 */
async function phoneReceivesPush(): Promise<boolean> {
  try {
    const { getPhoneCloudStatus, phonePushRegistered } = await import('@/api/phone-cloud')
    const status = await getPhoneCloudStatus()
    return status.state === 'connected' && status.signer && phonePushRegistered(status.fingerprint)
  } catch {
    return false
  }
}

// There is no in-app switch: the operating system's notification permission
// is the one place to turn these off. (A switch the old Notifications page
// stored is not read, since nothing could turn it back on.)
async function shouldNotify(
  kind: DesktopNotificationKind,
  options: DesktopNotificationOptions = {},
): Promise<DesktopNotificationResult | null> {
  if (!isTauriRuntime()) {
    return { status: 'unsupported', message: 'Native app notifications only work in the Tauri app.' }
  }
  // Before ``force``: a question would otherwise arrive twice, once from here
  // and once as the push.
  if (isMobileApp() && PUSHED_KINDS.has(kind) && (options.replayed || !appOpenOnScreen()) && (await phoneReceivesPush())) {
    return { status: 'disabled', message: 'The account push shows this while the app is in the background.' }
  }
  if (options.force) return null
  if (isMobileApp()) {
    // iOS pauses a backgrounded app's JavaScript, so most mobile notifications
    // are sent while the app is open. Skip only the one repeating the screen.
    return options.sessionOnScreen && document.visibilityState === 'visible'
      ? { status: 'disabled', message: 'Mobile notifications are skipped for the session on screen.' }
      : null
  }

  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    const appWindow = getCurrentWindow()
    const [focused, visible, minimized] = await Promise.all([
      appWindow.isFocused(),
      appWindow.isVisible(),
      appWindow.isMinimized(),
    ])
    return !focused || !visible || minimized
      ? null
      : { status: 'disabled', message: 'Desktop notifications are skipped while the app window is focused.' }
  } catch (err) {
    console.warn('desktop notification focus check failed', err)
    return { status: 'error', message: "Couldn't check app window focus state." }
  }
}

/**
 * Plugin options for a mobile notification. The session it opens, and the
 * server the app is on, are remembered by its id in storage that outlives
 * the page (`notification-taps.ts`): a tap can come after a relaunch or a
 * server switch, and the plugin reports only the id. The title says which
 * computer it came from when that tells servers apart
 * (`notificationServerName`); the desktop shell does the same for its own.
 */
async function mobileNotificationOptions(payload: DesktopNotificationPayload) {
  // Random rather than counted: iOS replaces a delivered notification that
  // reuses an identifier, and a counter would restart at every launch.
  const id = 1 + Math.floor(Math.random() * 0x7ffffffe)
  if (payload.sessionId) {
    const { currentServerRef, rememberNotificationTarget } = await import('@/lib/notification-taps')
    rememberNotificationTarget(id, { sessionId: payload.sessionId, ...(await currentServerRef()) })
  }
  return { id, title: await titleNamingServer(payload.title), body: payload.body, group: `openagentd-${payload.kind}` }
}

/** `title`, with the name of the server in use when a notification names it. */
async function titleNamingServer(title: string): Promise<string> {
  try {
    const { getAppBackendStatus, notificationServerName, titleWithServer } = await import('@/lib/app-backend')
    return titleWithServer(title, notificationServerName(await getAppBackendStatus()))
  } catch {
    return title
  }
}

export async function sendDesktopNotification(
  payload: DesktopNotificationPayload,
  options: DesktopNotificationOptions = {},
): Promise<DesktopNotificationResult> {
  const skipped = await shouldNotify(payload.kind, options)
  if (skipped) return skipped

  try {
    const { isPermissionGranted, requestPermission } = await import('@tauri-apps/plugin-notification')
    let granted = await isPermissionGranted()
    // A phone asks at the first send instead (``askNotificationsOnFirstSend``),
    // never out of the blue when a Done arrives.
    if (!granted && !permissionRequested && !isMobileApp()) {
      permissionRequested = true
      granted = (await requestPermission()) === 'granted'
      announceAllowed(granted)
    }
    if (!granted) {
      return { status: 'permission-denied', message: 'OS notification permission was not granted.' }
    }
    const { invoke } = await import('@tauri-apps/api/core')
    if (isMobileApp()) {
      // show_desktop_notification exists only in the desktop shell.
      await invoke('plugin:notification|notify', { options: await mobileNotificationOptions(payload) })
      // The open phone just showed it: reported seen, its computer drops the
      // push it holds for a minute, which would show the same event again
      // once the phone is locked or on another computer (`cloud/letters.rs`).
      if (payload.sessionId && PUSHED_KINDS.has(payload.kind) && appOpenOnScreen()) reportSessionSeen(payload.sessionId, { now: true })
    } else {
      const shown = await invoke<boolean | null>('show_desktop_notification', {
        payload: {
          kind: payload.kind,
          ...(payload.notificationId ? { notificationId: payload.notificationId } : {}),
          ...(payload.sessionId ? { sessionId: payload.sessionId } : {}),
          ...(payload.planReview ? { planReview: true } : {}),
          title: payload.title,
          body: payload.body,
          ...(payload.outcome ? { outcome: payload.outcome } : {}),
        },
      })
      // Every window gets the event; the shell shows it from one of them.
      if (shown === false) {
        return { status: 'disabled', message: 'Another app window showed or suppressed this notification.' }
      }
    }
    return { status: 'sent', message: 'Native notification sent.' }
  } catch (err) {
    console.warn('desktop notification failed', err)
    return {
      status: 'error',
      message: formatNotificationError(err),
    }
  }
}

/**
 * Call ``onTarget`` with what a tapped Android notification opens, while the
 * app runs. Desktop clicks arrive from the shell as
 * ``desktop-notification-clicked``; iOS taps, and the Android tap that
 * launched the app, come from the shell's queue (``takeNativeTaps``).
 * Resolves to an unsubscribe.
 */
export async function listenForNotificationTaps(onTarget: (target: NotificationTarget) => void): Promise<() => void> {
  if (!isMobileApp() || getPlatform().os !== 'android') return () => {}
  const [{ onAction }, { notificationTarget }] = await Promise.all([
    import('@tauri-apps/plugin-notification'),
    import('@/lib/notification-taps'),
  ])
  const listener = await onAction((event) => {
    // Typed upstream as the send options; the plugin sends { actionId, notification: { id, ... } }.
    const { actionId, notification } = event as unknown as { actionId?: unknown; notification?: { id?: unknown } }
    if (actionId !== 'tap' || typeof notification?.id !== 'number') return
    const target = notificationTarget(notification.id)
    if (target) onTarget(target)
  })
  return () => {
    void listener.unregister()
  }
}
