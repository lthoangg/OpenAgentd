/**
 * SegmentedControl — pick one of a few options (DESIGN.md → Segmented
 * Controls & Connected Tabs).
 *
 *   <SegmentedControl
 *     label="Theme"
 *     value={preference}
 *     onChange={setPreference}
 *     options={[{ value: 'light', label: 'Light' }, …]}
 *   />
 *
 * Radio semantics: a ``radiogroup`` of ``radio`` buttons with a roving tab
 * stop; arrows, Home and End move and select. The track is a keycap wash
 * padded 3px (2px on ``sm``); the chosen segment sits on the thumb, a raised
 * pill with a hairline edge that travels to a new choice and can be dragged,
 * or dragged off the track to cancel (``ui/segment-thumb``). The track keeps
 * its height: the padding comes out of the segments.
 *
 * ``segmentedTrackClass`` / ``segmentedItemClass`` expose the same look for
 * controls that need other semantics (e.g. a toggle-button group); without the
 * thumb hook the chosen segment draws its own thumb.
 */
import { type KeyboardEvent, type ReactNode } from 'react'
import { selectionHapticFeedback } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSegmentThumb } from '@/components/ui/segment-thumb'

type SegmentedSize = 'sm' | 'default'

const TRACK_SIZE: Record<SegmentedSize, string> = {
  // 24px dense toolbar variant; 28px on touch so it still fits the 32px
  // toolbar (like ``TabsList size="sm"``). A phone draws it the same and lets
  // its segments answer at 44px, so the track must not clip them.
  sm: 'h-6 pointer-coarse:h-7 phone:overflow-visible',
  // 32px; on touch each segment is 36px, and the phone's control step on a phone.
  // The phone step is the track's; the segments sit inside its 3px padding.
  default: 'h-8 pointer-coarse:h-auto pointer-coarse:min-h-9 phone:min-h-(--phone-row)',
}

const ITEM_SIZE: Record<SegmentedSize, string> = {
  // The corner is the track's minus its padding, so the curves stay concentric.
  sm: 'before:absolute before:inset-x-0 before:-inset-y-0.5 phone:before:-inset-y-2.5 rounded-md px-2 text-xs pointer-coarse:min-w-9 phone:min-w-11 [&_svg:not([class*=size-])]:size-3',
  // On touch the track is 36px (the phone's control step on a phone): the
  // segment is that less the 3px padding above and below. On a phone its
  // touch area takes the padding back (``before``), so it is the step's full
  // 44px tall.
  default: 'rounded-[calc(var(--radius-control)-3px)] px-2.5 text-xs pointer-coarse:min-h-7.5 pointer-coarse:min-w-9 phone:min-w-11 phone:min-h-[calc(var(--phone-row)-6px)] phone:before:absolute phone:before:inset-x-0 phone:before:-inset-y-0.75 [&_svg:not([class*=size-])]:size-3.5',
}

/** The room around the thumb: its edge and shadow show in it. */
const TRACK_PAD: Record<SegmentedSize, string> = {
  sm: 'p-0.5',
  default: 'p-0.75',
}

/** Track (container) classes. */
export function segmentedTrackClass({ size = 'default', fill = false }: { size?: SegmentedSize; fill?: boolean } = {}): string {
  return cn(
    'relative inline-flex max-w-full shrink-0 items-stretch overflow-hidden overflow-x-auto rounded-control bg-(--bg-key) scrollbar-none',
    TRACK_SIZE[size],
    TRACK_PAD[size],
    fill && 'flex w-full',
  )
}

/** Segment (button) classes. */
export function segmentedItemClass({
  active,
  size = 'default',
  fill = false,
  iconOnly = false,
  dimDisabled = true,
}: {
  active: boolean
  size?: SegmentedSize
  fill?: boolean
  iconOnly?: boolean
  /** Fade a disabled segment. Off for a chosen segment that is disabled only because it is already chosen. */
  dimDisabled?: boolean
}): string {
  return cn(
    'relative inline-flex h-full items-center justify-center gap-1.5 whitespace-nowrap select-none',
    'transition-colors duration-(--motion-instant)',
    'focus-visible:ring-inset',
    dimDisabled ? 'disabled:cursor-not-allowed disabled:opacity-50' : 'disabled:cursor-default',
    '[&_svg]:pointer-events-none [&_svg]:shrink-0',
    ITEM_SIZE[size],
    iconOnly && 'aspect-square px-0',
    fill && 'flex-1',
    active
      // Its own thumb until the track's thumb is drawn (or with no thumb hook).
      ? 'bg-(--color-thumb) text-(--color-text) shadow-(--shadow-thumb-ring)'
      : 'text-(--color-text-muted) hover:text-(--color-text)',
  )
}

