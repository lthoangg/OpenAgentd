/**
 * The usage count's one-time notice: a line in the notices column, shown
 * before the first count goes out (``appv3_api::usage_count`` sends
 * nothing until it was shown). "OK" and "Turn off" both close it for good;
 * the switch stays in Settings → About. Not on the phone apps: they run
 * no server, and the computer's owner sees it there.
 */
import { AnimatePresence, m } from 'framer-motion'

import { NoticeLine } from '@/components/NoticeLine'
import { Button } from '@/components/ui/button'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { failureToast } from '@/lib/failure-toast'
import { isMobileApp } from '@/lib/mobile-app'
import { noticePresence } from '@/lib/motion'
import { usageCountNoticeDue, useUpdateUsageCountMutation, useUsageCountQuery } from '@/queries/useUsageCountQuery'
import { useToastStore } from '@/stores/useToastStore'

export const USAGE_COUNT_TEXT = 'OpenAgentd sends an anonymous usage count once a day. Never your sessions, files or account.'
export const USAGE_COUNT_DETAIL = 'A random install ID, the version, the OS and the CPU type, so we know how many installs are in use. Turn it off here or any time in Settings, About.'

export function UsageCountNotice() {
  const mobile = isMobileApp()
  const query = useUsageCountQuery(!mobile)
  const update = useUpdateUsageCountMutation()
  const reduced = useReducedMotion() ?? false
  const due = !mobile && usageCountNoticeDue(query.data)

  const answer = (body: { enabled: false } | { notice_seen: true }) => {
    update.mutate(body, {
      onError: (cause) => useToastStore.getState().push(failureToast("Couldn't save the usage count setting", cause)),
    })
  }

  return (
    <AnimatePresence>
      {due && (
        <m.div key="usage-count" className="pointer-events-none w-full" {...noticePresence(reduced)}>
          <aside className="pointer-events-none flex w-full justify-end">
            <NoticeLine aria-label="Usage count" text={USAGE_COUNT_TEXT} detail={USAGE_COUNT_DETAIL}>
              <Button type="button" variant="quiet" size="xs" disabled={update.isPending} onClick={() => answer({ enabled: false })}>
                Turn off
              </Button>
              <Button type="button" variant="primary" size="xs" disabled={update.isPending} onClick={() => answer({ notice_seen: true })}>
                OK
              </Button>
            </NoticeLine>
          </aside>
        </m.div>
      )}
    </AnimatePresence>
  )
}
