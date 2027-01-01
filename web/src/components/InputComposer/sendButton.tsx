// Compiles cleanly (checked with the oxc React transform), but the memoized
// code takes the eager bundle over its gzip budget; keep it uncompiled until
// the budget has room.
'use no memo'
/**
 * Send, and Stop while a turn runs: the one inverted pill in the composer.
 * Mid-turn with a draft it splits into Steer and a chevron of the other ways
 * to send (deliveries.ts); a phone keeps one pill and offers them on a long
 * press instead.
 */
import { useState, useRef } from 'react'
import { ArrowUp, Loader2, Square } from 'lucide-react'
import { useHasSwapped } from '@/components/ui/swap'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { ActionSheet } from '@/components/ui/action-sheet'
import { usePlatform } from '@/hooks/use-platform'
import { useLongPress } from '@/hooks/use-long-press'
import { formatChord } from '@/lib/keyboard/chord'
// The send tap's haptic is in deliverFromComposer (heldMessages.ts), which every send goes through.
import { mediumHapticFeedback } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { DELIVERIES, type SendDelivery } from './deliveries'
import { DeliveryMenu } from './deliveryMenu'
import type { KeepKeyboardHandlers } from './keepKeyboard'
import type { StopKind } from '@/stores/useAgentStore/run-state'

/** The chevron half of the split Send pill. */
const DELIVERY_TRIGGER_CLASS =
  // Same height as the Steer half on every pointer: the Dropdown's own
  // touch minimum (36px) would otherwise leave it taller than a 32px pill.
  // ``relative``: it paints over the Steer half's grown touch area, so a tap
  // on the chevron opens the chevron.
  'relative flex h-8 min-h-0 w-5 shrink-0 items-center justify-center gap-0 rounded-l-none rounded-r-full border-0 border-l border-l-(--color-text-on-accent)/20 bg-(--color-accent) px-0 py-0 text-(--color-text-on-accent) hover:bg-(--color-accent) hover:opacity-90 hover:shadow-none active:bg-(--color-accent) pointer-coarse:min-h-0 md:h-7 pointer-coarse:h-9 [&>span]:hidden [&_svg]:text-(--color-text-on-accent)'