export interface SegmentedOption<T extends string> {
  value: T
  /** Visible label. Omit for an icon-only segment (then set ``ariaLabel``). */
  label?: ReactNode
  icon?: ReactNode
  /** Accessible name when the label is not plain text or is absent. */
  ariaLabel?: string
  title?: string
  /** Tooltip content shown on hover/keyboard focus. */
  tooltip?: ReactNode
  disabled?: boolean
  className?: string
}

export interface SegmentedControlProps<T extends string> {
  /** Accessible name of the group. */
  label: string
  value: T
  onChange: (value: T) => void
  options: readonly SegmentedOption<T>[]
  size?: SegmentedSize
  /** Stretch to the container width with equal segments. */
  fill?: boolean
  disabled?: boolean
  className?: string
  itemClassName?: string
  tooltipSide?: 'top' | 'bottom' | 'left' | 'right'
}

const PREVIOUS_KEYS = new Set(['ArrowLeft', 'ArrowUp'])
const NEXT_KEYS = new Set(['ArrowRight', 'ArrowDown'])

export function SegmentedControl<T extends string>({
  label,
  value,
  onChange,
  options,
  size = 'default',
  fill = false,
  disabled = false,
  className,
  itemClassName,
  tooltipSide,
}: SegmentedControlProps<T>) {
  const enabled = options.filter((option) => !disabled && !option.disabled)
  // The chosen segment is the tab stop; fall back to the first enabled one.
  const tabStop = enabled.some((option) => option.value === value) ? value : enabled[0]?.value
  const pick = (next: string) => {
    const option = options.find((candidate) => candidate.value === next)
    if (!option || option.disabled || disabled || next === value) return
    selectionHapticFeedback()
    onChange(option.value)
  }
  const { trackRef, thumb, itemClass, trackProps } = useSegmentThumb(value, undefined, pick)

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, current: T) => {
    if (!enabled.length) return
    const index = enabled.findIndex((option) => option.value === current)
    let next: number
    if (PREVIOUS_KEYS.has(event.key)) next = (index - 1 + enabled.length) % enabled.length
    else if (NEXT_KEYS.has(event.key)) next = (index + 1) % enabled.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = enabled.length - 1
    else return
    event.preventDefault()
    const target = enabled[next]
    const group = event.currentTarget.closest('[role="radiogroup"]')
    const segments = Array.from(group?.querySelectorAll<HTMLButtonElement>('[data-segment-value]') ?? [])
    segments.find((segment) => segment.dataset.segmentValue === target.value)?.focus()
    if (target.value !== value) {
      selectionHapticFeedback()
      onChange(target.value)
    }
  }

  return (
    <div
      ref={trackRef}
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      data-slot="segmented-control"
      // ``touch-pan-y``: a horizontal swipe drags the fill instead of scrolling the track.
      className={cn(segmentedTrackClass({ size, fill }), 'touch-pan-y', className)}
      {...trackProps}
    >
      {thumb}
      {options.map((option) => {
        const active = option.value === value
        const button = (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={option.ariaLabel}
            title={option.title}
            data-segment-value={option.value}
            disabled={disabled || option.disabled}
            tabIndex={option.value === tabStop ? 0 : -1}
            onClick={() => {
              if (active) return
              selectionHapticFeedback()
              onChange(option.value)
            }}
            onKeyDown={(event) => handleKeyDown(event, option.value)}
            className={cn(
              segmentedItemClass({ active, size, fill, iconOnly: option.label == null }),
              itemClass,
              itemClassName,
              option.className,
            )}
          >
            {option.icon}
            {option.label}
          </button>
        )
        if (!option.tooltip) return button
        return (
          <Tooltip key={option.value}>
            <TooltipTrigger render={button} />
            <TooltipContent side={tooltipSide}>{option.tooltip}</TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}
