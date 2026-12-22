/**
 * ServersScreen — the phone's bottom level: Computers → Sessions → a chat.
 *
 * The list of computers, as Settings → Local servers and Account devices list them
 * (``AppBackendPanel``, so connecting, keys and editing live in one place),
 * in groups: Connected to, Local servers, Account devices; under a large
 * "Computers" title and its one line, which hand over to the bar's small
 * title as they scroll away. The row in use offers **Chats ›**, which pushes its
 * session list back over this screen; a tap on another switches the app to
 * it (the "Switching to…" screen, then its Sessions).
 *
 * ``active``: the screen is on top, or one swipe away under Sessions. The
 * panel loads the list and pings each address every time it turns true, so
 * a swipe back reveals the real list with fresh states.
 *
 * Pulling the list down reloads it and pings every computer again.
 *
 * A phone that just joined from its first screen opens the account's
 * computer by itself when there is only one (`AccountComputerRows`' `openOnly`).
 *
 * Under the list: the phone's account (`AccountSection`, there before any
 * computer answers, so a phone can sign in and approve devices first). At
 * the bottom, **Add by address** and one **Scan QR code**, which reads both
 * an account invitation and a computer's connect code (`useScanAnyCode`).
 * The two buttons step aside while the keyboard is up, so they don't ride
 * above it over the form being typed in.
 *
 * A computer's sign-in code scanned before this phone can approve devices
 * is held in memory (`account-flow-state`) while the Account sheet signs the phone
 * in; once it is connected and approves devices, Add this computer opens
 * with it. It is dropped when the sign-in is cancelled, when the sheet is
 * closed before signing in, or when the phone joins without approving.
 * The code's own 10 minutes still apply: Add this computer says so.
 *
 * Last, in the phone app signed in to an account, **Copy diagnostics**
 * (`ConnectionDiagnosticsRow`): the shell's last connection events, for a
 * problem report.
 *
 * It is the phone's only picker of a computer: the connection banner, the
 * chip on Sessions and a scanned connect link open it
 * (``useServersScreenStore``), and before any computer answers the app
 * shows it in place of the loading screen.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from 'react'

import { AppBackendPanel, type AppBackendPanelControl, type AppBackendPrefill } from '@/components/AppBackendPanel'
import { COMPUTERS_LINE_TOUCH, ComputerGroup, ServerRowsSkeleton } from '@/components/computers/ComputersList'
import { Plus, QrCode } from 'lucide-react'
import { AccountComputerRows, useAccountComputers } from '@/components/phone/AccountComputers'
import { AccountSection } from '@/components/phone/AccountSection'
import { AccountSheet } from '@/components/phone/AccountSheet'
import { ConnectionDiagnosticsRow } from '@/components/phone/ConnectionDiagnostics'
import { PhoneLargeTitle, PhoneNavBar } from '@/components/phone/PhoneNavBar'
import { PullToRefresh } from '@/components/phone/PullToRefresh'
import { QrScanOverlay } from '@/components/phone/QrScanOverlay'
import { useScanAnyCode } from '@/components/phone/useScanAnyCode'
import { AddScannedSheet } from '@/components/phone/AddScannedSheet'
import { CANT_ADD_DEVICES, welcomeTitle } from '@/components/settings/pages/remote-copy'
import { useCantAddMessage } from '@/components/phone/useCantAddMessage'
import { PhoneAccountContent } from '@/components/settings/pages/settings.remote.phone'
import { Button } from '@/components/ui/button'
import { useAppStatusWithNames } from '@/lib/account-computers'
import { Callout } from '@/components/ui/callout'
import { ErrorDetails } from '@/components/ui/error-details'
import { cancelQrScan, canScanQr } from '@/lib/qr-scan'
import { isPhoneCloudShell } from '@/api/phone-cloud'
import { usePhoneCloudStatus } from '@/queries/phone-cloud'
import { useLargeTitleCollapse } from '@/components/Sidebar/useLargeTitleCollapse'
import { useKeyboardOpen } from '@/hooks/use-keyboard-open'
import { takeServersPrefill, useServersScreenStore } from '@/stores/useServersScreenStore'
import { ACCOUNT_CLOSED, accountFlowMachine, accountSheetOpen, pendingAddLink, type AccountFlowEvent } from './account-flow-state'
import { NO_WELCOME, welcomeEvent, welcomeStep } from './welcome-state'

/** What the Account sheet says while a scanned device waits for this phone to sign in. */
export const ADD_AFTER_SIGN_IN = 'Sign in on this phone. Then it adds the device you scanned.'
export const JOINED_WITHOUT_APPROVING = CANT_ADD_DEVICES
/** The first screen's way to the Computers screen: a computer added by address or on the local network. */
export const LOCAL_NETWORK_INSTEAD = 'Connect on the local network instead'
/** On the Computers screen, once a new device got into the account from its first screen. */
export const ALL_SET = "You're all set. Your computers are below."

