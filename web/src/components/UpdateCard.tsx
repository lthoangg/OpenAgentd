/**
 * The update notice: one decision. A desktop update ready to restart into
 * shows in the chat's one strip (``useProblemStripStore``); downloading,
 * installing and Android's offer stay one line in the notices column.
 *
 * The desktop shell looks for updates and downloads them on its own; this
 * shows nothing until one is ready, then asks once, to restart. Nothing has
 * to be pressed on a Mac: quitting installs it. The first start after an
 * update says so. Android asks before the download too (an APK, on what may
 * be mobile data) and hands the install to the system. A check the user asked
 * for (the app menu) answers in a toast.
 */
import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AnimatePresence, m } from 'framer-motion'
import { hashKey } from '@tanstack/react-query'
import { checkForUpdates as invokeCheckForUpdates, downloadUpdate as invokeDownloadUpdate, hasInAppUpdates, installUpdate as invokeInstallUpdate, readUpdateState, restartTimeoutMs, takeUpdatedVersion, type UpdateStatus } from '@/lib/updater'
import { NoticeLine } from '@/components/NoticeLine'
import {
  NO_UPDATE,
  desktopUpdateMachine,
  updateLine,
  updateStatus,
  waitsForAgents,
  type DesktopUpdateEvent,
} from '@/components/desktop-update-state'
import { Button } from '@/components/ui/button'
import { isMobileApp } from '@/lib/mobile-app'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { sessionsSpending } from '@/lib/active-sessions'
import { failureToast } from '@/lib/failure-toast'
import { noticePresence } from '@/lib/motion'
import { queryClient } from '@/lib/query-client'
import { queryKeys } from '@/queries'
import { useToastStore } from '@/stores/useToastStore'
import { useProblemStripStore } from '@/stores/useProblemStripStore'

// The notes bring the Markdown renderer: not at startup.
const ReleaseNotesDialog = lazy(() => import('@/components/ReleaseNotesDialog').then((m) => ({ default: m.ReleaseNotesDialog })))

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
/** Android: after a check that failed (opened before the network was up). */
const CHECK_RETRY_MS = 5 * 60 * 1000

/**
 * Whether any agent is mid-turn. Restarting stops the built-in backend, which
 * ends its turns, and drops the stream of any other. Read from the
 * active-sessions list the sidebar keeps live.
 */
function agentsWorking(): boolean {
  return sessionsSpending(queryClient.getQueryData(queryKeys.session.sessions.active()))
}

const ACTIVE_SESSIONS_HASH = hashKey(queryKeys.session.sessions.active())

function subscribeToSessions(onChange: () => void): () => void {
  return queryClient.getQueryCache().subscribe((event) => {
    if (event.query.queryHash === ACTIVE_SESSIONS_HASH) onChange()
  })
}

async function listenUpdaterEvents(callbacks: {
  onStatus: (status: UpdateStatus) => void
  onCheckRequested: () => void
}): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event')
  const unlistenStatus = await listen<UpdateStatus>('updater-status', (event) => {
    callbacks.onStatus(event.payload)
  })
  const unlistenCheck = await listen('updater-check-requested', () => {
    callbacks.onCheckRequested()
  })
  return () => {
    void unlistenStatus()
    void unlistenCheck()
  }
}

const pushToast = (toast: Parameters<ReturnType<typeof useToastStore.getState>['push']>[0]) => useToastStore.getState().push(toast)

/**
 * What a status from the shell, a check or a download says to the update's
 * machine. ``null``: nothing yet (a desktop update found, whose download the
 * shell reports next).
 */
function eventFor(status: UpdateStatus, mobile: boolean): DesktopUpdateEvent | null {
  switch (status.status) {
    case 'available': return mobile ? { type: 'offer', status } : null
    case 'downloading': return { type: 'progress', status }
    case 'downloaded': return { type: 'downloaded', status }
    case 'installing': return { type: 'installing', status }
    default: return { type: 'cleared' }
  }
}