export function SendButton({
  hasMessage,
  isStreaming,
  stopPhase,
  disabled,
  sendBlockedReason,
  onStop,
  submit,
  keepKeyboard,
  refocusAfterTap,
  isMobile,
  isPhone,
}: {
  /** The draft has text or design feedback to send. */
  hasMessage: boolean
  isStreaming: boolean
  /** Where the Stop stands: pending locks the button, failed says so. */
  stopPhase: StopKind
  disabled?: boolean
  sendBlockedReason: string | null
  onStop?: () => void
  submit: (delivery?: SendDelivery) => void
  keepKeyboard: KeepKeyboardHandlers
  refocusAfterTap: () => void
  isMobile: boolean
  isPhone: boolean
}) {
  const { os } = usePlatform()
  const canSend = hasMessage && !disabled && !sendBlockedReason
  const canStop = isStreaming && !disabled && onStop != null
  const stopClick = (e: React.MouseEvent) => e.stopPropagation()

  // DESIGN.md `button-send`: the one inverted surface, a full pill. Stop takes
  // the same slot and shape while a turn runs — neutral ink, not an error red.
  // Idle with nothing to send it is a keycap, borderless like every control.
  // A press darkens it under a mouse (as a macOS control does) and gives under
  // a finger (as an iOS one does).
  // The run deck's steps: 28px on desktop, 36px on touch. A phone keeps the
  // composer compact at 36px and grows the touch area to 44px (``touch-hit``).
  const sendSlotClass =
    'relative touch-hit flex size-8 shrink-0 items-center justify-center rounded-full transition-[color,background-color,opacity,scale] duration-(--motion-instant) pointer-fine:active:opacity-80 pointer-coarse:active:scale-90 motion-reduce:active:scale-100 md:size-7 pointer-coarse:size-9'
  const sendPillClass = 'bg-(--color-accent) text-(--color-text-on-accent) hover:opacity-90'

  // Mid-turn, Send splits: the pill steers, the chevron offers the other ways.
  const splitSend = isStreaming && hasMessage && !disabled && !sendBlockedReason
  // A phone keeps one pill: a tap steers, a long press opens the ways to
  // send as an action sheet (the gesture's own medium haptic). The release
  // after a long press must not also steer.
  // A phone's filled circle read larger than the deck's 36px controls beside
  // it (user request): it is drawn at 32px, its touch area still 44px.
  const sendSize = isPhone ? 'size-8!' : undefined
  const [deliverySheetOpen, setDeliverySheetOpen] = useState(false)
  const longPressedRef = useRef(false)
  const sendLongPress = useLongPress(isPhone && splitSend, () => {
    longPressedRef.current = true
    mediumHapticFeedback()
    setDeliverySheetOpen(true)
  })

  // Send coming back springs its icon up in the slot (not on first render),
  // IconSwap's entrance for a control that re-renders as a new element;
  // under reduced motion it only fades in at fast. Stop shows its ■ at once:
  // an entrance from opacity 0 stayed blank while a send kept a phone busy.
  const reduced = useReducedMotion() ?? false
  const stopping = stopPhase === 'interrupting'
  const sendState = canStop && !hasMessage ? (stopping ? 'stopping' : 'stop') : splitSend ? 'steer' : disabled ? 'busy' : 'send'
  const swapped = useHasSwapped(sendState)
  const iconIn = swapped && sendState !== 'stop' ? (reduced ? 'oa-stage-fade' : 'oa-icon-in') : undefined

  return canStop && !hasMessage ? (
    <button
      type="button"
      {...keepKeyboard}
      // A second click while the interrupt is in flight does nothing.
      onClick={(e) => {
        stopClick(e)
        if (stopping) return
        mediumHapticFeedback()
        onStop?.()
        refocusAfterTap()
      }}
      aria-disabled={stopping || undefined}
      aria-busy={stopping || undefined}
      aria-label={stopping ? 'Stopping…' : stopPhase === 'failed' ? "Couldn't stop. Try again" : 'Stop generation'}
      // Esc twice stops too (useStopKey); the title layer shows the hint. A phone has no Esc.
      title={stopPhase === 'failed' ? "Couldn't stop. Try again" : stopping || isMobile ? undefined : `Stop (${formatChord({ key: 'Escape' }, os)} twice)`}
      className={cn(sendSlotClass, sendSize, sendPillClass, stopping && 'cursor-progress opacity-70', stopPhase === 'failed' && 'ring-2 ring-(--color-error)')}
    >
      {stopping
        ? <Loader2 size={14} className="animate-spin" aria-hidden="true" />
        : <Square size={12} fill="currentColor" aria-hidden="true" className={iconIn} />}
    </button>
  ) : splitSend && isPhone ? (
    <>
      <button
        type="button"
        onPointerDown={(e) => { keepKeyboard.onPointerDown?.(e); sendLongPress.onPointerDown(e) }}
        onMouseDown={keepKeyboard.onMouseDown}
        onPointerMove={sendLongPress.onPointerMove}
        onPointerUp={sendLongPress.onPointerUp}
        onPointerCancel={sendLongPress.onPointerCancel}
        onPointerLeave={sendLongPress.onPointerLeave}
        onContextMenu={sendLongPress.onContextMenu}
        onClick={(e) => {
          stopClick(e)
          if (longPressedRef.current) {
            longPressedRef.current = false
            return
          }
          submit('steer')
          refocusAfterTap()
        }}
        aria-label="Steer the running turn. Hold for more ways to send"
        className={cn(sendSlotClass, sendSize, sendPillClass, '[-webkit-touch-callout:none]')}
      >
        <ArrowUp size={14} aria-hidden="true" className={iconIn} />
      </button>
      <ActionSheet
        open={deliverySheetOpen}
        onClose={() => setDeliverySheetOpen(false)}
        title="Agent is running. How should this message be sent?"
        items={DELIVERIES.map(({ id, label, hint }) => ({ id, label, hint, danger: id === 'interrupt', run: () => submit(id) }))}
      />
    </>
  ) : splitSend ? (
    <div role="group" aria-label="Send" className="flex shrink-0 items-center">
      <button
        type="button"
        {...keepKeyboard}
        onClick={(e) => { stopClick(e); submit('steer'); refocusAfterTap() }}
        aria-label="Steer the running turn"
        aria-keyshortcuts="Enter"
        className={cn(sendSlotClass, sendPillClass, 'rounded-r-none')}
      >
        <ArrowUp size={14} aria-hidden="true" className={iconIn} />
      </button>
      <DeliveryMenu className={DELIVERY_TRIGGER_CLASS} os={os} showShortcuts={!isMobile} onPick={submit} />
    </div>
  ) : (
    <button
      type="button"
      {...keepKeyboard}
      onClick={(e) => {
        stopClick(e)
        submit()
        refocusAfterTap()
      }}
      disabled={!canSend}
      aria-label="Send message"
      aria-description={sendBlockedReason ?? undefined}
      // On a phone Enter adds a new line (InputComposer's keydown), so only desktop names it.
      aria-keyshortcuts={isMobile ? undefined : 'Enter'}
      className={cn(
        sendSlotClass,
        sendSize,
        'disabled:cursor-not-allowed',
        canSend
          ? sendPillClass
          : 'bg-(--bg-key) text-(--color-text-muted)',
      )}
    >
      {disabled ? (
        <Loader2 size={14} className="animate-spin" aria-hidden="true" />
      ) : (
        <ArrowUp size={14} aria-hidden="true" className={iconIn} />
      )}
    </button>
  )
}
