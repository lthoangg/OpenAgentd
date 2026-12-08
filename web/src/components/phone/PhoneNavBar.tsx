/**
 * PhoneNavBar — a pushed screen's bar on a phone: ‹ and the parent's name
 * on the left, the title, the screen's actions on the right. The app
 * header's height (44px) under the safe area, a semibold ``text-title`` title.
 *
 * iOS centres the title: both sides grow from nothing by the same share
 * (``flex-1``) but never below their own content, and the title, which may
 * shrink, truncates first; so a long title never runs under ‹ Sessions or
 * the actions, and a short one sits in the middle. Android puts a ← with no
 * label and the title beside it, left-aligned, as Material's top app bar
 * does. The back control is a bare glyph whose accessible name says where it goes.
 *
 * Every bar button (‹, Settings, ✎) is a `PhoneBarButton`: the accent tint
 * (iOS's), no fill, a 20px glyph as the phone header's icons are (DESIGN.md
 * → Rulebook 4), sinking slightly under a finger as every touch control does.
 *
 * `largeTitle`: the screen's big title (`PhoneLargeTitle`) scrolls with its
 * content, and the bar's small title and hairline show only once it has
 * scrolled away (`data-title-visible`, from `useLargeTitleCollapse`), as on
 * Chats and Computers.
 */
import { ArrowLeft, ChevronLeft } from 'lucide-react'
import type { ComponentPropsWithRef, ReactNode, Ref } from 'react'

import { usePlatform } from '@/hooks/use-platform'
import { cn } from '@/lib/utils'

/** A phone bar's button: the tint, no fill, a 44px target, sinking under a finger (design/motion.md → Controls answer the press). */
export const PHONE_BAR_BUTTON_CLASS =
  'relative touch-hit inline-flex h-(--phone-control) min-w-(--phone-control) shrink-0 cursor-pointer items-center justify-center rounded-full text-(--color-accent) transition-transform duration-(--motion-instant) pointer-coarse:active:scale-90 focus-visible:outline-none disabled:opacity-50 [&_svg]:size-5'

export function PhoneBarButton({ label, className, type = 'button', ...props }: Omit<ComponentPropsWithRef<'button'>, 'aria-label'> & { label: string }) {
  return <button type={type} aria-label={label} data-phone-bar-button="" className={cn(PHONE_BAR_BUTTON_CLASS, className)} {...props} />
}

/** The big title of a large-title screen, at the top of its scroller. */
export function PhoneLargeTitle({ titleRef, wrap = false, children, className }: {
  titleRef?: Ref<HTMLHeadingElement>
  /** A sentence that wraps (a welcome), not a name cut with an ellipsis. */
  wrap?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <h1 ref={titleRef} className={cn(wrap ? 'text-pretty' : 'truncate', 'px-4 pb-1 pt-0.5 text-large-title font-bold text-(--color-text)', className)}>
      {children}
    </h1>
  )
}

export interface PhoneNavBarProps extends Omit<ComponentPropsWithRef<'header'>, 'title'> {
  title: ReactNode
  /** A second line under the title (a session's workspace). */
  subtitle?: ReactNode
  /** Back to the parent screen, named by its title ("Chats"). */
  back?: { label: string; onBack: () => void }
  /** Shown where back would be, on a root screen. */
  leading?: ReactNode
  trailing?: ReactNode
  /**
   * When the bottom hairline shows: ``always``, or ``scrolled`` (only once
   * the chat's transcript scrolls under the bar, as an iOS bar does).
   */
  separator?: 'always' | 'scrolled'
  /** ``start`` left-aligns the title on iOS too (the chat bar). */
  titleAlign?: 'center' | 'start'
  /** A large-title screen: the bar's title only echoes `PhoneLargeTitle` once it has scrolled away. */
  largeTitle?: boolean
  className?: string
}

/**
 * A bare ‹ (iOS) or ← (Android), named for the parent: the back control of
 * a pushed screen's bar, and of the Sessions screen's bar (‹ Servers).
 */
export function PhoneBackButton({ label, onBack }: { label: string; onBack: () => void }) {
  const android = usePlatform().os === 'android'
  return (
    <PhoneBarButton
      onClick={onBack}
      label={`Back to ${label}`}
      data-phone-back=""
      // A bare glyph on both (user request): the bar stays clear for the
      // title; the button's name still says where it goes.
      className={android ? undefined : 'justify-start'}
    >
      {android ? (
        <ArrowLeft aria-hidden="true" />
      ) : (
        <ChevronLeft strokeWidth={2.25} aria-hidden="true" className="-ml-1" />
      )}
    </PhoneBarButton>
  )
}

export function PhoneNavBar({ title, subtitle, back, leading, trailing, separator = 'always', titleAlign = 'center', largeTitle = false, className, ...props }: PhoneNavBarProps) {
  const android = usePlatform().os === 'android'
  const start = android || titleAlign === 'start'

  const titleBlock = (
    // The bar's full height and positioned, so a title that is a button (the
    // chat's) can spread its target over the whole block.
    <div data-phone-nav-title="" className={cn('relative flex min-w-0 flex-col justify-center self-stretch', start ? 'flex-1 text-left' : 'shrink text-center')}>
      {/* With a second line, both sit tight as an iOS two-line title: the
          pair centres in the bar instead of crowding its edges. */}
      {largeTitle ? (
        // The large title is the heading; this one only echoes it.
        <span aria-hidden="true" className="truncate text-title font-semibold text-(--color-text) opacity-0 transition-opacity duration-(--motion-fast) group-data-title-visible/bar:opacity-100">
          {title}
        </span>
      ) : (
        <h1 className={cn('truncate text-title font-semibold text-(--color-text)', subtitle != null && 'leading-tight')}>{title}</h1>
      )}
      {subtitle != null && <div className="truncate text-meta leading-tight text-(--color-text-muted)">{subtitle}</div>}
    </div>
  )

  const backButton = back && <PhoneBackButton label={back.label} onBack={back.onBack} />

  return (
    <header
      data-phone-nav-bar=""
      {...props}
      className={cn(
        'mobile-safe-header shrink-0 select-none border-b bg-(--bg-page) px-2',
        largeTitle
          ? 'group/bar border-transparent transition-colors duration-(--motion-fast) data-title-visible:border-(--color-border)'
          : separator === 'always'
            ? 'border-(--color-border)'
            : 'border-transparent transition-colors duration-(--motion-fast) in-data-[transcript-scrolled]:border-(--color-border)',
        android
          ? 'flex items-center gap-2'
          : 'flex items-center gap-1',
        className,
      )}
    >
      {start ? (
        <>
          {backButton ?? leading}
          {titleBlock}
          {trailing && <div className="flex shrink-0 items-center">{trailing}</div>}
        </>
      ) : (
        <>
          <div className="flex flex-1 items-center justify-start">{backButton ?? leading}</div>
          {titleBlock}
          <div className="flex flex-1 items-center justify-end">{trailing}</div>
        </>
      )}
    </header>
  )
}
