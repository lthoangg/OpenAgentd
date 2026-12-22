/**
 * The account's computers, as rows of the one list of computers
 * (`AppBackendPanel`'s `accountRows`): the phone's Computers screen and the
 * desktop app's Settings → Account devices.
 *
 * One row per server of the account (spec 3.4: sessions open only on
 * devices with the server role; this device and clients left out). A
 * computer is its device, not an address: opening a row starts its link,
 * which reaches it directly on the home network or through the account's
 * relay and moves between the two by itself, with no reload. A computer
 * added by address is its own row, even when it is the same machine: the
 * two are listed together and never merged.
 *
 * A row is titled by the name the account keeps for the computer (an
 * older shell: the name it gave for itself once the app had been on it);
 * else by its system and key. The system, the key and the role are under
 * **Details** (a button, or the row's ⋯ on touch), where any computer is
 * also renamed: in the account, and on the computer itself over the
 * connection to it or its link, in the background.
 *
 * The phone's account lives in its shell; the desktop's in this computer's
 * own OpenAgentd (`api/cloud.ts` always calls that one). So on the desktop,
 * while that is stopped, there is nothing to list: a row says so and offers
 * Start. A desktop signed in without the client role cannot open other
 * computers, and a row says that instead of listing them. An account with
 * no other computer has one row that says how the first one is added.
 *
 * The line under a computer in use names the route its link is on: "On
 * your network" or "Through your account" (`cloud_link_route`, polled while
 * the screen is up). Otherwise it says what the account knows (online,
 * can't reach) and that the row is "from your account". A failed open
 * shows the error under the rows.
 *
 * The dot is the cloud's word on whether the computer holds its relay
 * connection (`online`; none when it could not say). It can be stale, so an
 * offline computer can still be tapped. The list refreshes every 30 s while
 * the screen is up and visible. A row is In use when the app is on its
 * bridge.
 *
 * `only` splits the rows for the list's groups: the computer in use goes in
 * its "Connected to" card (`in_use`), the rest under "Account devices"
 * (`others`, with the notes above). Each row has one action, Use (or, in
 * use, Chats › on the phone and Details elsewhere), and ⋯ with Details.
 *
 * `openOnly` (a phone that just joined): the account's one computer is
 * opened by itself, unless it is known to be offline. It is decided once,
 * on the first loaded list, so nothing opens by itself later.
 */
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { approverPromotionMachine, PROMOTION_IDLE, type ApproverPromotionEvent } from './approver-promotion-state'
import { computerRowsMachine, openingDevice, ROWS_IDLE, rowsError, type ComputerRowsEvent } from './computer-rows-state'
import { ChevronRight, Laptop } from 'lucide-react'

import { deviceLabel, isServer, type DeviceRow, type LinkRoute } from '@/api/phone-cloud'
import { ServerRow } from '@/components/AppBackendPanel'
import { ComputerGroup, ServerRowsSkeleton } from '@/components/computers/ComputersList'
import { ComputerDetailsDialog, deviceFacts } from '@/components/computers/ComputerDetails'
import { ServerUpdateOnRow } from '@/components/settings/ServerUpdate'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { ICON_SIZE_INLINE, ROW_PAD } from '@/components/ui/panel-tokens'
import { useTouchFirst } from '@/hooks/use-touch-first'
import {
  BUILTIN_STOPPED_COMPUTERS,
  CANNOT_OPEN_COMPUTERS,
  computerLine,
  type AccountComputer,
} from '@/lib/account-computers'
import type { AppBackendStatus } from '@/lib/app-backend'
import { connectAccountComputer, currentBackendOrigin, reloadForBackendSwitch } from '@/lib/backend-switch'
import { NAME_NEEDS_UPDATE, renameAccountDevice, serverInUseKeepsName } from '@/lib/computer-rename'
import { isDesktopShell } from '@/lib/desktop-shell'
import { cn } from '@/lib/utils'

export {
  ACCOUNT_COMPUTERS_REFRESH_MS,
  LINK_ROUTE_REFRESH_MS,
  BUILTIN_STOPPED_COMPUTERS,
  CANNOT_OPEN_COMPUTERS,
  useAccountComputers,
  type AccountComputer,
} from '@/lib/account-computers'

