/**
 * The account's computers as rows of the Server panel's one list.
 * Settings → Account devices (desktop and phone) and the Server dialog (the status
 * bar's server button) draw them, so every list holds the same computers.
 *
 * The dialog splits them (`useAccountRowParts`): the computer in use goes in
 * the list's "Connected to" card, the rest under "Account devices". Signed
 * out, that group holds one row that leads to Settings → Account devices.
 */
import type { ReactNode } from 'react'
import { AccountComputerRows, useAccountComputers } from '@/components/phone/AccountComputers'
import { Button } from '@/components/ui/button'
import { ROW_PAD, TEXT } from '@/components/ui/panel-tokens'
import { startBundledAppBackend } from '@/lib/app-backend'
import { queryClient } from '@/lib/query-client'
import { cn } from '@/lib/utils'
import { useDesktopCloudStatus } from '@/queries/cloud-light'
import { queryKeys } from '@/queries/keys'
import { useSettingsStore } from '@/stores/useSettingsStore'

/** The account's rows for one group of the list: the computer in use, or the others. */
export type AccountRowParts = (only?: 'in_use' | 'others') => ReactNode

type AccountActions = { onRemove?: (deviceId: string) => Promise<unknown>; onMakeApprover?: (deviceId: string) => Promise<unknown> }

/**
 * The rows by group, or `null` for a guest. `active`: the list is on
 * screen; the account is asked nothing while it is not. `onOpened`: a
 * computer was opened in this window (close what showed the list).
 * `openChats`: the computer in use offers Chats › (it goes back to the
 * chats) instead of Details.
 */
export function useAccountRowParts(active: boolean, onOpened: () => void, actions: AccountActions = {}, openChats = false): AccountRowParts | null {
  const { computers, devices, connected, canOpen, builtinStopped, app, route, reloadApp } = useAccountComputers(active)
  const start = async () => {
    await startBundledAppBackend()
    await reloadApp()
    await queryClient.invalidateQueries({ queryKey: queryKeys.cloud.status() })
  }
  if (!active || (!builtinStopped && !connected)) return null
  return (only) => (
    <AccountComputerRows
      computers={computers}
      loaded={devices !== undefined}
      app={app}
      route={route}
      onOpenSessions={onOpened}
      openChats={openChats}
      only={only}
      builtinStopped={builtinStopped}
      onStartBuiltin={start}
      cannotOpen={!canOpen}
      onRenamed={reloadApp}
      onRemove={actions.onRemove}
      onMakeApprover={actions.onMakeApprover}
    />
  )
}

/** All the rows in one run (Settings → Account devices), or `null` for a guest. */
export function useAccountRows(
  active: boolean,
  onOpened: () => void,
  /** Remove and Let it add devices in a computer's Details, for an approver (Settings → Account devices). */
  actions: AccountActions = {},
) {
  // The page is not over the chats: the computer in use goes back to them.
  const parts = useAccountRowParts(active, onOpened, actions, true)
  return parts ? parts() : null
}

/** Desktop, signed out of the account: whether to offer Sign in under "Account devices". */
export function useAccountSignedOut(active: boolean): boolean {
  return useDesktopCloudStatus(active).data?.state === 'guest'
}

/** The one row of "Account devices" while signed out: where to sign in. */
export function AccountSignInRow({ onOpen }: { onOpen: () => void }) {
  return (
    <div data-account-note="" className={cn(ROW_PAD, 'flex items-center gap-3')}>
      <p className={cn('min-w-0 flex-1', TEXT.hint)}>Sign in to reach your account's computers from anywhere.</p>
      <Button type="button" variant="secondary" size="sm" onClick={onOpen}>
        Sign in…
      </Button>
    </div>
  )
}

/** Settings closes once a computer is opened from its page. */
export const closeSettings = () => useSettingsStore.getState().closeSettings()
