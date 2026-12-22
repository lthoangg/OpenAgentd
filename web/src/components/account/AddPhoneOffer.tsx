/**
 * AddPhoneOffer: one line in the notices column, "Use your sessions from
 * your phone", once the session on screen has a finished reply. Setup itself
 * stays short, and the first reply is when following a session elsewhere
 * starts to make sense.
 *
 * Only in the desktop app, signed in to an account it can add devices to,
 * with no phone in it yet. Either button answers it for good; closing the
 * app without answering does not. Settings → Account devices has the same
 * sheet at any time.
 */
import { useState } from 'react'
import { AnimatePresence, m } from 'framer-motion'

import { DesktopAddDeviceSheet } from '@/components/account/DesktopAddDeviceSheet'
import { NoticeLine } from '@/components/NoticeLine'
import { Button } from '@/components/ui/button'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { canApproveHere } from '@/lib/approval-proof'
import { noticePresence } from '@/lib/motion'
import { useDesktopCloudDevices, useDesktopCloudStatus } from '@/queries/cloud-light'
import { useAgentStore } from '@/stores/useAgentStore'

export const ADD_PHONE_ANSWERED_KEY = 'openagentd.add-phone.answered'

/** `open`: not answered yet; `adding`: its sheet is open; `answered`: never again. */
type Offer = 'open' | 'adding' | 'answered'

function firstOffer(): Offer {
  try {
    return canApproveHere() && window.localStorage.getItem(ADD_PHONE_ANSWERED_KEY) === null ? 'open' : 'answered'
  } catch {
    // No storage to remember an answer in: do not ask every time.
    return 'answered'
  }
}

const isPhone = (device: { kind: string | null }) => device.kind === 'ios' || device.kind === 'android'

export function AddPhoneOffer() {
  const [offer, setOffer] = useState<Offer>(firstOffer)
  const reduced = useReducedMotion() ?? false

  // Read as a state, not as the moment a reply ends: a quick reply can end
  // before this is mounted, or in the update that names its session.
  const replied = useAgentStore((state) => {
    const lead = state.leadName ? state.agentStreams[state.leadName] : undefined
    return lead?.status === 'idle' && lead.blocks.some((block) => block.type === 'text')
  })
  const offered = offer === 'open' && replied
  const status = useDesktopCloudStatus(offered).data
  const canAdd = status?.state === 'connected' && status.signer
  const devices = useDesktopCloudDevices(offered && canAdd).data
  const showing = offered && canAdd && devices !== undefined && !devices.some(isPhone)

  const answer = (next: 'adding' | 'answered') => {
    try {
      window.localStorage.setItem(ADD_PHONE_ANSWERED_KEY, '1')
    } catch { /* asked again after a restart */ }
    setOffer(next)
  }

  return (
    <>
      <AnimatePresence>
        {showing && (
          <m.div key="add-phone" className="pointer-events-none flex w-full justify-end" {...noticePresence(reduced)}>
            <NoticeLine aria-label="Add your phone" text="Use your sessions from your phone">
              <Button type="button" variant="quiet" size="xs" onClick={() => answer('answered')}>Not now</Button>
              <Button type="button" variant="primary" size="xs" onClick={() => answer('adding')}>Add your phone</Button>
            </NoticeLine>
          </m.div>
        )}
      </AnimatePresence>
      {offer === 'adding' && <DesktopAddDeviceSheet onClose={() => setOffer('answered')} />}
    </>
  )
}
