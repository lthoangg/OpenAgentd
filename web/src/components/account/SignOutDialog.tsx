/**
 * Sign out of the account, on the computer and on the phone. While this
 * device is the only one that can add devices, signing out would leave
 * nobody who can: the dialog then leads with letting another device add
 * devices, and signs out only once the person says they keep the recovery
 * code ("Sign out anyway").
 */
import { useRef, useState } from 'react'

import { nextApprover, onlyApproverIsMe, type ListedDevice } from '@/components/account/DeviceRows'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { deviceLabel, deviceTitles, type ComputerNames } from '@/lib/app-backend'
import { HANDOVER_IDLE, handoverMachine, type HandoverEvent } from './handover-state'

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
  // Let it add devices (handover-state). A ref, so a second press in the
  // same frame finds it running; ``view`` mirrors it.
  const handover = useRef(HANDOVER_IDLE)
  const [view, setView] = useState(HANDOVER_IDLE)
  const move = (event: HandoverEvent) => {
    handover.current = handoverMachine.transition(handover.current, event)
    setView(handover.current)
  }
  const promoting = view.kind === 'promoting'
  const error = view.kind === 'failed' ? view.error : null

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
    if (handover.current.kind === 'promoting') return
    if (!value) {
      setKept(false)
      move({ type: 'close' })
    }
    onOpenChange(value)
  }
  const promote = async () => {
    if (!next || !onMakeApprover || !handoverMachine.can(handover.current, { type: 'promote' })) return
    move({ type: 'promote' })
    try {
      await onMakeApprover(next.device_id)
      move({ type: 'promoted' })
    } catch (e) {
      move({ type: 'failed', error: e instanceof Error ? e.message : String(e) })
    }
  }
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={close}
      title="Sign out of your account?"
      description={`This ${self} is the only device that can add devices. Once it signs out, no device can add one without your recovery code.`}
      confirmLabel="Sign out anyway"
      confirmDisabled={!kept || promoting}
      // A failure keeps the dialog open; the page shows it.
      onConfirm={onSignOut}
    >
      <div className="mt-4 space-y-3 text-xs leading-relaxed text-(--color-text-2)">
        {next && onMakeApprover && (
          <p>
            <Button variant="primary" size="sm" pending={promoting} onClick={() => { void promote() }}>
              <span>Let <bdi>{nextName}</bdi> add devices</span>
            </Button>
          </p>
        )}
        <label className="flex items-center gap-2">
          <Checkbox checked={kept} onCheckedChange={setKept} />
          I have my recovery code
        </label>
        {error && <Callout tone="error" role="alert">{error}</Callout>}
      </div>
    </ConfirmDialog>
  )
}
