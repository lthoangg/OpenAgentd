/**
 * The account's computers as rows of the Server panel's one list.
 * Settings → Devices (desktop and phone) and the Server dialog (the status
 * bar's server button) draw them, so every list holds the same computers.
 */
import { AccountComputerRows, useAccountComputers } from '@/components/phone/AccountComputers'
import { startBundledAppBackend } from '@/lib/app-backend'
import { queryClient } from '@/lib/query-client'
import { queryKeys } from '@/queries/keys'
import { useSettingsStore } from '@/stores/useSettingsStore'

/**
 * The rows, or `null` for a guest. `active`: the list is on screen; the
 * account is asked nothing while it is not. `onOpened`: a computer was
 * opened in this window (close what showed the list).
 */
export function useAccountRows(
  active: boolean,
  onOpened: () => void,
  /** Remove and Let it add devices in a computer's Details, for an approver (Settings → Devices). */
  actions: { onRemove?: (deviceId: string) => Promise<unknown>; onMakeApprover?: (deviceId: string) => Promise<unknown> } = {},
) {
  const { computers, devices, connected, canOpen, builtinStopped, app, route, reloadApp } = useAccountComputers(active)
  const start = async () => {
    await startBundledAppBackend()
    await reloadApp()
    await queryClient.invalidateQueries({ queryKey: queryKeys.cloud.status() })
  }
  if (!active || (!builtinStopped && !connected)) return null
  return (
    <AccountComputerRows
      computers={computers}
      loaded={devices !== undefined}
      app={app}
      route={route}
      onOpenSessions={onOpened}
      builtinStopped={builtinStopped}
      onStartBuiltin={start}
      cannotOpen={!canOpen}
      onRenamed={reloadApp}
      onRemove={actions.onRemove}
      onMakeApprover={actions.onMakeApprover}
    />
  )
}

/** The desktop's name for it (the Server dialog). */
export const useDesktopAccountRows = useAccountRows

/** Settings closes once a computer is opened from its page. */
export const closeSettings = () => useSettingsStore.getState().closeSettings()
