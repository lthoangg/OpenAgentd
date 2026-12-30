/**
 * While this computer approves devices for the account, asks its server
 * every few seconds whether a device signed in and waits (spec 4.5). A new request shows a
 * system notification with fixed text ("A device wants to join your
 * account", no device named) when the window is in the background, and a
 * line in the notices column; **Review device** opens the approval sheet,
 * which still needs the 6-digit code. **Later** hides the line; the request
 * stays under Settings → Account devices. Desktop shell only.
 */
import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, m } from 'framer-motion'

import { isForbidden } from '@/api/client/_shared'
import { pendingLabel } from '@/api/phone-cloud'
import { DesktopApprovalSheet } from '@/components/account/DesktopApprovalSheet'
import {
  NOT_WATCHING,
  approvalWatchMachine,
  freshRows,
  isAsking,
  promptRow,
  reviewRow,
  type ApprovalWatchEvent,
} from '@/components/account/approval-watch-state'
import { NoticeLine } from '@/components/NoticeLine'
import { Button } from '@/components/ui/button'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { sendDesktopNotification } from '@/lib/desktop-notifications'
import { noticePresence } from '@/lib/motion'
import { useCloudPendingQuery, useCloudStatusQuery } from '@/queries/cloud'

export const APPROVAL_TEXT = 'A device wants to join your account'

export function DesktopApprovalWatcher() {
  const reduced = useReducedMotion() ?? false
  const status = useCloudStatusQuery().data
  const signer = status?.state === 'connected' && status.signer
  // The machine sits in a ref so an effect that runs twice (strict mode)
  // reads where it is now; the state mirrors it for drawing.
  const watch = useRef(NOT_WATCHING)
  const [state, setState] = useState(NOT_WATCHING)
  const move = (event: ApprovalWatchEvent) => {
    watch.current = approvalWatchMachine.transition(watch.current, event)
    setState(watch.current)
  }
  // A refusal or a repeat is an ordinary outcome of the query's timing.
  const moveIf = (event: ApprovalWatchEvent) => {
    if (approvalWatchMachine.can(watch.current, event)) move(event)
  }
  const asking = isAsking(state)
  const pendingQ = useCloudPendingQuery(signer && state.kind !== 'forbidden')
  const prompt = promptRow(state)
  const reviewing = reviewRow(state)

  useEffect(() => {
    moveIf({ type: signer ? 'connect' : 'disconnect' })
  }, [signer])

  // Another computer's server (a window on a remote server): its account
  // routes answer only that computer, so stop asking.
  useEffect(() => {
    if (isForbidden(pendingQ.error)) moveIf({ type: 'forbidden' })
  }, [pendingQ.error])

  useEffect(() => {
    const rows = pendingQ.data
    // Not asking (off, or a 403 just came in): the list is not for this watch.
    if (!rows || !approvalWatchMachine.can(watch.current, { type: 'rows', rows })) return
    const newest = freshRows(watch.current, rows).at(-1)
    move({ type: 'rows', rows })
    if (!newest) return
    void sendDesktopNotification({
      kind: 'device_approval',
      notificationId: `approval-${newest.enrollment_id}`,
      title: 'OpenAgentd',
      body: APPROVAL_TEXT,
    })
  }, [pendingQ.data, asking])

  return (
    <>
      <AnimatePresence>
        {prompt && (
          <m.div key={prompt.enrollment_id} className="pointer-events-none flex w-full justify-end" {...noticePresence(reduced)}>
            <NoticeLine text={APPROVAL_TEXT} detail={pendingLabel(prompt)}>
              <Button type="button" variant="quiet" size="xs" onClick={() => moveIf({ type: 'later' })}>Later</Button>
              <Button type="button" size="xs" onClick={() => moveIf({ type: 'review' })}>Review device</Button>
            </NoticeLine>
          </m.div>
        )}
      </AnimatePresence>
      {reviewing && <DesktopApprovalSheet row={reviewing} onClose={() => move({ type: 'closeSheet' })} />}
    </>
  )
}
