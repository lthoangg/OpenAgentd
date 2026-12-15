/**
 * The phone's Dashboard screen, loaded on first use with the Dashboard's
 * chunk. Mounted while it is pushed (on top, or under the chat it opened),
 * and a moment longer, so its pop slides the real screen away; then it
 * unmounts, so nothing it reads stays subscribed.
 */
import { useEffect, useState, type ComponentProps } from 'react'

import { lazySurface } from '@/lib/lazy-surface'

const Screen = lazySurface(() => import('./PhoneDashboard'), 'PhoneDashboard')
/** Longer than the stack's pop. */
const UNMOUNT_AFTER_MS = 1000

export function PhoneDashboard({ shown, ...props }: ComponentProps<typeof Screen> & { shown: boolean }) {
  const [mounted, setMounted] = useState(shown)
  if (shown && !mounted) setMounted(true)
  useEffect(() => {
    if (shown || !mounted) return
    const timer = window.setTimeout(() => setMounted(false), UNMOUNT_AFTER_MS)
    return () => window.clearTimeout(timer)
  }, [shown, mounted])
  return mounted ? <Screen {...props} /> : null
}
