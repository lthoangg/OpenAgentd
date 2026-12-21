// size-ceiling: 839 — move the list's actions (use, save, remove) into a hook of their own
/**
 * AppBackendPanel — choose which computer's OpenAgentd this app talks to.
 *
 * One panel, three hosts: Settings → Local servers renders it as a page,
 * `AppBackendDialog` wraps it for the places that need it before or outside
 * Settings (the loading screen, the footer health dot, a scanned connect
 * link), and the phone's Computers screen shows it as its list. All
 * connection logic lives here; the hosts only provide chrome.
 *
 * Three groups: **Connected to**, an outlined card with the one computer the
 * app talks to (a connected one that is not in the list too); **Local
 * servers**, this computer (the OpenAgentd inside the desktop app) and the
 * ones added by address; **Account devices** (`accountRows`, drawn by the
 * host, split by `AccountRowParts`).
 *
 * A row has one action: **Use** (or **Start and use** for this computer
 * while stopped); the one in use has **Details**, or **Chats ›** where the
 * host can go back to its chats (``onOpenInUse``, the phone). ⋯ holds
 * Details, Edit and Remove. Details holds the name and address, Stop for
 * this computer and the background watch switch. Edit opens the form right
 * under the row, saved in place without switching. **Add by address** (at
 * the end of Local servers, or the host's own button: ``addPlacement``)
 * opens the form for a new one; its one button, Connect, tests the address
 * and key, then saves it and switches to it. No form opens by itself,
 * except for a scanned connect link.
 *
 * A row carries a name and one status line, never an address: a computer
 * added by address is titled by the name you gave it, else by the name it
 * gave for itself, and by its address only when the app knows neither.
 * On touch a tap on a row's name uses it.
 */
import { Fragment, useEffect, useImperativeHandle, useReducer, useRef, useState, type ReactNode, type Ref } from 'react'
import { ChevronRight, Plus, QrCode } from 'lucide-react'
import { cancelQrScan, canScanQr, scanQrCode } from '@/lib/qr-scan'
import { QrScanOverlay } from '@/components/phone/QrScanOverlay'
import { parseConnectLink } from '@/lib/connect-link'
import { pickReachableUrl } from '@/hooks/useConnectLink'

import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { ComputerDetailsDialog } from '@/components/computers/ComputerDetails'
import { ServerUpdateOnRow } from '@/components/settings/ServerUpdate'
import { Callout } from '@/components/ui/callout'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useIsPhone } from '@/hooks/use-is-phone'
import { ICON_SIZE_INLINE, ROW_PAD, TEXT } from '@/components/ui/panel-tokens'
import { ComputerGroup, ServerRowsSkeleton } from '@/components/computers/ComputersList'
import type { AccountRowParts } from '@/components/DesktopAccountRows'
import { isDesktopShell } from '@/lib/desktop-shell'
import { useTouchFirst } from '@/hooks/use-touch-first'
import { checkServerAuth, pingServer } from '@/lib/server-probe'
import { cn } from '@/lib/utils'
import { NAME_NEEDS_UPDATE, RENAME_ON_ITSELF, renameComputerInUse, serverInUseKeepsName } from '@/lib/computer-rename'

import { apiBaseUrl, setApiBaseUrl } from '@/api/base-url'
import { getStoredAccessKey, setStoredAccessKey } from '@/api/auth'
import {
  connectBundledBackend,
  connectExternalBackend,
  connectionFailureMessage,
  currentBackendOrigin,
  normalizeServerBaseUrl,
  refreshBackendQueries,
  reloadForBackendSwitch,
  validateServerUrl } from '@/lib/backend-switch'
import {
  BUILT_IN_NAME_KEY,
  getAppBackendStatus,
  getServerWatchStates,
  removeAppBackendServer,
  saveAppBackendServer,
  savedServerTitle,
  setAppBackendServerEnabled,
  stopBundledAppBackend,
  type SavedAppServer,
  type AppBackendStatus,
  type ServerWatchState } from '@/lib/app-backend'
import { useAppStatusWithNames } from '@/lib/account-computers'
import { ServerForm, ServerFormSheet } from '@/components/servers/ServerForm'
import { ServerRow, healthWord, type Health } from '@/components/servers/ServerRow'
import { FORM_CLOSED, NO_VALUES, formTargetOf, serverFormStep, type ServerFormTarget } from '@/components/servers/server-form-state'
import {
  PANEL_LOADING,
  isPanelLoaded,
  isPanelLocked,
  isPanelScanning,
  panelActionId,
  panelRev,
  panelStatus,
  serverPanelMachine,
  type PanelOp,
  type ServerPanelEvent } from '@/components/servers/server-panel-state'

// The phone's account rows draw with it.
export { ServerRow }