export function UpdateCard() {
  // The update's one state. It sits in a ref so a promise that ends later
  // (a download, an install) reads where it is now, not what its render saw;
  // ``update`` mirrors it for drawing.
  const desktopUpdate = useRef(NO_UPDATE)
  const [update, setUpdate] = useState(NO_UPDATE)
  const move = useCallback((event: DesktopUpdateEvent) => {
    desktopUpdate.current = desktopUpdateMachine.transition(desktopUpdate.current, event)
    setUpdate(desktopUpdate.current)
  }, [])
  // A press on a button the state may have left meanwhile is an ordinary refusal.
  const moveIf = useCallback((event: DesktopUpdateEvent): boolean => {
    if (!desktopUpdateMachine.can(desktopUpdate.current, event)) return false
    move(event)
    return true
  }, [move])
  const status = updateStatus(update)
  const waiting = waitsForAgents(update)
  const [tauriReady, setTauriReady] = useState(false)
  const working = useSyncExternalStore(subscribeToSessions, agentsWorking)
  const reduced = useReducedMotion() ?? false
  const mobile = isMobileApp()
  const [initialAutomaticCheckAt] = useState(() => Date.now())
  const nextAutomaticCheckAtRef = useRef(initialAutomaticCheckAt)
  const [nextAutomaticCheckAt, setNextAutomaticCheckAt] = useState(initialAutomaticCheckAt)
  const restartTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // The user asked for the download that runs, so its failure says so.
  const askedDownloadRef = useRef(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const scheduleNextAutomaticCheck = useCallback((timestamp: number) => {
    nextAutomaticCheckAtRef.current = timestamp
    setNextAutomaticCheckAt(timestamp)
  }, [])

  /**
   * Take a status from a check, a download or the shell. ``asked`` is true
   * when the user started it, and then every outcome says something.
   */
  const receive = useCallback((next: UpdateStatus, asked: boolean) => {
    const mobileApp = isMobileApp()
    const event = eventFor(next, mobileApp)
    if (event) move(event)
    if (!mobileApp && next.status === 'available' && asked) {
      askedDownloadRef.current = true
      pushToast({ tone: 'info', title: `Downloading OpenAgentd ${next.version ?? ''}`, description: 'It asks to restart when it is ready.' })
    }
    // The shell's download ended. Unasked, a failed one says nothing: the shell tries again.
    if (!mobileApp && next.status === 'error' && askedDownloadRef.current) {
      askedDownloadRef.current = false
      pushToast(failureToast("Couldn't download the update", next.message))
      return
    }
    if (next.status === 'downloaded') askedDownloadRef.current = false
    // The strip that offers the restart is in the chat; Settings covers it.
    if (next.status === 'downloaded' && asked && !mobileApp) {
      pushToast({ tone: 'info', title: `OpenAgentd ${next.version ?? ''} is ready`, description: 'Restart from the notice at the top of the chat.' })
    }
    if (next.status === 'up_to_date' && asked) {
      pushToast({
        tone: 'success',
        title: 'OpenAgentd is up to date',
        description: next.message ?? (next.current_version ? `${next.current_version} is the latest version.` : undefined),
      })
    }
    if (next.status === 'error' && asked) pushToast(failureToast("Couldn't check for updates", next.message))
  }, [move])

  /** A check of the release feed. Not ``asked``: only the notice may change. */
  const checkForUpdates = useCallback(async (asked: boolean) => {
    moveIf({ type: 'recheck' })
    scheduleNextAutomaticCheck(Date.now() + CHECK_INTERVAL_MS)
    try {
      receive(await invokeCheckForUpdates(), asked)
    } catch (error) {
      if (isMobileApp()) scheduleNextAutomaticCheck(Date.now() + CHECK_RETRY_MS)
      if (asked) pushToast(failureToast("Couldn't check for updates", error))
    }
  }, [moveIf, receive, scheduleNextAutomaticCheck])

  /**
   * On opening, and when Later runs out. Android asks the feed; the desktop
   * shell does that on its own, so there this only reads what it has.
   */
  const runAutomaticUpdateCheck = useCallback(() => {
    if (Date.now() < nextAutomaticCheckAtRef.current) return
    if (isMobileApp()) {
      void checkForUpdates(false)
      return
    }
    moveIf({ type: 'recheck' })
    scheduleNextAutomaticCheck(Date.now() + CHECK_INTERVAL_MS)
    void readUpdateState().then((state) => { if (mountedRef.current) receive(state, false) }).catch(() => {})
  }, [checkForUpdates, moveIf, receive, scheduleNextAutomaticCheck])

  // Android only: the desktop downloads without being asked.
  const downloadUpdate = useCallback(async () => {
    if (!moveIf({ type: 'download' })) return
    try {
      move({ type: 'downloaded', status: await invokeDownloadUpdate() })
    } catch (error) {
      move({ type: 'downloadFailed' })
      pushToast(failureToast("Couldn't download the update", error))
    }
  }, [move, moveIf])

  const installUpdate = useCallback(async () => {
    if (!moveIf({ type: 'install' })) return
    if (isMobileApp()) {
      // Android hands off to the system installer and returns; the system
      // replaces the app if the user confirms.
      try {
        await invokeInstallUpdate()
        move({ type: 'installEnded', to: updateStatus(desktopUpdate.current).channel === 'apk' ? 'ready' : 'idle' })
      } catch (error) {
        move({ type: 'installEnded', to: 'ready' })
        pushToast(failureToast("Couldn't install the update", error))
      }
      return
    }
    try {
      // The Tauri command shuts down the sidecar and then calls
      // `app.restart()`, so this promise intentionally never resolves: the
      // process is replaced before a response can come back. It is raced
      // against a timeout so a restart that fails for any reason leaves
      // "Installing update…" instead of staying on it.
      const restartTimeout = new Promise<never>((_, reject) => {
        restartTimeoutRef.current = setTimeout(
          () => reject(new Error('The restart timed out. Quit and reopen OpenAgentd.')),
          restartTimeoutMs(),
        )
      })
      await Promise.race([
        invokeInstallUpdate(),
        restartTimeout,
      ])
    } catch (error) {
      if (!mountedRef.current) return
      pushToast(failureToast("Couldn't update OpenAgentd", error))
      // The download may be stale or gone: ask the shell what is there now.
      // Quiet, since the toast has said what happened.
      move({ type: 'installEnded', to: 'idle' })
      void checkForUpdates(false)
    } finally {
      if (restartTimeoutRef.current) clearTimeout(restartTimeoutRef.current)
      restartTimeoutRef.current = undefined
    }
  }, [checkForUpdates, move, moveIf])

  // The agents finished: restart, as asked.
  useEffect(() => {
    if (waiting && !working) void installUpdate()
  }, [installUpdate, waiting, working])

  const handleLater = useCallback(() => {
    if (!moveIf({ type: 'later' })) return
    scheduleNextAutomaticCheck(Date.now() + CHECK_INTERVAL_MS)
  }, [moveIf, scheduleNextAutomaticCheck])

  useEffect(() => {
    // Desktop and Android update themselves; the browser build has no
    // updater, and iOS gets updates from TestFlight or the App Store.
    if (!hasInAppUpdates()) {
      setTauriReady(false)
      return
    }

    let cleanup: (() => void) | undefined
    let cancelled = false

    async function start() {
      try {
        const unlistenAll = await listenUpdaterEvents({
          onStatus: (incomingStatus) => receive(incomingStatus, false),
          onCheckRequested: () => {
            void checkForUpdates(true)
          },
        })
        if (cancelled) {
          unlistenAll()
          return
        }
        setTauriReady(true)
        cleanup = unlistenAll
        const handleForeground = () => {
          if (
            document.visibilityState === 'visible'
            && Date.now() >= nextAutomaticCheckAtRef.current
          ) runAutomaticUpdateCheck()
        }
        document.addEventListener('visibilitychange', handleForeground)
        window.addEventListener('pageshow', handleForeground)
        const previousCleanup = cleanup
        cleanup = () => {
          previousCleanup?.()
          document.removeEventListener('visibilitychange', handleForeground)
          window.removeEventListener('pageshow', handleForeground)
        }
      } catch {
        setTauriReady(false)
      }
    }

    void start()
    return () => {
      cancelled = true
      if (restartTimeoutRef.current) clearTimeout(restartTimeoutRef.current)
      restartTimeoutRef.current = undefined
      cleanup?.()
    }
  }, [checkForUpdates, receive, runAutomaticUpdateCheck])

  useEffect(() => {
    if (!tauriReady) return
    const delay = Math.max(0, nextAutomaticCheckAt - Date.now())
    const timeout = window.setTimeout(runAutomaticUpdateCheck, delay)
    return () => window.clearTimeout(timeout)
  }, [nextAutomaticCheckAt, runAutomaticUpdateCheck, tauriReady])

  const [notesOf, setNotesOf] = useState<UpdateStatus | null>(null)
  const line = tauriReady ? updateLine(update, mobile) : null

  // The first window of the new version says so, once. The strip store
  // outlives this component, so the line stays until it is dismissed.
  useEffect(() => {
    if (!tauriReady || isMobileApp()) return
    void takeUpdatedVersion().then((version) => {
      if (!version) return
      const { publish } = useProblemStripStore.getState()
      const dismiss = () => publish('updated', null)
      publish('updated', { severity: 'info', text: `Updated to OpenAgentd ${version}`, actions: [
        { label: 'Dismiss', quiet: true, run: dismiss },
        { label: "What's new", run: () => { dismiss(); setNotesOf({ status: 'up_to_date', version }) } },
      ] })
    }).catch(() => {})
  }, [tauriReady])

  // A desktop update ready to restart into goes to the chat's one strip
  // (ConnectionBanner); the busy lines and Android's offer stay here.
  const ready = line === 'ready' && !mobile
  const { version, missed, installs_on_quit: onQuit, notes } = status
  const publish = useProblemStripStore((s) => s.publish)
  useEffect(() => {
    if (!ready) {
      publish('update', null)
      return undefined
    }
    publish('update', waiting
      ? { severity: 'info', text: 'Restarts to update when agents finish', actions: [
          { label: 'Cancel', quiet: true, run: () => { moveIf({ type: 'cancelWait' }) } },
          { label: 'Restart now', run: () => { void installUpdate() } },
        ] }
      : {
          severity: missed ? 'warn' : 'info',
          text: missed ? `OpenAgentd ${version} wasn't installed` : `OpenAgentd ${version} is ready${onQuit ? '. It installs when you quit.' : ''}`,
          actions: [
            { label: "What's new", quiet: true, run: () => setNotesOf({ status: 'downloaded', version, notes }) },
            { label: 'Later', quiet: true, run: handleLater },
            working
              ? { label: 'Restart when agents finish', run: () => { moveIf({ type: 'wait' }) } }
              : { label: missed ? 'Try again' : onQuit ? 'Restart now' : 'Restart to update', run: () => { void installUpdate() } },
          ],
        })
    return () => publish('update', null)
  }, [ready, waiting, working, version, missed, onQuit, notes, publish, moveIf, installUpdate, handleLater])

  return (
    <>
    <AnimatePresence>
      {/* Its own notes cover it: the column sits above the page they dim. */}
      {line && !ready && !notesOf && (
        <m.aside
          key="update-notice"
          className="pointer-events-none flex w-full justify-end"
          aria-live="polite"
          {...noticePresence(reduced)}
        >
          {line === 'installing' && <NoticeLine busy text={mobile ? 'Opening the installer…' : 'Installing update…'} />}
          {line === 'downloading' && <NoticeLine busy text={downloadingText(status)} />}
          {line === 'available' && (
            <NoticeLine text={`OpenAgentd ${status.version} is available`}>
              <Button type="button" variant="quiet" size="xs" onClick={() => setNotesOf(status)}>What's new</Button>
              <Button type="button" variant="quiet" size="xs" onClick={handleLater}>Later</Button>
              <Button type="button" variant="primary" size="xs" onClick={() => void downloadUpdate()}>Download update</Button>
            </NoticeLine>
          )}
          {line === 'ready' && mobile && (waiting ? (
            <NoticeLine text="Restarts to update when agents finish">
              <Button type="button" variant="quiet" size="xs" onClick={() => moveIf({ type: 'cancelWait' })}>Cancel</Button>
              <Button type="button" variant="secondary" size="xs" onClick={() => void installUpdate()}>Restart now</Button>
            </NoticeLine>
          ) : (
            <NoticeLine text={`OpenAgentd ${status.version} is ready`}>
              <Button type="button" variant="quiet" size="xs" onClick={handleLater}>Later</Button>
              {/* Mobile agents run on the server, so installing interrupts nothing. */}
              <Button type="button" variant="primary" size="xs" onClick={() => void installUpdate()}>Install update</Button>
            </NoticeLine>
          ))}
        </m.aside>
      )}
    </AnimatePresence>
    {notesOf?.version && (
      <Suspense fallback={null}>
        <ReleaseNotesDialog version={notesOf.version} fallbackNotes={notesOf.notes} onClose={() => setNotesOf(null)} />
      </Suspense>
    )}
    </>
  )
}

function downloadingText(status: UpdateStatus): string {
  const done = formatMegabytes(status.downloaded_bytes)
  return status.total_bytes ? `Downloading update… ${done} of ${formatMegabytes(status.total_bytes)}` : `Downloading update… ${done}`
}

/** Whole megabytes, so a download's progress does not flicker by tenths. */
function formatMegabytes(bytes?: number | null): string {
  if (!bytes) return '0 MB'
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`
}
