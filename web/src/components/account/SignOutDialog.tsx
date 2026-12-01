/**
 * Sign out of the account, on the computer and on the phone. While this
 * device is the only one that can add devices, signing out would leave
 * nobody who can: the dialog then leads with letting another device add
 * devices, and signs out only once the person says they keep the recovery
 * code ("Sign out anyway").
 */
import { useState } from 'react'

import { nextApprover, onlyApproverIsMe, type ListedDevice } from '@/components/account/DeviceRows'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { deviceLabel, deviceTitles, type ComputerNames } from '@/lib/app-backend'

export const SIGN_OUT_BODY = 'This device stops being reachable through your account. Local sessions and settings stay.'

export function SignOutDialog({ open, onOpenChange, devices, names, self, onMakeApprover, onSignOut }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  devices: ListedDevice[] | undefined
  names?: ComputerNames | null
  /** What this device is, in a sentence: "computer", "phone". */
  self: string
  /** Lets another device add devices; absent where this one may not change the account. */
  onMakeApprover?: (deviceId: string) => Promise<unknown>
  onSignOut: () => Promise<unknown>
}) {
  const [kept, setKept] = useState(false)
  const [promoting, setPromoting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (!onlyApproverIsMe(devices)) {
    return (
      <ConfirmDialog
        open={open}
        onOpenChange={onOpenChange}
        title="Sign out of your account?"
        description={SIGN_OUT_BODY}
        confirmLabel="Sign out"
        onConfirm={() => onSignOut().catch(() => undefined)}
      />
    )
  }

  const next = nextApprover(devices ?? [])
  const nextName = next ? deviceTitles(devices ?? [], names).get(next.device_id) ?? deviceLabel(next) : null
  const close = (value: boolean) => {
    if (busy || promoting) return
    if (!value) {
      setKept(false)
      setError(null)
    }
    onOpenChange(value)
  }
  const promote = async () => {
    if (!next || !onMakeApprover) return
    setPromoting(true)
    setError(null)
    try {
      await onMakeApprover(next.device_id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setPromoting(false)
    }
  }
  const signOut = async () => {
    setBusy(true)
    try {
      await onSignOut()
      onOpenChange(false)
    } catch {
      // The page shows the failure.
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent size="sm" showCloseButton={false} alert={false}>
        <DialogHeader>
          <DialogTitle>Sign out of your account?</DialogTitle>
          <DialogDescription>
            This {self} is the only device that can add devices. Once it signs out, no device can add one
            without your recovery code.
          </DialogDescription>
        </DialogHeader>
        <div className="mt-4 space-y-3 text-xs leading-relaxed text-(--color-text-2)">
          {next && onMakeApprover && (
            <p>
              <Button variant="primary" size="sm" disabled={promoting || busy} onClick={() => { void promote() }}>
                <span>Let <bdi>{nextName}</bdi> add devices</span>
              </Button>
            </p>
          )}
          <label className="flex items-center gap-2">
            <Checkbox checked={kept} onCheckedChange={setKept} disabled={busy} />
            I have my recovery code
          </label>
          {error && <Callout tone="error" role="alert">{error}</Callout>}
        </div>
        <DialogFooter>
          <Button variant="default" disabled={busy} onClick={() => close(false)}>Cancel</Button>
          <Button variant="danger" disabled={!kept || busy || promoting} onClick={() => { void signOut() }}>Sign out anyway</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
