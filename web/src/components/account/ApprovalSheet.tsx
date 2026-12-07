/**
 * ApprovalSheet — adding a device that signed in, on a device that approves
 * (the phone, or a computer that is a signer).
 *
 * Opening it starts the approval (`begin`), which waits for the other device
 * to show its code. Only with that code on screen can the person compare it
 * with the other screen: "Add" stays disabled until then. The sheet
 * shows the roles the device asked for; the person may turn one off, never
 * one on (the boxes for roles it did not ask for are disabled). Confirming
 * asks for Face ID or Touch ID where the device has it; "Don't match" rejects
 * the request and says what that may mean. Closing the sheet any other way
 * without confirming rejects the request too: an approval is never left half
 * open. A confirm or a reject in flight decides by itself, so Close waits for
 * it (``approval-sheet-state.ts``).
 */
import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'

import type { ApprovalView, Roles } from '@/api/cloud'
import {
  IDLE_SHEET,
  approvalSheetMachine,
  approvalView,
  closeRejects,
  isApprovalBusy,
  type ApprovalSheetEvent,
} from '@/components/account/approval-sheet-state'
import { RolesChoice } from '@/components/account/RolesChoice'
import { groupCode } from '@/components/settings/pages/remote-copy'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { outcomeHapticFeedback } from '@/lib/haptics'

interface Mutation<V, R = unknown> {
  mutate: (variables: V, options?: { onSuccess?: (data: R) => void; onError?: (error: Error) => void }) => void
  data?: R
  error: Error | null
  isPending: boolean
}

export interface ApprovalActions {
  begin: Mutation<string, ApprovalView>
  confirm: Mutation<{ enrollmentId: string; approver: boolean; roles: Roles }>
  reject: Mutation<string>
}

export function ApprovalSheet({
  enrollmentId,
  label,
  actions,
  onClose,
}: {
  enrollmentId: string
  /** "Linux · 9C02 E1B7 · VN · 1 min ago": the device, as the person sees it. */
  label: string
  actions: ApprovalActions
  onClose: () => void
}) {
  const { begin, confirm, reject } = actions
  /** The person's choices, once the requested roles are known. */
  const [roles, setRoles] = useState<Roles | null>(null)
  const [approver, setApprover] = useState<boolean | null>(null)
  // The machine sits in a ref so a handler (and strict mode's second effect
  // run) reads where it is now, not what the last render saw; the state
  // mirrors it for drawing.
  const sheet = useRef(IDLE_SHEET)
  const [state, setState] = useState(IDLE_SHEET)
  const move = (event: ApprovalSheetEvent) => {
    sheet.current = approvalSheetMachine.transition(sheet.current, event)
    setState(sheet.current)
  }
  const { mutate: startApproval } = begin

  // Once per sheet: the machine refuses a second start, so a strict-mode
  // remount does not begin a second approval. The other device's code moves
  // the machine from the request's own completion.
  useEffect(() => {
    if (!approvalSheetMachine.can(sheet.current, { type: 'start' })) return
    move({ type: 'start' })
    startApproval(enrollmentId, {
      onSuccess: (view) => {
        const event: ApprovalSheetEvent = { type: 'began', view }
        // Not a bug when the sheet already ended (rejected while it was out).
        if (approvalSheetMachine.can(sheet.current, event)) move(event)
      },
    })
  }, [startApproval, enrollmentId])

  const view = approvalView(state)
  const asked: Roles | null = view ? { server: view.server, client: view.client } : null
  const chosen = roles ?? asked
  // A device that opens sessions has someone at its screen: it approves too by default.
  const approves = approver ?? Boolean(asked?.client)
  const busy = isApprovalBusy(state)
  const rejected = state.kind === 'rejected'
  const failure = begin.error ?? confirm.error ?? reject.error

  // Face ID and the sheet closing by itself say little: a phone gives the
  // system's pattern for how adding the device ended.
  const refused = confirm.error
  useEffect(() => {
    if (refused) outcomeHapticFeedback('error')
  }, [refused])

  const close = () => {
    // A confirm (Face ID, Touch ID) or a reject in flight decides by itself:
    // the sheet stays until it lands, so a failed confirm can still be rejected.
    if (isApprovalBusy(sheet.current)) return
    if (closeRejects(sheet.current)) {
      move({ type: 'reject' })
      reject.mutate(enrollmentId)
    }
    onClose()
  }

  const dontMatch = () => {
    move({ type: 'reject' })
    reject.mutate(enrollmentId, {
      onSuccess: () => move({ type: 'rejected' }),
      onError: () => move({ type: 'rejectFailed' }),
    })
  }

  const codesMatch = () => {
    if (!chosen) return
    move({ type: 'confirm' })
    confirm.mutate({ enrollmentId, approver: approves, roles: chosen }, {
      onSuccess: () => {
        move({ type: 'confirmed' })
        outcomeHapticFeedback('success')
        onClose()
      },
      onError: () => move({ type: 'confirmFailed' }),
    })
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Add this device?</DialogTitle>
          {!rejected && <DialogDescription>{label}</DialogDescription>}
        </DialogHeader>
        <div className="mt-4 space-y-3 text-xs leading-relaxed text-(--color-text-2)">
          {rejected ? (
            <p role="status">Not added. Try again on the device you&apos;re adding.</p>
          ) : (
            <>
              {begin.isPending && (
                <p role="status" className="flex items-center gap-2">
                  <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                  Waiting for the other device…
                </p>
              )}
              {view && (
                <p>
                  Add it only if it shows the same matching code:{' '}
                  <strong className="font-mono text-base text-(--color-text)">{groupCode(view.code)}</strong>
                </p>
              )}
              {chosen && asked && (
                <RolesChoice value={chosen} allowed={asked} disabled={busy} onChange={setRoles} />
              )}
              {view && (
                <label className="flex items-center gap-2">
                  <Checkbox checked={approves} onCheckedChange={setApprover} disabled={busy} />
                  Can add devices
                </label>
              )}
              {failure && <Callout tone="error" role="alert">{failure.message}</Callout>}
            </>
          )}
        </div>
        <DialogFooter>
          {rejected ? (
            <Button variant="primary" onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="secondary" disabled={begin.isPending || busy} onClick={dontMatch}>
                Don&apos;t match
              </Button>
              <Button
                variant="primary"
                disabled={!view || busy || !chosen || (!chosen.server && !chosen.client)}
                onClick={codesMatch}
              >
                Add
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
