/**
 * FloatingNotices — the one top-right column for the app's non-blocking
 * notices: task cards, toasts, and one line each for a device that wants to
 * join, the TypeScript tools prompt and the update's progress. What is wrong (connection, an offline computer, a
 * key, an update ready to restart into) goes to the chat's one strip
 * instead (``ConnectionBanner``). Sharing a column makes them stack instead of landing on the
 * same spot. It hangs under
 * the app header (``.mobile-safe-floating``, safe areas included) on every
 * screen, full width on phones, so the composer and its run deck own the
 * bottom. Toasts come first, newest nearest the top edge (see ``ToastStack``).
 *
 * A phone (a touch-first narrow screen) puts the column at the bottom
 * instead, near the thumb: just above what is lowest on the page in front
 * (the composer, Sessions' New session button), else above the safe area.
 * It reads bottom-up there, so the toasts sit lowest and the newest one
 * nearest the bottom edge.
 */
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { TaskCards } from '@/components/task-cards/TaskCards'
import { ToastStack } from '@/components/ToastStack'
import { QuietErrorBoundary } from '@/components/ViewErrorBoundary'
import { useIsPhone } from '@/hooks/use-is-phone'
import { isDesktopShell } from '@/lib/desktop-shell'
import { lazySurface } from '@/lib/lazy-surface'
import { useToastStore } from '@/stores/useToastStore'

// Shown only when there is an update or a language server to install: kept
// out of the startup bundle and prefetched while the app is idle.
const LspInstallPrompt = lazySurface(() => import('@/components/LspInstallPrompt'), 'LspInstallPrompt')
const UpdateCard = lazySurface(() => import('@/components/UpdateCard'), 'UpdateCard')
// A computer that approves devices hears about new requests (desktop app only).
const DesktopApprovalWatcher = lazySurface(() => import('@/components/account/DesktopApprovalWatcher'), 'DesktopApprovalWatcher')
const AddPhoneOffer = lazySurface(() => import('@/components/account/AddPhoneOffer'), 'AddPhoneOffer')

/** What a phone's notices stay above, on whichever page is in front. */
const FLOOR_SELECTOR = '[data-composer-dock], [data-sessions-new-area]'
const FLOOR_GAP = 8

/** Pixels from the bottom of the window to just above the floor; null when nothing is on screen. */
function measureFloor(): number | null {
  const height = window.innerHeight
  let top = height
  for (const node of document.querySelectorAll<HTMLElement>(FLOOR_SELECTOR)) {
    const r = node.getBoundingClientRect()
    // A page pushed aside (the stack's other pages) is off screen sideways.
    if (r.width === 0 || r.height === 0 || r.right <= 0 || r.left >= window.innerWidth || r.top >= height) continue
    top = Math.min(top, r.top)
  }
  return top < height ? height - top + FLOOR_GAP : null
}

/**
 * Measured when a notice appears or leaves (a toast, or anything that
 * changes the column's size) and when the window or the keyboard resizes it.
 */
function useNoticeFloor(on: boolean, column: RefObject<HTMLElement | null>): number | null {
  const count = useToastStore((s) => s.toasts.length)
  const [floor, setFloor] = useState<number | null>(null)
  useEffect(() => {
    if (!on) return
    const update = () => setFloor(measureFloor())
    update()
    const viewport = window.visualViewport
    const size = new ResizeObserver(update)
    if (column.current) size.observe(column.current)
    window.addEventListener('resize', update)
    viewport?.addEventListener('resize', update)
    return () => {
      size.disconnect()
      window.removeEventListener('resize', update)
      viewport?.removeEventListener('resize', update)
    }
  }, [on, count, column])
  return on ? floor : null
}

export function FloatingNotices() {
  const phone = useIsPhone()
  const column = useRef<HTMLDivElement>(null)
  const floor = useNoticeFloor(phone, column)
  const style = floor === null ? undefined : ({ '--notice-floor': `${floor}px` } as CSSProperties)
  return (
    <div
      ref={column}
      data-floating-notices
      data-edge={phone ? 'bottom' : 'top'}
      style={style}
      className={phone
        ? 'phone-floating-notices pointer-events-none fixed z-60 flex flex-col-reverse items-end gap-2'
        : 'mobile-safe-floating pointer-events-none fixed z-60 flex flex-col items-end gap-2'}
    >
      <TaskCards />
      {isDesktopShell() && (
        <QuietErrorBoundary>
          <DesktopApprovalWatcher />
        </QuietErrorBoundary>
      )}
      <ToastStack edge={phone ? 'bottom' : 'top'} />
      <LspInstallPrompt />
      <UpdateCard />
      {isDesktopShell() && <AddPhoneOffer />}
    </div>
  )
}