/**
 * The row's line in the one list of computers: what the account knows
 * (connected, can't reach), and that the row is from the account. The route of
 * the computer in use ("On your network", "Through your account") stands alone.
 */
function fromAccount(line: string): string {
  if (line === 'Your account') return 'From your account'
  if (line === 'Connected' || line === "Can't reach") return `${line} \u00b7 from your account`
  return line
}

function computerHealth(device: DeviceRow): 'online' | 'offline' | null {
  if (device.online === true) return 'online'
  if (device.online === false) return 'offline'
  return null
}

export function AccountComputerRows({
  computers: allComputers,
  loaded,
  app,
  route,
  onOpenSessions,
  openChats = false,
  openOnly = false,
  only,
  builtinStopped = false,
  onStartBuiltin,
  cannotOpen = false,
  onRenamed,
  onRemove,
  onMakeApprover,
}: {
  computers: AccountComputer[]
  /** The account's devices have loaded (else an empty list says nothing yet). */
  loaded: boolean
  app: AppBackendStatus | null
  /** The route of the link to the computer in use. */
  route: LinkRoute
  /** Back to the Sessions of the server in use; absent while no server is connected. */
  onOpenSessions?: () => void
  /** The row in use offers Chats › (the phone's Computers screen); elsewhere Details. */
  openChats?: boolean
  /** Opens the account's only computer once the list is in (a phone that just joined). */
  openOnly?: boolean
  /** Only the computer in use (`in_use`), or all the others with the notes (`others`); all when unset. */
  only?: 'in_use' | 'others'
  /** Desktop: the built-in server, which holds the account, is stopped. */
  builtinStopped?: boolean
  /** Desktop: starts the built-in server (without switching to it). */
  onStartBuiltin?: () => Promise<void>
  /** Desktop: signed in without the client role, so it cannot open others. */
  cannotOpen?: boolean
  /** A computer was renamed: the host reads the app's status again. */
  onRenamed?: () => void | Promise<void>
  /** Removes a computer from the account; absent where this device may not (Settings → Account devices, an approver). */
  onRemove?: (deviceId: string) => Promise<unknown>
  /** Lets a computer add devices too; absent where this device may not. */
  onMakeApprover?: (deviceId: string) => Promise<unknown>
}) {
  const touch = useTouchFirst()
  // Starting the built-in server or opening a computer (computer-rows-state).
  // A ref, so a second press in the same frame finds the first running;
  // ``rowsView`` mirrors it for drawing.
  const rowsAction = useRef(ROWS_IDLE)
  const [rowsView, setRowsView] = useState(ROWS_IDLE)
  const moveRows = (event: ComputerRowsEvent) => {
    rowsAction.current = computerRowsMachine.transition(rowsAction.current, event)
    setRowsView(rowsAction.current)
  }
  const opening = openingDevice(rowsView)
  const error = rowsError(rowsView)
  const starting = rowsView.kind === 'starting'
  // Details stays on its computer while the dialog closes.
  const [detailsId, setDetailsId] = useState<string | null>(null)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [removing, setRemoving] = useState<AccountComputer | null>(null)
  // Let it add devices, in Details (approver-promotion-state), held as above.
  const promotion = useRef(PROMOTION_IDLE)
  const [promotionView, setPromotionView] = useState(PROMOTION_IDLE)
  const movePromotion = (event: ApproverPromotionEvent) => {
    promotion.current = approverPromotionMachine.transition(promotion.current, event)
    setPromotionView(promotion.current)
  }
  const promoting = promotionView.kind === 'promoting'
  const actionError = promotionView.kind === 'failed' ? promotionView.error : null
  const onExternal = app?.mode === 'external' || Boolean(app?.external)
  const isInUse = (computer: AccountComputer) =>
    Boolean(onOpenSessions) && onExternal && app?.account_device?.device_id === computer.device.device_id
  const computers = only === 'in_use' ? allComputers.filter(isInUse)
    : only === 'others' ? allComputers.filter((computer) => !isInUse(computer))
    : allComputers

  const open = async (computer: AccountComputer) => {
    const deviceId = computer.device.device_id
    if (!computerRowsMachine.can(rowsAction.current, { type: 'open', deviceId })) return
    moveRows({ type: 'open', deviceId })
    const result = await connectAccountComputer({
      deviceId,
      label: computer.label,
      currentBaseUrl: currentBackendOrigin(app),
    })
    if (!result.ok) {
      // Back on the switching screen: the list is as it was, free to pick another.
      moveRows(result.cancelled ? { type: 'open_cancelled' } : { type: 'failed', error: result.error })
      return
    }
    moveRows({ type: 'opened' })
    if (result.reload) reloadForBackendSwitch()
    // The same server, answering again: go on to its Sessions.
    else onOpenSessions?.()
  }

  // ``open`` is new every render; the ref keeps this to one decision.
  const openOnlyDecided = useRef(false)
  useEffect(() => {
    if (!openOnly || only === 'in_use' || !loaded || app === null || openOnlyDecided.current) return
    openOnlyDecided.current = true
    if (allComputers.length === 1 && computers.length === 1 && computers[0].device.online !== false) void open(computers[0])
  })

  if (only === 'in_use' && computers.length === 0) return null
  // In the list's groups: the one in use in its outlined card, the rest under "Account devices".
  const group = (node: ReactNode) => only === 'in_use'
    ? <ComputerGroup id="connected" title="Connected to" current>{node}</ComputerGroup>
    : only === 'others' ? <ComputerGroup id="account" title="Account devices" note="Signed in">{node}</ComputerGroup>
    : node
  if (builtinStopped && only !== 'in_use') {
    const start = async () => {
      if (!onStartBuiltin || !computerRowsMachine.can(rowsAction.current, { type: 'start' })) return
      moveRows({ type: 'start' })
      try {
        await onStartBuiltin()
        moveRows({ type: 'started' })
      } catch (err) {
        moveRows({ type: 'failed', error: err instanceof Error ? err.message : String(err) })
      }
    }
    const stopped = (
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-xs leading-relaxed text-(--color-text-2)">{BUILTIN_STOPPED_COMPUTERS}</p>
        {onStartBuiltin ? (
          <Button type="button" variant="secondary" size="sm" onClick={() => { void start() }} disabled={starting}>
            Start
          </Button>
        ) : null}
      </div>
    )
    return group(
      <div data-account-note="" className={cn(ROW_PAD, 'space-y-2')}>
        {stopped}
        {error && <p role="alert" className="text-xs text-(--color-error)">{error}</p>}
      </div>,
    )
  }
  if (cannotOpen && only !== 'in_use') {
    return group(
      <div data-account-note="" className={ROW_PAD}>
        <p className="text-xs leading-relaxed text-(--color-text-2)">{CANNOT_OPEN_COMPUTERS}</p>
      </div>,
    )
  }
  if (computers.length === 0) {
    // The account's only computer is the one in use: nothing more to list.
    if (only === 'others' && allComputers.length > 0) return null
    // The account's computers on their way: their rows' shape, not a gap
    // that fills in later.
    if (!loaded) return group(<ServerRowsSkeleton label="Loading your account's computers" />)
    // Signed in with no computer yet: one row says how the first one gets here.
    return group(
      <div data-account-note="">
        <EmptyState
          compact
          icon={Laptop}
          title="No computers in your account yet"
          body={isDesktopShell()
            ? 'On another computer, open OpenAgentd, go to Settings → Account devices and sign in.'
            : 'On your computer, open OpenAgentd, go to Settings → Account devices and sign in. This phone then asks you to approve it.'}
          className={ROW_PAD}
        />
      </div>,
    )
  }

  const showDetails = (computer: AccountComputer) => {
    setDetailsId(computer.device.device_id)
    setDetailsOpen(true)
  }
  const detailed = computers.find((computer) => computer.device.device_id === detailsId) ?? null
  // The computer in use is renamed over the connection to it, any other over its link.
  const detailedOnBridge = detailed !== null && onExternal && app?.account_device?.device_id === detailed.device.device_id
  // The account's name for it; an older shell keeps none, then what the computer called itself.
  const detailedName = detailed
    ? (detailed.device.name !== undefined ? detailed.device.name : app?.computer_names?.[detailed.device.device_id]) ?? null
    : null
  const rows = (
    <>
        {computers.map((computer) => {
          // In use while the app is on its bridge; the link under it picks
          // the route.
          const onBridge = app?.account_device?.device_id === computer.device.device_id
          const inUse = isInUse(computer)
          const idle = opening === null
          const details = { id: 'details', label: 'Details', afterClose: true, run: () => showDetails(computer) }
          return (
            <Fragment key={computer.device.device_id}>
            <ServerRow
              kind="account"
              health={computerHealth(computer.device)}
              title={computer.label}
              subtitle={fromAccount(computerLine(computer, onBridge, route))}
              inUse={inUse}
              current={inUse}
              onOpen={touch && idle ? (inUse ? onOpenSessions : () => { void open(computer) }) : undefined}
              more={inUse && !openChats ? undefined : [details]}
            >
              {inUse ? (
                openChats ? (
                  <Button type="button" variant="secondary" size="sm" aria-label={`Open sessions on ${computer.label}`} onClick={onOpenSessions} data-open-in-use="">
                    Sessions
                    <ChevronRight size={ICON_SIZE_INLINE} aria-hidden="true" />
                  </Button>
                ) : (
                  <Button type="button" variant="secondary" size="sm" aria-label={`Details of ${computer.label}`} onClick={() => showDetails(computer)}>
                    Details
                  </Button>
                )
              ) : (
                <Button type="button" variant="secondary" size="sm" aria-label={`Use ${computer.label}`} onClick={() => { void open(computer) }} disabled={!idle}>
                  Use
                </Button>
              )}
            </ServerRow>
            {inUse ? <ServerUpdateOnRow /> : null}
            </Fragment>
          )
        })}
    </>
  )
  return (
    <>
      {group(
        <>
          {rows}
          {error ? <p role="alert" className={cn(ROW_PAD, 'text-xs text-(--color-error)')}>{error}</p> : null}
        </>,
      )}
      <ComputerDetailsDialog
        open={detailsOpen && detailed !== null}
        onOpenChange={setDetailsOpen}
        title={detailed?.label ?? ''}
        name={detailedName}
        facts={detailed ? deviceFacts({
          kind: detailed.device.kind,
          fingerprint: detailed.device.fingerprint,
          signer: detailed.device.signer,
          server: isServer(detailed.device),
          client: detailed.device.client ?? false,
        }) : []}
        rename={detailed && (detailed.device.name !== undefined || !detailedOnBridge || serverInUseKeepsName()) ? {
          name: detailedName ?? '',
          save: async (name) => {
            await renameAccountDevice(app, { ...detailed.device, me: false, server: true }, name)
            await onRenamed?.()
          },
        } : null}
        renameHint={NAME_NEEDS_UPDATE}
      >
        {detailed && (onRemove || (onMakeApprover && !detailed.device.signer)) ? (
          <div className="space-y-2">
            {actionError ? <p role="alert" className="text-xs text-(--color-error)">{actionError}</p> : null}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {onMakeApprover && !detailed.device.signer ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={promoting}
                  onClick={() => {
                    if (!approverPromotionMachine.can(promotion.current, { type: 'promote' })) return
                    movePromotion({ type: 'promote' })
                    onMakeApprover(detailed.device.device_id)
                      .then(
                        () => movePromotion({ type: 'promoted' }),
                        (err: unknown) => movePromotion({ type: 'failed', error: `Couldn't let it add devices: ${err instanceof Error ? err.message : String(err)}. Try again.` }),
                      )
                  }}
                >
                  {promoting ? 'Letting it add devices…' : 'Let it add devices'}
                </Button>
              ) : null}
              {onRemove ? (
                <Button type="button" variant="danger" size="sm" onClick={() => { setDetailsOpen(false); setRemoving(detailed) }}>
                  Remove…
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </ComputerDetailsDialog>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => { if (!next) setRemoving(null) }}
        title="Remove this device?"
        description={(
          <>
            {/* The key, in full: a name is only what the device is called. */}
            {removing && <span className="mb-1 block font-mono text-(--color-text)">{deviceLabel(removing.device)}</span>}
            <span>It stops reaching your devices through your account.</span>
          </>
        )}
        confirmLabel="Remove device"
        onConfirm={() => (removing && onRemove ? onRemove(removing.device.device_id).catch(() => undefined) : undefined)}
      />
    </>
  )
}