/** States where a new device is still on its way into an account (its first screen stays up). */
const ON_THE_WAY = new Set(['guest', 'signing_in', 'scanned', 'confirming', 'joining', 'invited', 'recovery'])


export function ServersScreen({ active, onOpenSessions }: {
  active: boolean
  /** Back up to the Sessions of the server in use; absent before any server answers. */
  onOpenSessions?: () => void
}) {
  const { barRef, titleRef, onScroll } = useLargeTitleCollapse(false)
  const keyboardOpen = useKeyboardOpen()
  const panel = useRef<AppBackendPanelControl>(null)
  // The Account sheet and what it waits for (account-flow-state). A ref, so
  // the account's changes are read against the flow as it is now; ``flow``
  // mirrors it for drawing.
  const accountFlow = useRef(ACCOUNT_CLOSED)
  const [flow, setFlow] = useState(ACCOUNT_CLOSED)
  const move = useCallback((event: AccountFlowEvent) => {
    accountFlow.current = accountFlowMachine.transition(accountFlow.current, event)
    setFlow(accountFlow.current)
  }, [])
  const pendingAdd = pendingAddLink(flow)
  const [addComputer, setAddComputer] = useState<string | null>(null)
  const [addError, setAddError] = useState<string | null>(null)
  // "Can't add devices", with who can (named once the list is in).
  const cantAdd = useCantAddMessage()
  const { computers, devices, connected, app, route, refresh: refreshComputers } = useAccountComputers(active)
  // A connect link's address and key, kept while the screen is up.
  const pending = useServersScreenStore((state) => state.prefill)
  const [prefill, setPrefill] = useState<AppBackendPrefill | null>(null)
  useEffect(() => {
    if (pending) setPrefill(takeServersPrefill())
  }, [pending])
  const accountStatus = usePhoneCloudStatus().data
  const accountState = accountStatus?.state
  const signer = accountStatus?.state === 'connected' && accountStatus.signer
  // The account's state as a scan is made: past guest already, or not.
  const leftGuest = accountState !== undefined && accountState !== 'guest'
  /** The scanned computer, now that this phone is in the account: Add this computer, or why not. */
  const addScanned = (link: string, approves: boolean) => {
    if (approves) setAddComputer(link)
    else setAddError(JOINED_WITHOUT_APPROVING)
  }
  const scanner = useScanAnyCode({
    onConnect: setPrefill,
    onAddComputer: setAddComputer,
    onAddAfterSignIn: (link) => {
      setAddError(null)
      // Already in the account: nothing to sign in to first.
      if (accountState === 'connected') addScanned(link, Boolean(signer))
      else move({ type: 'scan_add', link, leftGuest })
    },
    // A scanned invitation: the sheet shows the Joining step, and once the
    // other device adds this phone it closes onto the account's computers.
    onJoining: () => move({ type: 'scan_invite', leftGuest: accountState !== 'guest' }),
  })
  // A new device (no account, no computer saved by address) opens on the
  // setup's Sign in and Scan QR code; "Connect on the local network
  // instead" shows this screen.
  const appStatus = useAppStatusWithNames()
  const [otherWays, setOtherWays] = useState(false)
  const supported = !(accountStatus?.state === 'guest' && !accountStatus.supported)
  const welcome = isPhoneCloudShell() && supported && !otherWays && !pendingAdd && !prefill && appStatus !== null
    && appStatus.servers.length === 0 && accountState !== undefined && ON_THE_WAY.has(accountState)
  // Joined from the first screen: one line says where the computers are.
  const [firstScreen, sendFirstScreen] = useReducer(welcomeStep, NO_WELCOME)
  const firstScreenMove = welcomeEvent(firstScreen, welcome, accountState === 'connected')
  if (firstScreenMove) sendFirstScreen(firstScreenMove)
  const allSet = firstScreen.kind === 'all_set'
  // The account's changes move the sheet: a join closes it, a cancelled
  // sign-in drops the scanned computer, and once this phone is connected
  // the scanned computer is added (or it says why not).
  useEffect(() => {
    if (!accountState) return
    const waiting = pendingAddLink(accountFlow.current)
    move({ type: 'account', state: accountState })
    if (waiting !== null && accountState === 'connected') addScanned(waiting, Boolean(signer))
    // Only a change of the account moves the flow (``addScanned`` only sets state).
  }, [accountState, signer, move])
  const closeAccount = () => move({ type: 'close', guest: accountState === 'guest' })
  const scan = canScanQr() ? () => { void scanner.scan() } : undefined
  const scanError = scanner.error && (
    <Callout tone="error" role="alert">
      {scanner.error}
      <ErrorDetails of={scanner.detailOf} error={scanner.detail} />
    </Callout>
  )
  const viewfinder = scanner.scanning && (
    <QrScanOverlay
      onCancel={() => { void cancelQrScan() }}
      hint={welcome ? 'Scan the QR code your computer shows under Add a device.' : undefined}
    />
  )
  if (welcome) {
    return (
      <div data-servers-screen="" data-new-device-screen="" className="flex h-full w-full min-w-0 flex-col bg-(--bg-page)">
        <header className="mobile-safe-header shrink-0 bg-(--bg-page)" />
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-safe">
          <div className="mx-auto max-w-md space-y-6 py-4">
            <PhoneLargeTitle wrap className="px-0">{welcomeTitle()}</PhoneLargeTitle>
            {scanError}
            <PhoneAccountContent onScan={scan} large />
            <div className="flex justify-center">
              <Button variant="link" size="sm" onClick={() => setOtherWays(true)}>{LOCAL_NETWORK_INSTEAD}</Button>
            </div>
          </div>
        </div>
        {viewfinder}
      </div>
    )
  }
  return (
    <div data-servers-screen="" className="flex h-full w-full min-w-0 flex-col bg-(--bg-page)">
      <PhoneNavBar ref={barRef} data-servers-bar="" largeTitle title="Computers" />
      <PullToRefresh
        data-servers-scroller=""
        className="min-h-0 flex-1 overflow-x-hidden pb-safe"
        onScroll={onScroll}
        onRefresh={async () => { await Promise.all([panel.current?.refresh(), refreshComputers()]) }}
      >
        <div className="pb-3">
          <PhoneLargeTitle titleRef={titleRef}>Computers</PhoneLargeTitle>
          <p data-computers-line="" className="px-4 text-xs text-(--color-text-muted)">{COMPUTERS_LINE_TOUCH}</p>
        </div>
        <div className="space-y-8 px-4 pb-6">
          {allSet && connected && <Callout tone="success" role="status">{ALL_SET}</Callout>}
          {scanError}
          {addError && !scanner.error && <Callout tone="error" role="alert">{addError === JOINED_WITHOUT_APPROVING ? cantAdd : addError}</Callout>}
          <AppBackendPanel
            active={active}
            prefill={prefill}
            untitled
            accountRows={(only) => connected
              ? <AccountComputerRows computers={computers} loaded={devices !== undefined} app={app} route={route} onOpenSessions={onOpenSessions} openChats openOnly={allSet} only={only} onRenamed={refreshComputers} />
              // The account's state not known yet: its computers' place is held.
              : only === 'others' && accountState === undefined && isPhoneCloudShell() ? (
                <ComputerGroup id="account" title="Account devices">
                  <ServerRowsSkeleton label="Loading your account's computers" />
                </ComputerGroup>
              ) : null}
            addPlacement="host"
            onOpenInUse={onOpenSessions}
            controlRef={panel}
            onScanQr={scan}
          />
          <AccountSection active={active && !accountSheetOpen(flow)} devices={devices} onOpen={() => move({ type: 'open' })} />
          {connected && isPhoneCloudShell() && <ConnectionDiagnosticsRow />}
        </div>
      </PullToRefresh>
      {/* Where the thumb rests: add a computer by its address, or scan its code. */}
      {!keyboardOpen && <div data-computers-actions="" className="flex shrink-0 gap-2 border-t border-(--color-border-subtle) bg-(--bg-page) px-4 pt-2.5 pb-safe">
        <Button type="button" variant="secondary" size="lg" className="min-w-0 flex-1" onClick={(event) => panel.current?.openAdd(event.currentTarget)}>
          <Plus aria-hidden="true" />
          Add by address
        </Button>
        {scan ? (
          <Button type="button" variant="secondary" size="lg" className="min-w-0 flex-1" onClick={scan} disabled={scanner.scanning}>
            <QrCode aria-hidden="true" />
            Scan QR code
          </Button>
        ) : null}
      </div>}
      <AccountSheet
        open={accountSheetOpen(flow)}
        onClose={closeAccount}
        note={pendingAdd ? ADD_AFTER_SIGN_IN : null}
        // The camera opens over the Computers screen: the sheet makes way.
        onScan={scan && (() => { closeAccount(); scan() })}
      />
      {addComputer && <AddScannedSheet link={addComputer} onClose={() => setAddComputer(null)} />}
      {viewfinder}
    </div>
  )
}
