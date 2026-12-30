/**
 * AddDeviceCard: the phone (an approver) adds a device with an invitation
 * (`account/InviteCard`), through the shell's commands. Face ID happens
 * natively when the person taps Add.
 */
import { useEffect, useMemo } from 'react'

import { phoneCloudApproveReject, phoneCloudInviteCancel, phoneCloudInvitePoll, phoneCloudInviteStart } from '@/api/phone-cloud'
import { InviteCard, type CardPlace, type InviteCardActions } from '@/components/account/InviteCard'
import { usePhoneCloudStatus, usePhoneInviteAdd } from '@/queries/phone-cloud'

export function AddDeviceCard({ onClose, card }: { onClose: () => void; card: CardPlace }) {
  // The card outlives the page it was opened from, not the right to add.
  const status = usePhoneCloudStatus().data
  const ended = status !== undefined && !(status.state === 'connected' && status.signer)
  useEffect(() => { if (ended) onClose() }, [ended, onClose])
  const add = usePhoneInviteAdd()
  const { mutateAsync } = add
  const actions = useMemo<InviteCardActions>(() => ({
    start: phoneCloudInviteStart,
    poll: () => phoneCloudInvitePoll(),
    cancel: phoneCloudInviteCancel,
    add: async (c) => { await mutateAsync(c.enrollment_id); return true },
    reject: (c) => phoneCloudApproveReject(c.enrollment_id),
  }), [mutateAsync])
  return <InviteCard actions={actions} shownOn="phone" description="Your phone checks every device before it joins." onClose={onClose} card={card} />
}
