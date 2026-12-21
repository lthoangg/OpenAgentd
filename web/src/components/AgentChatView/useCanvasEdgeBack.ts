/**
 * A phone's canvas is a page over the chat: it goes back by the stack's
 * left-edge swipe (``useEdgeBack``), driving the canvas's drawer motion, and
 * gives the stack's soft tap when it opens. A close that asks first over
 * unsaved input (``canvas-close-guard``) springs the page back. ``driver``
 * moves it with Android's back gesture too (``useBackHandler``).
 */
import { useEffect } from 'react'

import { useEdgeBack } from '@/components/phone/useEdgeBack'
import { requestCanvasClose } from '@/components/WorkspacePanel/canvas-close-guard'
import { getDrawerMotion } from '@/lib/drawer-motion'
import { haptic } from '@/lib/haptics'

export function useCanvasEdgeBack({ open, close }: { open: boolean; close: () => void }) {
  const motion = getDrawerMotion('workspace-panel')
  const driver = { set: (progress: number) => motion.drag(progress), settle: (goal: number, velocity: number) => motion.settle(goal, velocity) }
  const { handlers } = useEdgeBack({
    enabled: open,
    driver,
    onBack: () => {
      if (!requestCanvasClose(close)) motion.settle(1)
    },
  })
  useEffect(() => {
    if (open) haptic('tick')
  }, [open])
  return { handlers, driver }
}