// Without a shell to ask (a browser) nothing was saved: the page's own server is the one row.
const NO_SERVERS: SavedAppServer[] = []

/** How often the background connection states refresh while the panel is open. */
const WATCH_POLL_MS = 3000

/**
 * The server the app is connected to when it is not in the saved list
 * (normalized), else null. An account bridge is not one: its computer has a
 * row of its own, from the account.
 */
function unlistedConnectedUrl(status: AppBackendStatus | null, servers: SavedAppServer[]): string | null {
  if (!status || !(status.mode === 'external' || status.external)) return null
  if (status.account_device) return null
  const url = normalizeServerBaseUrl(status.base_url)
  return servers.some((server) => normalizeServerBaseUrl(server.base_url) === url) ? null : url
}

/**
 * The line under a computer added by address while the desktop watches it in
 * the background; `null` when it is not watched (the row then says whether
 * it answers, like any other).
 */
function watchNote(state: ServerWatchState | undefined): { text: string; tone: 'ok' | 'warn' | 'error' | 'muted' } | null {
  switch (state) {
    case 'connected': return { text: 'Watching', tone: 'ok' }
    case 'connecting': return { text: 'Connecting…', tone: 'muted' }
    case 'reconnecting': return { text: "Reconnecting · can't reach it", tone: 'warn' }
    case 'key_rejected': return { text: 'Access key rejected · change it in Details', tone: 'error' }
    default: return null
  }
}

/** Server details from a scanned `openagentd://connect` link. */
export interface AppBackendPrefill {
  baseUrl: string
  accessKey: string
}

interface AppBackendPanelProps {
  /** Loads status and probes servers when it turns true (dialog open, page shown). */
  active: boolean
  /** Fill the form and test it; the user still confirms with Connect. */
  prefill?: AppBackendPrefill | null
  /** The account's computers: by group (`useAccountRowParts`), or one node drawn after "Local servers". */
  accountRows?: ReactNode | AccountRowParts
  /** Kept for the hosts' calls: the list's groups carry their own labels. */
  untitled?: boolean
  /** "Add by address" and Scan QR code: at the end of "Local servers", or the host's own (`controlRef.openAdd`). */
  addPlacement?: 'inline' | 'host'
  /** The phone's Computers screen: the row in use offers Chats ›, back to its chats. */
  onOpenInUse?: () => void
  /** Lets a host reload the list (the phone's pull to refresh). */
  controlRef?: Ref<AppBackendPanelControl>
  /**
   * The phone's Computers screen scans with one scanner for both kinds of
   * code (an account invitation, or a connect code it hands back as
   * `prefill`): Scan QR code calls this instead of the panel's own.
   */
  onScanQr?: () => void
}

export interface AppBackendPanelControl {
  /** Reload the servers and ping each one; settles when every ping has. */
  refresh: () => Promise<void>
  /** Opens the add form at the end of "Local servers"; focus goes back to `opener` when it closes. */
  openAdd: (opener?: HTMLElement | null) => void
}

export function AppBackendPanel({ active, prefill = null, accountRows = null, addPlacement = 'inline', onOpenInUse, controlRef, onScanQr }: AppBackendPanelProps) {
  // The list's own life (``server-panel-state.ts``): not loaded until the
  // shell has answered once (a phone with no server would flash the browser
  // build's placeholder rows), then idle or running one action. The machine
  // lives in a ref, so an async flow reads the state as it is and not as it
  // was when it was rendered; ``panelView`` mirrors it for drawing and is
  // written only by ``sendPanel``.
  const serverPanel = useRef(PANEL_LOADING)
  const [panelView, setPanelView] = useState(PANEL_LOADING)
  const sendPanel = (event: ServerPanelEvent) => {
    serverPanel.current = serverPanelMachine.transition(serverPanel.current, event)
    setPanelView(serverPanel.current)
  }
  const status = panelStatus(panelView)
  const loaded = isPanelLoaded(panelView)
  const pending = isPanelLocked(panelView)
  const qrScanning = isPanelScanning(panelView)
  /** Takes the list a read returned, unless an action's newer status overtook it; the list as it stands. */
  const landList = (reply: AppBackendStatus | null, startedAt: number): AppBackendStatus | null => {
    sendPanel({ type: 'loaded', status: reply, rev: startedAt })
    return panelStatus(serverPanel.current)
  }
  /**
   * Starts an action, or says no: only one runs at a time, and the machine
   * decides, so a second click that lands before the buttons repaint is
   * refused too. The id is the action's own; it ends with it.
   */
  const startAction = (event: Extract<ServerPanelEvent, { type: 'begin' | 'scan' }>): number | null => {
    if (!serverPanelMachine.can(serverPanel.current, event)) return null
    sendPanel(event)
    return panelActionId(serverPanel.current)
  }
  /** Runs ``run`` as the one action; ``commit`` ends it early with the status it made. Undefined when refused. */
  async function runAction<T>(op: PanelOp, run: (commit: (next: AppBackendStatus | null) => void) => Promise<T>): Promise<T | undefined> {
    const id = startAction({ type: 'begin', op })
    if (id === null) return undefined
    try {
      return await run((next) => sendPanel({ type: 'commit', id, status: next }))
    } finally {
      sendPanel({ type: 'settle', id })
    }
  }
  // The names the app remembers, kept current while the list is shown: one
  // read after this list loaded (a server just added) reaches its row.
  const names = useAppStatusWithNames()?.computer_names ?? status?.computer_names
  const [confirm, setConfirm] = useState<{ kind: 'stop' } | { kind: 'remove'; baseUrl: string; label: string } | null>(null)
  // The open form: adding a computer (at the end of the list, from "Add a
  // computer by address"), or editing one (right under its row, from Edit in
  // its Details). One at a time; neither opens by itself, except for a
  // scanned link. Its fields and checks live in it (``server-form-state.ts``).
  const [formState, sendForm] = useReducer(serverFormStep, FORM_CLOSED)
  const form = formTargetOf(formState)
  const { baseUrl, serverName, accessKey } = formState.kind === 'open' ? formState.values : NO_VALUES
  const original = formState.kind === 'open' ? formState.original : null
  const testedBaseUrl = formState.kind === 'open' ? formState.tested : null
  const formError = formState.kind === 'open' ? formState.error : null
  const scanned = formState.kind === 'open' && formState.scanned
  const setFormError = (error: string | null) => sendForm({ type: 'error', error })
  const closeFormNow = () => sendForm({ type: 'close' })
  // Touch: a tap on a row's name uses it too; ⋯ (or a long press) holds the rest.
  const touch = useTouchFirst()
  const phone = useIsPhone() // adds a computer in a form sheet (ServerFormSheet)
  // Details of this computer, of a connected one that is not in the list, or
  // of one added by address (its normalized address); it stays on its
  // computer while the dialog closes.
  const [details, setDetails] = useState<'builtin' | 'unlisted' | { saved: string }>('builtin')
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [serverHealth, setServerHealth] = useState<Record<string, Health>>({})
  /** A list action that failed (Use, Start, Stop, Remove, Enabled). */
  const [listError, setListError] = useState<string | null>(null)
  const [watchStates, setWatchStates] = useState<Record<string, ServerWatchState>>({})
  const watchable = isDesktopShell() && status?.supports_bundled !== false
  // Where focus goes back to when a form closes: Add, or the row's Details.
  const addButtonRef = useRef<HTMLButtonElement>(null)
  // The host's own "Add by address" (its footer), when it opened the add form.
  const hostOpener = useRef<HTMLElement | null>(null)
  const detailsButtonRefs = useRef(new Map<string, HTMLButtonElement>())

  // The desktop shell watches enabled servers in the background; show how that goes.
  useEffect(() => {
    if (!active || !watchable) return
    let cancelled = false
    const load = () => {
      void getServerWatchStates().then((next) => {
        if (!cancelled) setWatchStates(next)
      })
    }
    load()
    const timer = setInterval(load, WATCH_POLL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [active, watchable])

  useEffect(() => {
    if (!active) return
    let cancelled = false
    const startedAt = panelRev(serverPanel.current)
    void getAppBackendStatus().then((read) => {
      if (cancelled) return
      const next = landList(read, startedAt)
      setListError(null)
      // A scanned link opens the add form, filled in and tested; otherwise no form is open.
      if (prefill) fillForm({ kind: 'add' }, prefill.baseUrl, hostnameOf(prefill.baseUrl), prefill.accessKey, { scanned: true })
      else sendForm({ type: 'close' })
      const servers = next?.servers ?? NO_SERVERS
      // The connected server is checked too, saved or not.
      const unlisted = unlistedConnectedUrl(next, servers)
      const toCheck = [...servers.map((server) => normalizeServerBaseUrl(server.base_url)), ...(unlisted ? [unlisted] : [])]
      setServerHealth(Object.fromEntries(toCheck.map((url) => [url, 'checking'])))
      for (const normalized of toCheck) {
        void pingServer(normalized).then((online) => {
          if (cancelled) return
          setServerHealth((prev) => ({ ...prev, [normalized]: online ? 'online' : 'offline' }))
        })
      }
      if (prefill) void testConnection(prefill.baseUrl, prefill.accessKey)
    })
    return () => { cancelled = true }
  }, [active, prefill])

  useImperativeHandle(controlRef, () => ({
    async refresh() {
      const startedAt = panelRev(serverPanel.current)
      const next = landList(await getAppBackendStatus(), startedAt)
      setListError(null)
      const servers = next?.servers ?? NO_SERVERS
      const unlisted = unlistedConnectedUrl(next, servers)
      const toCheck = [...servers.map((server) => normalizeServerBaseUrl(server.base_url)), ...(unlisted ? [unlisted] : [])]
      setServerHealth(Object.fromEntries(toCheck.map((url) => [url, 'checking'])))
      await Promise.all(toCheck.map(async (normalized) => {
        const online = await pingServer(normalized)
        setServerHealth((prev) => ({ ...prev, [normalized]: online ? 'online' : 'offline' }))
      }))
    },
    openAdd(opener) {
      hostOpener.current = opener ?? null
      openAdd()
    },
  }), [])

  function fillForm(
    target: ServerFormTarget,
    nextBaseUrl: string,
    nextName: string,
    nextKey: string,
    extra: { scanned?: boolean; original?: { baseUrl: string; accessKey: string } } = {},
  ) {
    sendForm({ type: 'open', target, values: { baseUrl: nextBaseUrl, serverName: nextName, accessKey: nextKey }, ...extra })
  }

  /** "Add a computer by address": the empty form at the end of the list. */
  function openAdd() {
    fillForm({ kind: 'add' }, '', '', '')
  }

  /** Edit, from a row's Details: its address, key and name in a form right under the row. */
  function openEdit(server: SavedAppServer, inUse: boolean) {
    const normalized = normalizeServerBaseUrl(server.base_url)
    const label = savedServerTitle(server, names)
    fillForm({ kind: 'edit', baseUrl: normalized, label, inUse }, normalized, server.name ?? '', '', { original: { baseUrl: normalized, accessKey: '' } })
    void getStoredAccessKey(normalized).then((storedKey) => {
      sendForm({ type: 'keyLoaded', baseUrl: normalized, accessKey: storedKey ?? '' })
    })
  }

  function closeForm() {
    const target = form
    closeFormNow()
    // After the render: the add form stands where its button goes back.
    requestAnimationFrame(() => {
      const opener = target?.kind === 'edit' ? detailsButtonRefs.current.get(target.baseUrl) : addButtonRef.current ?? hostOpener.current
      opener?.focus()
    })
  }

  /**
   * Scan QR code: the camera reads the desktop's connect code and this
   * list's own add form opens, filled in and tested. Nothing connects until
   * Connect.
   */
  async function scanConnectCode() {
    setListError(null)
    const id = startAction({ type: 'scan' })
    if (id === null) return
    const outcome = await scanQrCode().finally(() => sendPanel({ type: 'settle', id }))
    if (outcome.kind === 'denied') {
      setListError('Camera access is off. Turn it on for OpenAgentd in Settings to scan a code.')
    } else if (outcome.kind === 'scanned') {
      const link = parseConnectLink(outcome.text)
      if (!link) {
        setListError('That QR code is not an OpenAgentd connect code. Scan the one under Local network on your computer (Settings → Local servers).')
        return
      }
      const url = await pickReachableUrl(link.urls)
      fillForm({ kind: 'add' }, url, hostnameOf(url), link.key, { scanned: true })
      void testConnection(url, link.key)
    }
  }

  /** Switches the app to a computer, inside the action that runs it (``commit`` hands over the new status). */
  async function connectStep(
    nextBaseUrl: string,
    nextName: string,
    typedKey: string,
    onError: (error: string) => void,
    commit: (next: AppBackendStatus | null) => void,
  ) {
    setListError(null)
    setFormError(null)
    const result = await connectExternalBackend({
      baseUrl: nextBaseUrl,
      name: nextName,
      persist: true,
      accessKey: typedKey,
      currentBaseUrl: currentBackendOrigin(panelStatus(serverPanel.current)),
      onHealth: (target, online) => setServerHealth((prev) => ({ ...prev, [target]: online ? 'online' : 'offline' })),
    })
    if (!result.ok) {
      // Back on the switching screen: nothing to say, the list is as it was.
      if (!result.cancelled) onError(result.error)
      return false
    }
    commit(result.status)
    if (result.reload) reloadForBackendSwitch()
    return true
  }

  /** Use, on a listed computer: the one action of that click. */
  async function switchToServer(nextBaseUrl: string, nextName: string) {
    await runAction('use', (commit) => connectStep(nextBaseUrl, nextName, '', setListError, commit))
  }

  /** Checks the address answers and takes the key; says why in the form when it does not. */
  async function testStep(rawBaseUrl: string, rawAccessKey: string): Promise<boolean> {
    const target = normalizeServerBaseUrl(rawBaseUrl)
    const validationError = validateServerUrl(target)
    if (validationError) {
      setFormError(validationError)
      return false
    }
    setFormError(null)
    try {
      const online = await pingServer(target)
      setServerHealth((prev) => ({ ...prev, [target]: online ? 'online' : 'offline' }))
      if (!online) {
        setFormError(connectionFailureMessage(target))
        return false
      }
      const keyForTest = rawAccessKey.trim() || await getStoredAccessKey(target) || ''
      const authorized = await checkServerAuth(target, keyForTest)
      if (!authorized) {
        setFormError('The access key is wrong or missing.')
        return false
      }
      if (rawAccessKey.trim()) await setStoredAccessKey(rawAccessKey, target)
      sendForm({ type: 'tested', baseUrl: target })
      return true
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
      return false
    }
  }

  /** The test as an action of its own (a scanned or linked computer); the form's Connect and Save run it inside theirs. */
  async function testConnection(rawBaseUrl: string = baseUrl, rawAccessKey: string = accessKey): Promise<boolean> {
    return (await runAction('test', () => testStep(rawBaseUrl, rawAccessKey))) ?? false
  }

  async function connectBundled() {
    await runAction('use', async (commit) => {
      setListError(null)
      const result = await connectBundledBackend(currentBackendOrigin(panelStatus(serverPanel.current)))
      if (!result.ok) {
        if (!result.cancelled) setListError(result.error)
        return
      }
      commit(result.status)
      if (result.reload) reloadForBackendSwitch()
    })
  }

  async function stopBundled() {
    await runConnectionSwitch(() => stopBundledAppBackend())
  }

  /** The add form's Connect: test the address and key, then store it and switch the app to it. */
  async function saveAndConnect() {
    await runAction('connect', async (commit) => {
      const target = normalizeServerBaseUrl(baseUrl)
      if (testedBaseUrl !== target && !await testStep(baseUrl, accessKey)) return
      if (await connectStep(target, serverName, accessKey, setFormError, commit)) closeFormNow()
    })
  }

  /**
   * The edit form's Save: the entry is updated where it is, without
   * switching to it. A new address or key is tested first; a rename is
   * not. The computer in use follows its new address.
   */
  async function saveEdit() {
    if (form?.kind !== 'edit') return
    const edited = form
    await runAction('save', async (commit) => {
      const target = normalizeServerBaseUrl(baseUrl)
      const moved = target !== edited.baseUrl
      const keyChanged = accessKey.trim() !== (original?.accessKey ?? '').trim()
      if ((moved || keyChanged) && testedBaseUrl !== target && !await testStep(baseUrl, accessKey)) return
      if (moved && edited.inUse) {
        // The app talks to it: switch to the new address, then drop the old one.
        if (!await connectStep(target, serverName, accessKey, setFormError, commit)) return
        await removeAppBackendServer(edited.baseUrl).catch(() => undefined)
        closeFormNow()
        return
      }
      setFormError(null)
      try {
        let next = await saveAppBackendServer(target, serverName)
        if (moved) next = await removeAppBackendServer(edited.baseUrl)
        commit(next)
        closeForm()
      } catch (err) {
        setFormError(err instanceof Error ? err.message : String(err))
      }
    })
  }

  async function toggleEnabled(server: SavedAppServer, enabled: boolean) {
    await runAction('enable', async (commit) => {
      setListError(null)
      try {
        commit(await setAppBackendServerEnabled(normalizeServerBaseUrl(server.base_url), enabled))
        setWatchStates(await getServerWatchStates())
      } catch (err) {
        setListError(err instanceof Error ? err.message : String(err))
      }
    })
  }

  async function removeServer(baseUrl: string) {
    await runAction('remove', async (commit) => {
      setListError(null)
      try {
        const next = await removeAppBackendServer(baseUrl)
        if (next.base_url) setApiBaseUrl(next.base_url)
        await refreshBackendQueries()
        commit(next)
        setServerHealth((prev) => {
          const { [baseUrl]: _removed, ...rest } = prev
          return rest
        })
        if (form?.kind === 'edit' && form.baseUrl === normalizeServerBaseUrl(baseUrl)) closeFormNow()
      } catch (err) {
        setListError(err instanceof Error ? err.message : String(err))
      }
    })
  }

  async function runConnectionSwitch(
    action: () => Promise<void>,
  ): Promise<AppBackendStatus | null> {
    return (await runAction('stop', async (commit) => {
      setListError(null)
      try {
        await action()
        const next = await getAppBackendStatus()
        if (next?.base_url) setApiBaseUrl(next.base_url)
        await refreshBackendQueries()
        commit(next)
        return next
      } catch (err) {
        setListError(err instanceof Error ? err.message : String(err))
        return null
      }
    })) ?? null
  }

  const servers = loaded ? status?.servers ?? NO_SERVERS : []
  // Browser builds have no shell status and a relative `/api` base: show the page origin.
  const currentUrl = status?.base_url || apiBaseUrl().replace(/\/api$/, '') || window.location.origin
  const onExternal = status?.mode === 'external' || Boolean(status?.external)
  // A connected server that is not in the saved list still gets a row. Without
  // shell status (a browser) the one server is the page's own.
  const unlistedUrl = !loaded ? null : status ? unlistedConnectedUrl(status, servers) : normalizeServerBaseUrl(currentUrl)
  const onBuiltin = status !== null && !status.external
  const builtinName = names?.[BUILT_IN_NAME_KEY] ?? null
  const unlistedName = unlistedUrl ? names?.[unlistedUrl] ?? null : null
  const unlistedTitle = unlistedName ?? unlistedUrl ?? ''
  const showDetails = (which: 'builtin' | 'unlisted' | { saved: string }) => {
    setDetails(which)
    setDetailsOpen(true)
  }
  // The computer added by address that Details is on, if it is still listed.
  const detailsSaved = typeof details === 'object'
    ? servers.find((server) => normalizeServerBaseUrl(server.base_url) === details.saved) ?? null
    : null
  const detailsSavedUrl = detailsSaved ? normalizeServerBaseUrl(detailsSaved.base_url) : null
  const detailsSavedActive = detailsSavedUrl !== null && onExternal && normalizeServerBaseUrl(currentUrl) === detailsSavedUrl
  const detailsSavedLabel = detailsSaved ? savedServerTitle(detailsSaved, names) : ''
  // The name lives on the computer: only the one the app is on is renamed.
  const detailsInUse = details === 'unlisted' || (details === 'builtin' && onBuiltin)
  const tested = testedBaseUrl !== null && testedBaseUrl === normalizeServerBaseUrl(baseUrl)
  const editTarget = form?.kind === 'edit' ? form : null

  const serverForm = (target: ServerFormTarget, sheet = false) => (
    <ServerForm
      sheet={sheet}
      mode={target.kind}
      label={target.kind === 'edit' ? target.label : null}
      baseUrl={baseUrl}
      accessKey={accessKey}
      serverName={serverName}
      onBaseUrlChange={(value) => sendForm({ type: 'input', field: 'baseUrl', value })}
      onAccessKeyChange={(value) => sendForm({ type: 'input', field: 'accessKey', value })}
      onServerNameChange={(value) => sendForm({ type: 'input', field: 'serverName', value })}
      error={formError}
      tested={tested}
      pending={pending}
      onSave={() => void (target.kind === 'add' ? saveAndConnect() : saveEdit())}
      onCancel={closeForm}
    />
  )

  // The one action of the computer in use: its chats when the host can go
  // back to them (the phone's Computers screen), else its Details.
  const inUseAction = (label: string, onDetails: (() => void) | null) => onOpenInUse ? (
    <Button type="button" variant="secondary" size="sm" aria-label={`Open sessions on ${label}`} onClick={onOpenInUse} data-open-in-use="">
      Sessions
      <ChevronRight size={ICON_SIZE_INLINE} aria-hidden="true" />
    </Button>
  ) : onDetails ? (
    <Button type="button" variant="secondary" size="sm" aria-label={`Details of ${label}`} onClick={onDetails}>
      Details
    </Button>
  ) : null

  const builtinInUse = status !== null && !status.external
  // Only a desktop shell that answered can start this computer's server: a
  // plain browser (no status) and the phone (no bundled server) list no row.
  const builtinRow = loaded && status !== null && status.supports_bundled !== false ? (
    <ServerRow
      key="builtin"
      kind="this"
      health={status?.sidecar_running ? 'online' : 'stopped'}
      title="This computer"
      subtitle={`${status?.sidecar_running ? 'Running' : 'Stopped'} · runs inside this app`}
      inUse={builtinInUse}
      current={builtinInUse}
      onOpen={touch && !pending && status?.sidecar_running ? (status.external ? () => { void connectBundled() } : onOpenInUse) : undefined}
      more={(onBuiltin || builtinName || status?.sidecar_running) && !(builtinInUse && !onOpenInUse)
        ? [{ id: 'details', label: 'Details', afterClose: true, run: () => showDetails('builtin') }]
        : undefined}
    >
      {builtinInUse ? inUseAction('this computer', () => showDetails('builtin')) : status?.sidecar_running ? (
        <Button type="button" variant="secondary" size="sm" aria-label="Use this computer" onClick={() => { void connectBundled() }} disabled={pending}>
          Use
        </Button>
      ) : (
        // Stopped: Use also starts it, and says so.
        <Button type="button" variant="secondary" size="sm" aria-label={touch ? 'Start and use' : undefined} onClick={() => { void connectBundled() }} disabled={pending}>
          {touch ? 'Start' : 'Start and use'}
        </Button>
      )}
    </ServerRow>
  ) : null

  const unlistedRows = unlistedUrl ? (
    <Fragment key="unlisted">
      <ServerRow
        kind="address"
        health={status ? serverHealth[unlistedUrl] : 'online'}
        title={status ? unlistedTitle : 'This server'}
        mono={Boolean(status) && !unlistedName}
        subtitle={status ? 'Not saved in this list' : unlistedUrl}
        inUse
        current
        onOpen={touch ? onOpenInUse : undefined}
        more={onOpenInUse && status ? [{ id: 'details', label: 'Details', afterClose: true, run: () => showDetails('unlisted') }] : undefined}
      >
        {inUseAction(status ? unlistedTitle : 'This server', status ? () => showDetails('unlisted') : null)}
      </ServerRow>
      <ServerUpdateOnRow />
    </Fragment>
  ) : null

  const connectedRows: ReactNode[] = []
  const localRows: ReactNode[] = []
  if (builtinRow) (builtinInUse ? connectedRows : localRows).push(builtinRow)
  if (unlistedRows) connectedRows.push(unlistedRows)
  for (const server of servers) {
    const normalizedServerUrl = normalizeServerBaseUrl(server.base_url)
    const active = onExternal && normalizeServerBaseUrl(currentUrl) === normalizedServerUrl
    const label = savedServerTitle(server, names)
    const note = watchable ? watchNote(watchStates[normalizedServerUrl]) : null
    const editing = editTarget?.baseUrl === normalizedServerUrl
    const health = serverHealth[normalizedServerUrl] ?? serverHealth[server.base_url]
    const details = () => showDetails({ saved: normalizedServerUrl })
    const row = (
      <Fragment key={server.base_url}>
        <ServerRow
          kind="address"
          health={health}
          title={label}
          // One status line: the background connection where the desktop watches it.
          subtitle={note ? undefined : healthWord(health)}
          mono={label === server.base_url}
          note={note}
          origin="added by address"
          inUse={active}
          current={active}
          onOpen={touch && !pending ? (active ? onOpenInUse : () => { void switchToServer(normalizedServerUrl, server.name ?? '') }) : undefined}
          more={[
            ...(active && !onOpenInUse ? [] : [{ id: 'details', label: 'Details', afterClose: true, run: details }]),
            { id: 'edit', label: 'Edit', disabled: pending, afterClose: true, run: () => (editing ? closeForm() : openEdit(server, active)) },
            { id: 'remove', label: 'Remove…', danger: true, separatorBefore: true, disabled: pending, run: () => setConfirm({ kind: 'remove', baseUrl: server.base_url, label }) },
          ]}
        >
          {active ? inUseAction(label, details) : (
            <Button
              ref={(node) => {
                if (node) detailsButtonRefs.current.set(normalizedServerUrl, node)
                else detailsButtonRefs.current.delete(normalizedServerUrl)
              }}
              type="button"
              variant="secondary"
              size="sm"
              aria-label={`Use ${label}`}
              onClick={() => { void switchToServer(normalizedServerUrl, server.name ?? '') }}
              disabled={pending}
            >
              Use
            </Button>
          )}
        </ServerRow>
        {active ? <ServerUpdateOnRow /> : null}
        {editing && editTarget ? serverForm(editTarget) : null}
      </Fragment>
    )
    ;(active ? connectedRows : localRows).push(row)
  }

  // Until the list lands only Scan QR code shows, held: a form opened now
  // would be dropped by the first read.
  const addRow = form?.kind === 'add' ? (phone ? null : serverForm(form)) : addPlacement === 'host' ? null : (
    <div key="add" className={cn(ROW_PAD, 'flex flex-wrap items-center gap-1')}>
      {loaded ? (
        <Button ref={addButtonRef} type="button" variant="quiet" size="sm" onClick={openAdd} disabled={pending}>
          <Plus size={ICON_SIZE_INLINE} aria-hidden="true" />
          Add by address
        </Button>
      ) : null}
      {canScanQr() && (
        <Button type="button" variant="quiet" size="sm" onClick={() => { if (onScanQr) onScanQr(); else void scanConnectCode() }} disabled={pending || (!loaded && !onScanQr)}>
          <QrCode size={ICON_SIZE_INLINE} aria-hidden="true" />
          Scan QR code
        </Button>
      )}
    </div>
  )
  const accountParts = typeof accountRows === 'function' ? accountRows : null
  const accountNode = typeof accountRows === 'function' ? null : accountRows

  return (
    <div className="space-y-5">
      {scanned ? (
        <Callout tone="info" role="status">
          Scanned from another device. Check the address, then connect.
        </Callout>
      ) : null}

      {/* Until the shell answers: rows shaped like the list (Rulebook 10),
          which then lands in one go instead of a group at a time. The
          "Local servers" group stays mounted across, so Scan QR code is
          the same button before and after. */}
      {!loaded ? null : connectedRows.length > 0 ? (
        <ComputerGroup id="connected" title="Connected to" current>{connectedRows}</ComputerGroup>
      ) : accountParts ? accountParts('in_use') : null}
      {/* Empty once loaded, with Add by address drawn by the host: no group. */}
      {(!loaded || localRows.length > 0 || addRow) && (
        <ComputerGroup id="local" title="Local servers" note="This computer and ones added by address">
          {loaded ? localRows : <ServerRowsSkeleton />}
          {loaded || canScanQr() ? addRow : null}
        </ComputerGroup>
      )}
      {!loaded ? null : accountParts ? accountParts('others') : accountNode}
      {listError ? (
        <Callout tone="error" role="alert">{listError}</Callout>
      ) : null}

      {qrScanning && <QrScanOverlay onCancel={() => { void cancelQrScan() }} />}

      <ComputerDetailsDialog
        open={detailsOpen && (typeof details !== 'object' || detailsSaved !== null)}
        onOpenChange={setDetailsOpen}
        title={details === 'builtin' ? 'This computer' : details === 'unlisted' ? unlistedTitle : detailsSavedLabel}
        name={details === 'builtin' ? builtinName : details === 'unlisted' ? unlistedName : detailsSavedUrl ? names?.[detailsSavedUrl] ?? detailsSaved?.name ?? null : null}
        facts={detailsSavedUrl
          ? [{ label: 'Address', value: detailsSavedUrl, mono: true }]
          : detailsInUse ? [{ label: 'Address', value: normalizeServerBaseUrl(currentUrl), mono: true }] : []}
        rename={detailsInUse && serverInUseKeepsName() ? {
          name: (details === 'builtin' ? builtinName : unlistedName) ?? '',
          save: async (name) => {
            const next = await renameComputerInUse(status, name)
            if (next) landList(next, panelRev(serverPanel.current))
          },
        } : null}
        renameHint={detailsSaved ? undefined : detailsInUse ? NAME_NEEDS_UPDATE : RENAME_ON_ITSELF}
      >
        {details === 'builtin' && status?.sidecar_running ? (
          <div className="flex justify-end">
            <Button type="button" variant="danger" size="sm" onClick={() => { setDetailsOpen(false); setConfirm({ kind: 'stop' }) }} disabled={pending}>
              Stop…
            </Button>
          </div>
        ) : null}
        {detailsSaved && detailsSavedUrl ? (
          <>
            {watchable ? (
              <label className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className={cn('block', TEXT.label)}>Watch in the background</span>
                  <span className={cn('block', TEXT.hint)}>The notch follows its agents while you use another computer.</span>
                </span>
                <Switch
                  checked={detailsSaved.enabled === true}
                  onCheckedChange={(next) => { void toggleEnabled(detailsSaved, next) }}
                  disabled={pending}
                  aria-label={`Watch ${detailsSavedLabel} in the background`}
                />
              </label>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => { setDetailsOpen(false); setConfirm({ kind: 'remove', baseUrl: detailsSaved.base_url, label: detailsSavedLabel }) }}
                disabled={pending}
              >
                Remove…
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => { setDetailsOpen(false); openEdit(detailsSaved, detailsSavedActive) }} disabled={pending}>
                Edit
              </Button>
            </div>
          </>
        ) : null}
      </ComputerDetailsDialog>

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => { if (!open) setConfirm(null) }}
        title={confirm?.kind === 'stop' ? 'Stop OpenAgentd on this computer?' : `Remove ${confirm?.kind === 'remove' ? confirm.label : 'it'}?`}
        description={confirm?.kind === 'stop'
          ? 'Running agents stop, and this app disconnects until you start it again or use another computer.'
          : 'It leaves this list. The computer itself keeps running.'}
        confirmLabel={confirm?.kind === 'stop' ? 'Stop server' : 'Remove computer'}
        onConfirm={async () => {
          if (confirm?.kind === 'stop') await stopBundled()
          else if (confirm?.kind === 'remove') await removeServer(confirm.baseUrl)
        }}
      />
      <ServerFormSheet onClose={closeForm}>{phone && form?.kind === 'add' ? serverForm(form, true) : null}</ServerFormSheet>
    </div>
  )
}

function hostnameOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname
  } catch {
    return ''
  }
}
